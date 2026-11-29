// Workers 前门：exchange.fshark.cloud 的所有请求先到这里。
//   - 网页（HTML/JS/CSS/图片）由 Workers 静态资源直接发，免费、不限量，不经过 oracle。
//   - /api/* 转给源站（oracle 上的 Node + SQLite，经 Cloudflare Tunnel 接在同一个域名上）。
//   - 没登录的人看广场列表、接力链图，和所有人看匿名头像：在边缘缓存一会儿，挡掉重复读取。
//     「未登录不可查看」的产品，没登录时源站回 401，同样缓存，不为没登录的人回源刷新。
//   - oracle 连不上：广场列表回最近一次的副本，其他接口回 503 和中文提示，网页照常打开。
//   - 这里不连数据库、不跑定时任务：数据只在 oracle 的 SQLite 里。
// Workers 免费额度用完时，路由设成「Fail open」，请求会绕过这里直接到 oracle（见 README）。

export interface EdgeEnv {
  /** Workers 静态资源（dist/client） */
  ASSETS?: { fetch(req: Request): Promise<Response> }
  /**
   * 源站地址。不设：交给同一个域名背后的源站（Cloudflare Tunnel 接的 oracle），这是正式部署的用法。
   * 设了（比如 http://127.0.0.1:8787 或 https://origin.fshark.cloud）：把 /api 请求改发到这个地址，用于本地测试或源站单独用一个域名。
   */
  ORIGIN_URL?: string
  /** 分布式多源站地址（逗号分隔，按优先级依次故障切换，例如 https://oracle.example.com,https://linux2.example.com） */
  ORIGIN_URLS?: string
  /** 可选：动态拓扑拉取地址（如 https://oracle.example.com），每 60 秒拉取 /api/cluster/topology 按权重分流读请求、主节点承接写请求 */
  CLUSTER_TOPOLOGY_URL?: string
  /** 可选：与源站 /api/cluster/topology 约定的密钥 */
  CLUSTER_TOPOLOGY_SECRET?: string
  /** 允许动态路由转发的源站主机白名单（逗号分隔） */
  ALLOWED_ORIGIN_HOSTS?: string
  /** 与 Node 源站约定的双向信任密钥，随 X-Edge-Secret 头发送 */
  EDGE_SECRET?: string
}

type Ctx = { waitUntil(p: Promise<unknown>): void; passThroughOnException?(): void }

/** 广场列表、接力链图：没登录的人共享 30 秒缓存 */
export const PUBLIC_TTL = 30
/** 没登录的站内搜索：同一个网址（关键词、种类、页码）共享 60 秒缓存 */
export const SEARCH_TTL = 60
/** 匿名头像缓存 1 天 */
export const AVATAR_TTL = 86_400
/** oracle 连不上时兜底用的「最近一次广场列表」保留 7 天 */
export const LAST_GOOD_TTL = 7 * 86_400
/** LDC 付款回调：不缓存、不设超时，原样转给源站（GET 带参数或 POST 表单都行） */
export const LDC_NOTIFY_PATH = '/api/ldc/notify'
/** 读接口等源站最多 10 秒；写接口不设上限，免得操作做了一半被掐断 */
export const GET_TIMEOUT_MS = 10_000
/** 写接口超时上限（25 秒），防止主节点黑洞丢包导致请求无限挂起 */
export const WRITE_TIMEOUT_MS = 25_000

const SESSION_COOKIE = 'sid'
// Cloudflare 连不上源站时给的状态码（502/503/504、52x，Tunnel 断开是 530）
const DOWN_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530])

