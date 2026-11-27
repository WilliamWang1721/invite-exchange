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

const SESSION_COOKIE = 'sid'
// Cloudflare 连不上源站时给的状态码（502/503/504、52x，Tunnel 断开是 530）
const DOWN_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530])

function hasSession(req: Request) {
  const cookie = req.headers.get('cookie') ?? ''
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=[^;]+`).test(cookie)
}

/** /api/v1/xxx 和 /api/xxx 是同一个接口（源站会改写），缓存和兜底按 /api/xxx 认 */
export function apiPathOf(pathname: string) {
  return pathname.startsWith('/api/v1/') ? '/api' + pathname.slice('/api/v1'.length) : pathname
}

/** 这个请求能不能用共享缓存；能的话缓存多久（秒） */
export function cacheTtl(req: Request): number | null {
  if (req.method !== 'GET') return null
  const pathname = apiPathOf(new URL(req.url).pathname)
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
  u.pathname = apiPathOf(u.pathname)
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

function toOrigin(req: Request, env: EdgeEnv) {
  if (!env.ORIGIN_URL) return req
  const u = new URL(req.url)
  const o = new URL(env.ORIGIN_URL)
  u.protocol = o.protocol
  u.host = o.host
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  return new Request(u.toString(), {
    method: req.method,
    headers: req.headers,
    body: hasBody ? req.body : undefined,
    redirect: 'manual',
    // Node 的 fetch 转发流式请求体要求写 duplex；Workers 会忽略它
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit)
}

/** 问源站。连不上（网络错误、超时、Cloudflare 回的 52x/530 错误页）返回 null；源站自己回的错误照常返回。 */
async function callOrigin(req: Request, env: EdgeEnv): Promise<Response | null> {
  // LDC 付款回调虽然是 GET，但会改库（记为已付、可能马上发码），和写操作一样不设超时，免得做了一半被掐断
  const isRead = (req.method === 'GET' || req.method === 'HEAD') && new URL(req.url).pathname !== LDC_NOTIFY_PATH
  try {
    const res = await fetch(toOrigin(withClientIp(req), env), {
      redirect: 'manual',
      ...(isRead ? { signal: AbortSignal.timeout(GET_TIMEOUT_MS) } : {}),
    })
    const json = (res.headers.get('content-type') ?? '').includes('application/json')
    if (DOWN_STATUS.has(res.status) && !json) return null
    return res
  } catch {
    return null
  }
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
  const isProducts = req.method === 'GET' && apiPathOf(url.pathname) === '/api/products'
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