function hasSession(req: Request) {
  const cookie = req.headers.get('cookie') ?? ''
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=[^;]+`).test(cookie)
}

/** 这个请求能不能用共享缓存；能的话缓存多久（秒） */
export function cacheTtl(req: Request): number | null {
  if (req.method !== 'GET') return null
  const { pathname } = new URL(req.url)
  if (/^\/api\/avatars\/[^/]+$/.test(pathname)) return AVATAR_TTL
  // 带会话 Cookie 或 API 令牌（Authorization）的请求结果有个人数据，不能共享
  if (hasSession(req) || req.headers.has('authorization')) return null
  if (pathname === '/api/products') return PUBLIC_TTL
  if (/^\/api\/products\/[^/]+\/chains$/.test(pathname)) return PUBLIC_TTL
  if (pathname === '/api/search') return SEARCH_TTL
  return null
}

function cacheKey(url: string | URL, path?: string) {
  const u = new URL(url)
  if (path) {
    u.pathname = path
    u.search = ''
  }
  return new Request(u.toString(), { method: 'GET' })
}
const publicProductsKey = (url: string) => cacheKey(url, '/api/products')
const lastGoodKey = (url: string) => cacheKey(url, '/__edge/last-good/products')

/** 访客真实 IP 的转发头；oracle 只在请求来自 Worker（带 cf-worker）时认它，见 worker/client-ip.ts */
export const EDGE_CLIENT_IP = 'x-edge-client-ip'

/** 转给源站前：去掉访客自己带的 x-edge-client-ip，换成 Cloudflare 给的真实 IP（转发时 cf-connecting-ip 会被换成前门的地址） */
export function withClientIp(req: Request): Request {
  const headers = new Headers(req.headers)
  headers.delete(EDGE_CLIENT_IP)
  const ip = req.headers.get('cf-connecting-ip')
  if (ip) headers.set(EDGE_CLIENT_IP, ip)
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  return new Request(req, { headers, ...(hasBody ? { duplex: 'half' } : {}) } as RequestInit)
}

export type TopologyNode = {
  endpoint_url: string
  role: 'primary' | 'standby' | string
  weight: number
}

const TOPOLOGY_TTL_MS = 60_000
const TOPOLOGY_FAIL_BACKOFF_MS = 20_000
export const BAD_ORIGIN_TTL_MS = 30_000
let topoCache: { at: number; source: string; nodes: TopologyNode[] } | null = null
let topoFailUntil = 0
const badOrigins = new Map<string, number>()

const normOrigin = (u: string) => u.trim().replace(/\/+$/, '')

/** 标记异常源站进入短时熔断冷却，避免后续请求连续 10 秒超时 */
export function markOriginFailed(url: string | null, nowMs = Date.now()) {
  if (url) badOrigins.set(normOrigin(url), nowMs + BAD_ORIGIN_TTL_MS)
}

/** 源站恢复响应时立即解除熔断 */
export function clearOriginFailed(url: string | null) {
  if (url) badOrigins.delete(normOrigin(url))
}

/** 结合熔断状态对候选列表重排：健康节点严格优先，冷却中节点移至末尾作最后兜底 */
export function rankTargetsWithCircuitBreaker(targets: (string | null)[], nowMs = Date.now()): (string | null)[] {
  const healthy: (string | null)[] = []
  const cooling: (string | null)[] = []
  for (const t of targets) {
    if (!t) {
      healthy.push(t)
      continue
    }
    const key = normOrigin(t)
    const until = badOrigins.get(key)
    if (until !== undefined && until > nowMs) {
      cooling.push(t)
    } else {
      if (until !== undefined) badOrigins.delete(key)
      healthy.push(t)
    }
  }
  return [...healthy, ...cooling]
}

/**
 * 边缘动态加权路由与读写分离排序算法（v2 对数空间版）：
 * - 写请求（!isRead）：严格优先主节点（primary），避免多台 SQLite 节点同时写入导致数据分叉；主节点不可用时按权重降级。
 * - 读请求（isRead）：采用对数空间 Efraimidis-Spirakis 无放回加权抽样（key_i = ln(u_i) / w_i），
 *   与 u_i^(1/w_i) 严格单调等价，但彻底消除高权重下浮点聚集到 1.0 的精度退化，单次 O(n log n) 得到完整无重复故障切换序。
 */
export function pickWeightedOrder(
  nodes: TopologyNode[],
  isRead: boolean,
  rand: () => number = Math.random,
): string[] {
  const seen = new Set<string>()
  const valid: TopologyNode[] = []
  for (const n of nodes) {
    const url = normOrigin(n.endpoint_url ?? '')
    if (!url || n.weight <= 0 || seen.has(url)) continue
    seen.add(url)
    valid.push({ ...n, endpoint_url: url })
  }
  if (valid.length === 0) return []
  if (!isRead) {
    return [...valid]
      .sort((a, b) => {
        const pa = a.role === 'primary' ? 0 : 1
        const pb = b.role === 'primary' ? 0 : 1
        return pa - pb || b.weight - a.weight
      })
      .map((n) => n.endpoint_url)
  }
  return valid
    .map((n) => {
      const u = Math.max(1e-12, Math.min(1 - 1e-12, rand()))
      const key = Math.log(u) / Math.max(1, n.weight)
      return { url: n.endpoint_url, key }
    })
    .sort((a, b) => b.key - a.key)
    .map((x) => x.url)
}

function staticOriginList(env: EdgeEnv): (string | null)[] {
  const list = (env.ORIGIN_URLS ?? '')
    .split(/[,\s]+/)
    .map(normOrigin)
    .filter(Boolean)
  if (list.length > 0) return list
  return [env.ORIGIN_URL ? normOrigin(env.ORIGIN_URL) : null]
}

async function resolveTargets(env: EdgeEnv, isRead: boolean): Promise<(string | null)[]> {
  const staticList = staticOriginList(env)
  const topoSource = env.CLUSTER_TOPOLOGY_URL ? normOrigin(env.CLUSTER_TOPOLOGY_URL) : ''
  const nowMs = Date.now()
  if (!topoSource) return rankTargetsWithCircuitBreaker(staticList, nowMs)

  if (nowMs >= topoFailUntil && (!topoCache || topoCache.source !== topoSource || nowMs - topoCache.at > TOPOLOGY_TTL_MS)) {
    try {
      const headers: Record<string, string> = {}
      if (env.CLUSTER_TOPOLOGY_SECRET) headers['x-topology-secret'] = env.CLUSTER_TOPOLOGY_SECRET
      const r = await fetch(`${topoSource}/api/cluster/topology`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(2500),
      })
      if (r.ok) {
        const d = (await r.json().catch(() => null)) as { nodes?: TopologyNode[] } | null
        if (Array.isArray(d?.nodes) && d.nodes.length > 0) {
          const allowedHosts = new Set(
            [
              ...(env.ALLOWED_ORIGIN_HOSTS ?? '').split(/[,\s]+/).map((h) => h.trim().toLowerCase()),
              ...staticList.map((u) => {
                try {
                  return u ? new URL(u).hostname.toLowerCase() : ''
                } catch {
                  return ''
                }
              }),
              (() => {
                try {
                  return new URL(topoSource).hostname.toLowerCase()
                } catch {
                  return ''
                }
              })(),
            ].filter(Boolean),
          )
          const safeNodes = d.nodes.filter((n) => {
            try {
              const u = new URL(n.endpoint_url)
              return (u.protocol === 'https:' || u.protocol === 'http:') && allowedHosts.has(u.hostname.toLowerCase())
            } catch {
              return false
            }
          })
          if (safeNodes.length > 0) {
            topoCache = { at: nowMs, source: topoSource, nodes: safeNodes }
          }
        }
      } else {
        topoFailUntil = nowMs + TOPOLOGY_FAIL_BACKOFF_MS
      }
    } catch {
      // 负缓存退避 20 秒，避免拓扑地址不可达时每个请求都同步阻塞 2.5 秒
      topoFailUntil = nowMs + TOPOLOGY_FAIL_BACKOFF_MS
    }
  }
  if (topoCache && topoCache.source === topoSource && topoCache.nodes.length > 0) {
    const dynamic = pickWeightedOrder(topoCache.nodes, isRead)
    if (dynamic.length > 0) {
      const merged: (string | null)[] = [...dynamic]
      for (const s of staticList) if (s && !merged.includes(s)) merged.push(s)
      return rankTargetsWithCircuitBreaker(merged, nowMs)
    }
  }
  return rankTargetsWithCircuitBreaker(staticList, nowMs)
}

function toOrigin(req: Request, env: EdgeEnv, target?: string | null) {
  const origin = target !== undefined ? target : env.ORIGIN_URL
  if (!origin) return req
  const u = new URL(req.url)
  const o = new URL(origin)
  u.protocol = o.protocol
  u.host = o.host
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  const fwdHeaders = new Headers(req.headers)
  if (env.EDGE_SECRET) fwdHeaders.set('x-edge-secret', env.EDGE_SECRET)
  return new Request(u.toString(), {
    method: req.method,
    headers: fwdHeaders,
    body: hasBody ? req.body : undefined,
    redirect: 'manual',
    // Node 的 fetch 转发流式请求体要求写 duplex；Workers 会忽略它
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit)
}

/** 问源站（支持动态加权读分流、写主分离与多节点自动故障切换）。所有源站都连不上返回 null；源站自己回的错误照常返回。 */
async function callOrigin(req: Request, env: EdgeEnv): Promise<Response | null> {
  const isRead = (req.method === 'GET' || req.method === 'HEAD') && new URL(req.url).pathname !== LDC_NOTIFY_PATH
  const allTargets = await resolveTargets(env, isRead)
  // 写请求严格只发往主节点（避免本地 SQLite 多节点双写分叉与非幂等重放）；读请求可跨多节点故障切换
  const targets = isRead ? allTargets : allTargets.slice(0, 1)
  const ipReq = withClientIp(req)

  for (const target of targets) {
    try {
      const res = await fetch(toOrigin(ipReq, env, target), {
        redirect: 'manual',
        signal: AbortSignal.timeout(isRead ? GET_TIMEOUT_MS : WRITE_TIMEOUT_MS),
      })
      const json = (res.headers.get('content-type') ?? '').includes('application/json')
      if (DOWN_STATUS.has(res.status) && !json) {
        markOriginFailed(target)
        continue
      }
      clearOriginFailed(target)
      return res
    } catch {
      markOriginFailed(target)
      continue
    }
  }
  return null
}

function jsonError(status: number, error: string, message: string) {
  return new Response(JSON.stringify({ error, message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-edge': 'origin-down' },
  })
}

function withHeader(res: Response, name: string, value: string) {
  const out = new Response(res.body, res)
  out.headers.set(name, value)
  return out
}

/**
 * 把源站回的结果放进缓存（带 Set-Cookie 的不放，免得把别人的登录态发出去）。
 * 除了成功结果，「未登录不可查看」的产品回的 401（带 x-login-required）也缓存：
 * 没登录的人反复点这类产品时，在边缘就挡掉，不再回源。
 */
function storable(res: Response) {
  if (res.headers.has('set-cookie')) return false
  return res.status === 200 || (res.status === 401 && res.headers.get('x-login-required') === '1')
}

async function put(cache: Cache, key: Request, res: Response, ttl: number) {
  const copy = new Response(res.body, res)
  copy.headers.set('cache-control', `public, max-age=${ttl}`)
  copy.headers.delete('set-cookie')
  await cache.put(key, copy)
}

function defaultCache(): Cache | null {
  return typeof caches === 'undefined' ? null : (caches as unknown as { default: Cache }).default
}

/** 用没登录的身份拉一次广场列表，存进 30 秒共享缓存和「最近一次」兜底副本 */
async function refreshPublicProducts(url: string, env: EdgeEnv, cache: Cache) {
  const res = await callOrigin(new Request(publicProductsKey(url).url, { headers: { accept: 'application/json' } }), env)
  if (!res || !storable(res)) return
  const a = res.clone()
  await Promise.all([put(cache, publicProductsKey(url), a, PUBLIC_TTL), put(cache, lastGoodKey(url), res, LAST_GOOD_TTL)])
}

export async function handleApi(req: Request, env: EdgeEnv, ctx: Ctx, cache: Cache | null = defaultCache()): Promise<Response> {
  const url = new URL(req.url)
  const isProducts = req.method === 'GET' && url.pathname === '/api/products'
  const ttl = cache ? cacheTtl(req) : null

  // 1. 能用共享缓存的先看缓存
  if (cache && ttl !== null) {
    const hit = await cache.match(cacheKey(req.url)).catch(() => undefined)
    if (hit) return withHeader(hit, 'x-edge-cache', 'HIT')
  }

  // 2. 问 oracle
  const res = await callOrigin(req, env)

  if (res) {
    if (cache) {
      if (ttl !== null && storable(res)) {
        const forClient = res.clone()
        const jobs: Promise<unknown>[] = [put(cache, cacheKey(req.url), res.clone(), ttl)]
        if (isProducts) jobs.push(put(cache, lastGoodKey(req.url), res, LAST_GOOD_TTL))
        ctx.waitUntil(Promise.all(jobs).catch(() => {}))
        return withHeader(forClient, 'x-edge-cache', 'MISS')
      }
      // 登录用户看广场：结果有个人数据不能共享，但顺手在后台把公共副本补上（30 秒最多一次），保证 oracle 挂了也有得兜底
      if (isProducts && res.status === 200) {
        ctx.waitUntil(
          cache
            .match(publicProductsKey(req.url))
            .then((h) => (h ? undefined : refreshPublicProducts(req.url, env, cache)))
            .catch(() => {}),
        )
      }
      // 写操作成功：清掉本机房的公共广场缓存，没登录的人马上看到新数量
      if (req.method !== 'GET' && req.method !== 'HEAD' && res.ok) {
        ctx.waitUntil(cache.delete(publicProductsKey(req.url)).catch(() => false))
      }
    }
    return res
  }

  // 3. oracle 连不上
  if (isProducts && cache) {
    const stale = await cache.match(lastGoodKey(req.url)).catch(() => undefined)
    if (stale) {
      const out = withHeader(stale, 'x-edge-cache', 'STALE')
      out.headers.set('cache-control', 'no-store')
      return out
    }
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    return jsonError(503, 'origin_down', '服务器暂时连不上，稍后再试')
  }
  return jsonError(503, 'origin_down', '服务器暂时连不上，这次操作可能没完成，稍后刷新看看')
}

export default {
  async fetch(req: Request, env: EdgeEnv, ctx: Ctx): Promise<Response> {
    // 这里的代码自己出错时，请求直接交给源站，不让网站因为前门挂掉
    ctx.passThroughOnException?.()
    const { pathname } = new URL(req.url)
    if (pathname === '/api' || pathname.startsWith('/api/')) return handleApi(req, env, ctx)
    if (env.ASSETS) return env.ASSETS.fetch(req)
    return fetch(toOrigin(req, env))
  },
}
