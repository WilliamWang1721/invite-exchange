// LINUX DO 微应用适配（前端打成微应用包放在论坛上，后端仍是这台服务器）。
//
// 微应用只能调 manifest 里写死的接口地址，不带 Cookie，用论坛签发的平台 JWT 表明身份。
// 所以这里只开一个入口 POST /api/mapp/rpc：验 JWT → 找到（或建）对应的用户 → 把请求转给现有的 /api 路由。
// 现有路由一行不改，只有下面白名单里的用户功能能从微应用调用（后台、登录、Passkey、付款回调都不行）。
//
// 付款：微应用打不开带参数的 LDC 付款链接（links.open 只认清单里的完整地址），
// 所以转发时把付款链接记在服务器上，微应用打开固定地址 /api/mapp/pay（网页版），网页版登录后跳到这张单的付款页。
// 付完 LDC 照常回调 /api/ldc/notify 记账；微应用轮询 /api/mapp/pay-status，到账后自动刷新。
//
// 私信提醒：用户在微应用里点「排到时私信提醒我」，平台给一次性 token，存到 mapp_notify_permits；
// 排队轮到 TA（relay_queue_offers 出现 offered）时，由服务器把 token 交给论坛，论坛发私信。
import { clientIp } from './client-ip'
import { contributorTipUrl, validTipUrl } from './community'
import type { Context, Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { importMappKey, MappAuthError, verifyMappRequest, type MappClaims, type MappJwk } from './mapp-jwt'
import type { AppEnv, Env } from './index'

export type MappVars = {
  /** 在 LINUX DO 个人资料「应用」页创建应用后拿到的应用 ID；不设就不开微应用入口 */
  MAPP_APP_ID?: string
  /** 社区地址，默认 https://linux.do（JWT 的 iss、JWKS、私信投递都按它来） */
  MAPP_FORUM_BASE?: string
  /** 我们服务对外的 https 地址（JWT 的 aud），例如 https://exchange.fshark.cloud；不设就用请求的域名 */
  MAPP_AUDIENCE?: string
  /** JWKS 地址，默认 <社区地址>/mini-app-api/jwks */
  MAPP_JWKS_URL?: string
  /** 可选：直接写死 JWKS JSON（管理员从可信渠道拿到时用；测试也用它） */
  MAPP_JWKS?: string
  /** 设成 1 时也接受沙箱构建的令牌（调试用；沙箱和正式共用同一份数据） */
  MAPP_ALLOW_SANDBOX?: string
  /** 绑定的 LinuxDO 论坛私信密钥（Discourse User API Key 或 API Key），用于管理员回复时同步发论坛私信 */
  LINUXDO_DM_API_KEY?: string
  /** 绑定的 LinuxDO 发送账号用户名（配合普通 API Key 使用；User API Key 可留空） */
  LINUXDO_DM_USERNAME?: string
}

type MEnv = Env & MappVars
type User = NonNullable<AppEnv['Variables']['user']>

const PAY_LINK_TTL = 60 * 60 * 1000
const PAY_COOKIE = 'mapp_pay'
const PROFILE_LINK_TTL = 10 * 60 * 1000
const PROFILE_COOKIE = 'mapp_profile'
const PROFILE_USERNAME_RE = /^[A-Za-z0-9._-]{1,64}$/

// 微应用能调的现有接口：[方法, 路径（不含 /api 和 query）]
const ALLOW: [string, RegExp][] = [
  ['GET', /^\/me$/],
  ['GET', /^\/products$/],
  ['GET', /^\/products\/[^/]+\/chains$/],
  ['GET', /^\/search$/],
  ['GET', /^\/leaderboard$/],
  ['GET', /^\/my\/(shared|claimed|deposits|queue|product-requests|prefs)$/],
  ['POST', /^\/my\/prefs$/],
  ['POST', /^\/codes$/],
  ['PATCH', /^\/codes\/[^/]+$/],
  ['DELETE', /^\/codes\/[^/]+$/],
  ['POST', /^\/claim$/],
  ['POST', /^\/claims\/[^/]+\/(thanks|report|return)$/],
  ['POST', /^\/products\/[^/]+\/deposit$/],
  ['POST', /^\/deposits\/[^/]+\/refund$/],
  ['POST', /^\/queue-offers\/[^/]+\/claim$/],
  ['POST', /^\/my\/notices\/[^/]+\/read$/],
  ['POST', /^\/product-requests$/],
  ['DELETE', /^\/product-requests\/[^/]+$/],
  ['POST', /^\/tips$/],
  ['GET', /^\/tips\/[^/]+$/],
  ['GET', /^\/trust\/me$/],
  ['POST', /^\/trust\/stakes$/],
  ['GET', /^\/trust\/reviews$/],
  ['POST', /^\/trust\/reviews\/[^/]+$/],
  // 微应用自己的
  ['GET', /^\/mapp\/pay-status$/],
  ['POST', /^\/mapp\/profile-link$/],
  ['GET', /^\/mapp\/notify$/],
  ['POST', /^\/mapp\/notify$/],
]

/** 转发给现有路由的内部请求 → 微应用用户。WeakMap 以请求对象为键，外面伪造不了。 */
const mappUsers = new WeakMap<Request, User | null>()

function config(c: Context<AppEnv>) {
  const e = c.env as MEnv
  if (!e.MAPP_APP_ID) return null
  const forum = (e.MAPP_FORUM_BASE || 'https://linux.do').replace(/\/+$/, '')
  return {
    appId: e.MAPP_APP_ID,
    forum,
    forumOrigin: new URL(forum).origin,
    // 不设时用请求的域名，并固定成 https：oracle 上的 Node 经 Tunnel 收到的可能是 http，而平台令牌里的 aud 一定是 https
    audience: (e.MAPP_AUDIENCE || `https://${new URL(c.req.url).host}`).replace(/\/+$/, ''),
    jwksUrl: e.MAPP_JWKS_URL || `${forum}/mini-app-api/jwks`,
    inlineJwks: e.MAPP_JWKS,
    channels: e.MAPP_ALLOW_SANDBOX === '1' ? (['production', 'sandbox'] as const) : (['production'] as const),
  }
}

// ---------- JWKS：进程内缓存，6 小时刷新一次；遇到不认识的 kid 最多每分钟强制刷新一次 ----------

type KeyCache = {
  source: string
  at: number
  tried: number
  keys: Map<string, CryptoKey>
  loading?: Promise<void>
  /** 最近一次取公钥失败的原因（成功后清空），给 /api/mapp/health 和 401 用 */
  error?: string
}
let keyCache: KeyCache | null = null
const JWKS_TTL = 6 * 60 * 60 * 1000
const JWKS_COOLDOWN = 60 * 1000

async function loadJwks(cfg: NonNullable<ReturnType<typeof config>>): Promise<Map<string, CryptoKey>> {
  let body: unknown
  if (cfg.inlineJwks) {
    body = JSON.parse(cfg.inlineJwks)
  } else {
    const res = await fetch(cfg.jwksUrl, {
      headers: { accept: 'application/json', 'user-agent': 'invite-exchange-mapp/1.0 (+jwks)' },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      // linux.do 前面有 Cloudflare：服务器直接取可能被人机验证挡下（403/503，返回的是网页不是 JSON）
      const type = res.headers.get('content-type') ?? ''
      throw new Error(`取公钥失败：HTTP ${res.status}${type.includes('json') ? '' : '（返回的不是 JSON，可能被论坛的防护挡了）'}`)
    }
    try {
      body = await res.json()
    } catch {
      throw new Error('取公钥失败：返回的不是 JSON（可能被论坛的防护挡了）')
    }
  }
  const list = (body as { keys?: MappJwk[] } | null)?.keys
  if (!Array.isArray(list) || !list.length) throw new Error('JWKS 里没有公钥')
  const keys = new Map<string, CryptoKey>()
  for (const jwk of list) {
    const { key, kid } = await importMappKey(jwk)
    keys.set(kid, key)
  }
  return keys
}

function keyFinder(cfg: NonNullable<ReturnType<typeof config>>) {
  const source = cfg.inlineJwks ? `inline:${cfg.inlineJwks}` : cfg.jwksUrl
  const refresh = async (force: boolean) => {
    const t = Date.now()
    if (!keyCache || keyCache.source !== source) keyCache = { source, at: 0, tried: 0, keys: new Map() }
    const kc = keyCache
    const stale = t - kc.at > JWKS_TTL
    if (!stale && !(force && t - kc.tried > JWKS_COOLDOWN)) return
    if (!kc.loading) {
      kc.tried = t
      kc.loading = loadJwks(cfg)
        .then((keys) => {
          // 轮换后旧 kid 再留一个周期，未过期的旧令牌还能用
          for (const [k, v] of kc.keys) if (!keys.has(k)) keys.set(k, v)
          kc.keys = keys
          kc.at = Date.now()
          kc.error = undefined
        })
        .catch((e) => {
          kc.error = e instanceof Error ? e.message : String(e)
          console.warn('mapp jwks:', kc.error)
        })
        .finally(() => {
          kc.loading = undefined
        })
    }
    await kc.loading
  }
  return async (kid: string) => {
    await refresh(false)
    if (!keyCache!.keys.has(kid)) await refresh(true)
    const key = keyCache!.keys.get(kid) ?? null
    // 一把公钥都没拿到：不是令牌的问题，是服务器取不到论坛公钥
    if (!key && !keyCache!.keys.size) throw new MappAuthError('jwks_unavailable')
    return key
  }
}

/** 排查用：当前公钥状态（会顺手尝试取一次） */
async function jwksStatus(cfg: NonNullable<ReturnType<typeof config>>) {
  try {
    await keyFinder(cfg)('-')
  } catch {
    // 下面看 keyCache
  }
  return {
    source: cfg.inlineJwks ? 'MAPP_JWKS（写在配置里）' : cfg.jwksUrl,
    ok: !!keyCache?.keys.size,
    kids: keyCache ? [...keyCache.keys.keys()].map((k) => k.slice(0, 12)) : [],
    error: keyCache?.error ?? null,
    loaded_at: keyCache?.at || null,
  }
}

// ---------- 用户 ----------

type Profile = { username?: unknown; name?: unknown }

/** 平台 JWT 只给用户编号和信任等级。第一次来的用户，用前端报的用户名去论坛公开资料核对编号，对上了才用这个名字。 */
async function verifiedProfile(forum: string, sub: string, p: Profile | undefined) {
  const username = typeof p?.username === 'string' ? p.username : ''
  if (!/^[A-Za-z0-9_.-]{1,60}$/.test(username)) return null
  try {
    const res = await fetch(`${forum}/u/${encodeURIComponent(username)}.json`, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const u = ((await res.json()) as { user?: { id?: number; username?: string; name?: string | null; avatar_template?: string } }).user
    if (!u || String(u.id) !== sub || typeof u.username !== 'string') return null
    const avatar = u.avatar_template
      ? new URL(u.avatar_template.replace('{size}', '120'), forum + '/').toString()
      : null
    return { username: u.username, name: u.name ?? null, avatar_url: avatar }
  } catch {
    return null
  }
}

async function userFromClaims(c: Context<AppEnv>, forum: string, claims: MappClaims, profile: Profile | undefined): Promise<User> {
  const db = c.env.DB
  const linuxdoId = Number(claims.sub)
  const t = Date.now()
  let row = await db
    .prepare('SELECT id, linuxdo_id, username, name, avatar_url, trust_level FROM users WHERE linuxdo_id = ?')
    .bind(linuxdoId)
    .first<Omit<User, 'is_admin'>>()
  if (!row) {
    // 核对不上（或论坛资料拿不到）时先用占位名，之后在网页版用 LINUX DO 登录一次就会换成真名
    const p = (await verifiedProfile(forum, claims.sub, profile)) ?? { username: `ld${claims.sub}`, name: null, avatar_url: null }
    await db
      .prepare(
        `INSERT INTO users (linuxdo_id, username, name, avatar_url, trust_level, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(linuxdo_id) DO NOTHING`,
      )
      .bind(linuxdoId, p.username, p.name, p.avatar_url, claims.trust_level ?? 0, t, t)
      .run()
    row = await db
      .prepare('SELECT id, linuxdo_id, username, name, avatar_url, trust_level FROM users WHERE linuxdo_id = ?')
      .bind(linuxdoId)
      .first<Omit<User, 'is_admin'>>()
  } else if (claims.trust_level !== undefined && claims.trust_level !== row.trust_level) {
    await db.prepare('UPDATE users SET trust_level = ? WHERE id = ?').bind(claims.trust_level, row.id).run()
    row = { ...row, trust_level: claims.trust_level }
  }
  // 微应用里一律不是管理员（后台接口也不在白名单里）
  return { ...row!, is_admin: false }
}

// ---------- 验证失败的提示和日志 ----------

const AUTH_MESSAGES: Record<string, string> = {
  jwks_unavailable: '服务器取不到论坛的验证公钥，暂时认不出你的论坛账号',
  aud: '服务器地址和应用登记的不一致，认不出你的论坛账号',
  iss: '论坛地址和服务器配置的不一致，认不出你的论坛账号',
  app_id: '应用 ID 和服务器配置的不一致，认不出你的论坛账号',
  channel: '这是沙箱版本，服务器没开沙箱（MAPP_ALLOW_SANDBOX）',
  time: '登录凭证过期或服务器时间不准，请刷新后再试',
  default: '论坛登录状态校验失败，请刷新后再试',
}

/** 日志里只写令牌里对排查有用、不敏感的字段，和我们的配置放在一起对照；不写签名和整个令牌 */
function describeToken(authz: string, cfg: NonNullable<ReturnType<typeof config>>) {
  try {
    const payload = JSON.parse(atob(authz.slice(7).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>
    const pick = (k: string) => (typeof payload[k] === 'string' || typeof payload[k] === 'number' ? payload[k] : undefined)
    return JSON.stringify({
      token: { iss: pick('iss'), aud: pick('aud'), app_id: pick('app_id'), channel: pick('channel'), htu: pick('htu'), htm: pick('htm'), exp: pick('exp') },
      expect: { iss: cfg.forum, aud: cfg.audience, app_id: cfg.appId, channels: cfg.channels },
      now: Math.floor(Date.now() / 1000),
    })
  } catch {
    return '令牌解析不了'
  }
}

// ---------- CORS ----------

function cors(res: Response, origin: string) {
  const out = new Response(res.body, res)
  out.headers.set('access-control-allow-origin', origin)
  out.headers.set('vary', 'Origin')
  out.headers.set('cache-control', 'no-store')
  out.headers.delete('set-cookie')
  return out
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })

// ---------- 付款链接 ----------

function ldcPayPrefix(env: Env) {
  return `${(env.LDC_BASE || 'https://credit.linux.do').replace(/\/+$/, '')}/epay/pay/submit.php?`
}

/** 现有接口回的付款链接：记到服务器上，换成「去网页版付款」 */
async function captureFlowPay(c: Context<AppEnv>, user: User | null, body: unknown, cfg: { audience: string }) {
  if (!user || !body || typeof body !== 'object') return body
  const b = body as Record<string, unknown>
  if (typeof b.url !== 'string' || typeof b.id !== 'string') return body
  if (b.direct === true ? !b.id.startsWith('direct-tip-') || !validTipUrl(b.url) : !b.url.startsWith(ldcPayPrefix(c.env))) return body
  const t = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO mapp_pay_links (user_id, ref_id, url, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET ref_id = excluded.ref_id, url = excluded.url, created_at = excluded.created_at`,
  )
    .bind(user.id, b.id, b.url, t)
    .run()
  return { ...b, url: null, pay_on_site: `${cfg.audience}/api/mapp/pay` }
}

async function payStatus(db: D1Database, userId: number, id: string) {
  const table = id.startsWith('dep-')
    ? { sql: 'SELECT status FROM relay_deposits WHERE id = ? AND user_id = ?' }
    : id.startsWith('tip-')
      ? { sql: 'SELECT status FROM tips WHERE id = ? AND from_user_id = ?' }
      : id.startsWith('stk-')
        ? { sql: 'SELECT status FROM trust_stakes WHERE id = ? AND user_id = ?' }
        : null
  if (!table) return null
  return (await db.prepare(table.sql).bind(id, userId).first<{ status: string }>())?.status ?? null
}

const PAY_PAGE = (title: string, text: string) =>
  new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<style>body{font:16px/1.6 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;color:#222}a{color:#2563eb}</style></head>` +
      `<body><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p><p><a href="/">打开网页版</a></p></body></html>`,
    { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  )

// ---------- 私信提醒 ----------

function validDeliveryUrl(forum: string, raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 2000) return null
  try {
    const u = new URL(raw)
    const f = new URL(forum)
    const base = f.pathname.replace(/\/+$/, '')
    if (u.origin !== f.origin || u.username || u.password || u.hash) return null
    if (!u.pathname.startsWith(`${base}/mini-app-api/`)) return null
    return u.toString()
  } catch {
    return null
  }
}

/** 给排到了、还没提醒过的人发私信。定时任务和每次写操作后都会跑；重复跑不会重复发。 */
export async function deliverQueueTurnNotices(env: Env, at = Date.now()) {
  const db = env.DB
  let rows: { offer_id: string; user_id: number; expires_at: number; product: string; permit_id: string; token: string; delivery_url: string }[]
  try {
    rows = (
      await db
        .prepare(
          `SELECT o.id AS offer_id, o.user_id, o.expires_at, p.name AS product,
                  n.id AS permit_id, n.token, n.delivery_url
             FROM relay_queue_offers o
             JOIN products p ON p.key = o.product_key
             JOIN mapp_notify_permits n ON n.id = (
                  SELECT id FROM mapp_notify_permits
                   WHERE user_id = o.user_id AND used_at IS NULL AND expires_at > ?1
                   ORDER BY expires_at LIMIT 1)
            WHERE o.status = 'offered' AND o.expires_at > ?1
              AND NOT EXISTS (SELECT 1 FROM mapp_notified_offers m WHERE m.offer_id = o.id)
            ORDER BY o.offered_at LIMIT 50`,
        )
        .bind(at)
        .all<(typeof rows)[number]>()
    ).results
  } catch {
    return 0 // 还没跑迁移 0019
  }
  let sent = 0
  const usedPermits = new Set<string>()
  for (const r of rows) {
    if (usedPermits.has(r.permit_id)) continue // 同一个人一次排到多个，只用掉一张许可
    usedPermits.add(r.permit_id)
    // 先占住这张许可，防止两次任务同时发
    const lock = await db
      .prepare('UPDATE mapp_notify_permits SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .bind(at, r.permit_id)
      .run()
    if (!lock.meta.changes) continue
    const minutes = String(Math.max(1, Math.ceil((r.expires_at - at) / 60000)))
    let status = 0
    try {
      const res = await fetch(r.delivery_url, {
        method: 'POST',
        headers: { authorization: `Bearer ${r.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ params: { product: r.product.slice(0, 60), minutes }, query: { view: 'mine' } }),
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      })
      status = res.status
    } catch {
      status = 0
    }
    if (status >= 200 && status < 300) {
      await db
        .prepare('INSERT OR IGNORE INTO mapp_notified_offers (offer_id, user_id, permit_id, sent_at) VALUES (?, ?, ?, ?)')
        .bind(r.offer_id, r.user_id, r.permit_id, at)
        .run()
      await db.prepare('UPDATE mapp_notify_permits SET token = NULL, last_status = ? WHERE id = ?').bind(status, r.permit_id).run()
      sent++
    } else if (status >= 400 && status < 500 && status !== 429) {
      // token 无效、过期或用户关了通知：这张许可作废，下次用下一张（如果有）
      await db.prepare('UPDATE mapp_notify_permits SET token = NULL, last_status = ? WHERE id = ?').bind(status, r.permit_id).run()
    } else {
      // 网络问题、论坛暂时不可用：放回去，下次再试（同一 token 重试是允许的）
      await db.prepare('UPDATE mapp_notify_permits SET used_at = NULL, last_status = ? WHERE id = ?').bind(status, r.permit_id).run()
    }
  }
  return sent
}


export type LinuxdoDmResult = {
  sent: boolean
  channel?: 'api_key' | 'mapp_permit'
  reason?: string
}

/**
 * 通过绑定的 LinuxDO 论坛私信密钥（优先）或微应用一次性私信许可（回退），向目标用户发送论坛私信。
 * 用于管理员处理问题反馈、申诉或发送私信时，实现「站内消息 + LinuxDO 论坛私信」双重发放。
 */
export async function sendLinuxdoForumDm(
  env: Env,
  target: { userId: number; username: string },
  title: string,
  content: string,
  topic = '管理员通知',
): Promise<LinuxdoDmResult> {
  const me = env as MEnv
  const forum = (me.MAPP_FORUM_BASE || 'https://linux.do').replace(/\/+$/, '')
  const apiKey = me.LINUXDO_DM_API_KEY?.trim()
  const apiUser = me.LINUXDO_DM_USERNAME?.trim()

  // 1. 优先使用绑定的 LinuxDO 论坛账号私信密钥直接发送（Discourse private_message 接口）
  if (apiKey && target.username) {
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (apiUser) {
        headers['Api-Key'] = apiKey
        headers['Api-Username'] = apiUser
      } else {
        headers['User-Api-Key'] = apiKey
      }
      const res = await fetch(`${forum}/posts.json`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: title.slice(0, 120),
          raw: content.slice(0, 4000),
          target_recipients: target.username,
          archetype: 'private_message',
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      })
      if (res.ok) return { sent: true, channel: 'api_key' }
      // 密钥请求失败时继续尝试微应用私信许可作为兜底
      const errStatus = `HTTP ${res.status}`
      const fallback = await deliverViaMappPermit(env.DB, target.userId, topic, content)
      if (fallback.sent) return fallback
      return { sent: false, reason: `论坛私信密钥发送失败（${errStatus}）` }
    } catch (e) {
      const fallback = await deliverViaMappPermit(env.DB, target.userId, topic, content)
      if (fallback.sent) return fallback
      return { sent: false, reason: e instanceof Error ? e.message : '网络请求失败' }
    }
  }

  // 2. 未配置论坛私信密钥时，尝试使用用户在微应用里授权的 mapp_notify_permits 一次性私信许可
  const permitRes = await deliverViaMappPermit(env.DB, target.userId, topic, content)
  if (permitRes.sent) return permitRes
  return { sent: false, reason: '未配置 LinuxDO 私信密钥，且目标用户暂无微应用私信许可' }
}

async function deliverViaMappPermit(
  db: D1Database,
  userId: number,
  topic: string,
  content: string,
): Promise<LinuxdoDmResult> {
  const at = Date.now()
  let permit: { id: string; token: string; delivery_url: string } | null = null
  try {
    permit = await db
      .prepare(
        `SELECT id, token, delivery_url FROM mapp_notify_permits
          WHERE user_id = ? AND used_at IS NULL AND token IS NOT NULL AND expires_at > ?
          ORDER BY expires_at LIMIT 1`,
      )
      .bind(userId, at)
      .first<{ id: string; token: string; delivery_url: string }>()
  } catch {
    return { sent: false, reason: '微应用私信许可表未初始化' }
  }
  if (!permit) return { sent: false, reason: '用户暂无微应用私信许可' }

  const lock = await db
    .prepare('UPDATE mapp_notify_permits SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .bind(at, permit.id)
    .run()
  if (!lock.meta.changes) return { sent: false, reason: '微应用私信许可已被占用' }

  const summary = content.replace(/\s+/g, ' ').trim().slice(0, 140)
  let status = 0
  try {
    const res = await fetch(permit.delivery_url, {
      method: 'POST',
      headers: { authorization: `Bearer ${permit.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        template: 'adminReply',
        params: { topic: topic.slice(0, 40), summary },
        query: { view: 'mine' },
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
    status = res.status
  } catch {
    status = 0
  }
  if (status >= 200 && status < 300) {
    await db.prepare('UPDATE mapp_notify_permits SET token = NULL, last_status = ? WHERE id = ?').bind(status, permit.id).run()
    return { sent: true, channel: 'mapp_permit' }
  }
  if (status >= 400 && status < 500 && status !== 429) {
    await db.prepare('UPDATE mapp_notify_permits SET token = NULL, last_status = ? WHERE id = ?').bind(status, permit.id).run()
  } else {
    await db.prepare('UPDATE mapp_notify_permits SET used_at = NULL, last_status = ? WHERE id = ?').bind(status, permit.id).run()
  }
  return { sent: false, reason: `微应用私信投递失败（HTTP ${status}）` }
}

// ---------- 挂到 app 上 ----------

/** 在会话中间件之前调用：处理 /api/mapp/rpc（跨域、验 JWT、转发） */
export function mountMappEntry(app: Hono<AppEnv>) {
  app.use('/mapp/rpc', async (c) => {
    const cfg = config(c)
    const origin = cfg?.forumOrigin ?? new URL((c.env as MEnv).MAPP_FORUM_BASE || 'https://linux.do').origin
    if (!cfg) return cors(json(404, { error: 'mapp_disabled', message: '服务器没开微应用入口（没设 MAPP_APP_ID）' }), origin)
    if (c.req.method === 'OPTIONS') {
      return cors(
        new Response(null, {
          status: 204,
          headers: {
            'access-control-allow-methods': 'POST, OPTIONS',
            'access-control-allow-headers': 'Authorization, Content-Type',
            'access-control-max-age': '600',
          },
        }),
        origin,
      )
    }
    if (c.req.method !== 'POST') return cors(json(405, { error: 'method', message: '只接受 POST' }), origin)
    const reqOrigin = c.req.header('origin')
    if (reqOrigin && reqOrigin !== origin) return cors(json(403, { error: 'bad_origin', message: '请求来源不对' }), origin)

    const input = await c.req.json<{ method?: unknown; path?: unknown; body?: unknown; profile?: Profile }>().catch(() => null)
    const method = typeof input?.method === 'string' ? input.method.toUpperCase() : ''
    const path = typeof input?.path === 'string' ? input.path : ''
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || !path.startsWith('/') || path.length > 2000) {
      return cors(json(400, { error: 'bad_request', message: '请求格式不对' }), origin)
    }
    let inner: URL
    try {
      inner = new URL(`/api${path}`, c.req.url)
    } catch {
      return cors(json(400, { error: 'bad_request', message: '请求格式不对' }), origin)
    }
    const route = inner.pathname.slice(4)
    // 只认规范化之后的路径（%2e%2e 之类会被解析掉），所以白名单查的就是真正会走到的路由
    if (!inner.pathname.startsWith('/api/') || /\/\/|\\|#/.test(path)) {
      return cors(json(400, { error: 'bad_request', message: '请求格式不对' }), origin)
    }
    if (!ALLOW.some(([m, re]) => m === method && re.test(route))) {
      return cors(json(404, { error: 'not_in_mapp', message: '这个功能请到网页版使用' }), origin)
    }

    // 身份：带了 JWT 就必须验过；没带就是论坛访客
    let user: User | null = null
    const authz = c.req.header('authorization')
    if (authz) {
      try {
        const claims = await verifyMappRequest({
          authorization: authz,
          keyFor: keyFinder(cfg),
          issuer: cfg.forum,
          audience: cfg.audience,
          appId: cfg.appId,
          channels: cfg.channels,
          method: c.req.method,
          url: `${cfg.audience}${new URL(c.req.url).pathname}${new URL(c.req.url).search}`,
        })
        user = await userFromClaims(c, cfg.forum, claims, input?.profile)
      } catch (e) {
        const reason = e instanceof MappAuthError ? e.reason : 'server'
        console.warn('mapp auth:', reason, e instanceof MappAuthError ? describeToken(authz, cfg) : e instanceof Error ? e.message : e)
        return cors(json(401, { error: 'mapp_auth', reason, message: AUTH_MESSAGES[reason] ?? AUTH_MESSAGES.default }), origin)
      }
    }

    const headers = new Headers({ accept: 'application/json', origin: inner.origin })
    // 内部转发的请求没有前门标记，直接把认出来的访客 IP 放进 cf-connecting-ip（见 worker/client-ip.ts）
    const ip = clientIp((n) => c.req.header(n))
    if (ip) headers.set('cf-connecting-ip', ip)
    if (method !== 'GET' && input?.body !== undefined) headers.set('content-type', 'application/json')
    const req = new Request(inner.toString(), {
      method,
      headers,
      body: method !== 'GET' && input?.body !== undefined ? JSON.stringify(input.body) : undefined,
    })
    mappUsers.set(req, user)
    let ctx: Parameters<typeof app.fetch>[2]
    try {
      ctx = c.executionCtx as Parameters<typeof app.fetch>[2]
    } catch {
      ctx = undefined
    }
    const res = await app.fetch(req, c.get('rawEnv') ?? c.env, ctx)
    let body: unknown = null
    const text = await res.text()
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = { error: 'bad_response', message: '服务器返回的内容不对' }
    }
    if (res.ok) body = await captureFlowPay(c, user, body, cfg)
    return cors(json(res.status, body), origin)
  })
}

/** 在会话中间件之后调用：微应用转发来的请求用 JWT 对应的用户 */
export function mountMapp(app: Hono<AppEnv>) {
  app.use('*', async (c, next) => {
    if (mappUsers.has(c.req.raw)) c.set('user', mappUsers.get(c.req.raw) ?? null)
    await next()
    // 写操作之后顺手看看有没有人排到了要发私信（排队轮转发生在各种写操作里）
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.res.status < 400) {
      try {
        const ctx = c.executionCtx
        ctx.waitUntil(deliverQueueTurnNotices(c.env).catch(() => 0))
      } catch {
        // 测试里没有执行上下文，等定时任务
      }
    }
  })

  // LINUX DO 登录回来后，如果是从微应用的付款或管理员主页跳转来的，接着跳过去（完整保留 Set-Cookie 登录态）
  app.use('/auth/callback', async (c, next) => {
    await next()
    if (c.res.status !== 302 || c.res.headers.get('location') !== '/') return
    const redirectTo = getCookie(c, PAY_COOKIE)
      ? { to: '/api/mapp/pay', cookie: PAY_COOKIE }
      : getCookie(c, PROFILE_COOKIE)
        ? { to: '/api/mapp/profile', cookie: PROFILE_COOKIE }
        : null
    if (!redirectTo) return
    const headers = new Headers(c.res.headers)
    headers.set('location', redirectTo.to)
    headers.set('cache-control', 'no-store')
    const secure = new URL(c.req.url).protocol === 'https:' ? '; Secure' : ''
    headers.append('set-cookie', `${redirectTo.cookie}=; Max-Age=0; Path=/api; HttpOnly; SameSite=Lax${secure}`)
    c.res = new Response(null, { status: 302, headers })
  })
}

/** 和其他路由一起挂（在同源检查等中间件之后）：付款跳转、到账查询、私信提醒许可 */
export function mountMappRoutes(app: Hono<AppEnv>) {
  // 排查用：浏览器直接打开就能看到微应用入口开没开、服务器能不能取到论坛公钥。不含任何密钥。
  app.get('/mapp/health', async (c) => {
    const cfg = config(c)
    const body = cfg
      ? {
          enabled: true,
          app_id: cfg.appId,
          issuer: cfg.forum,
          audience: cfg.audience,
          sandbox: cfg.channels.includes('sandbox' as never),
          jwks: await jwksStatus(cfg),
        }
      : { enabled: false, message: '服务器没设 MAPP_APP_ID，微应用入口关着' }
    return c.json(body, 200, { 'cache-control': 'no-store' })
  })

  // 网页版：去付微应用里开的那张单。没登录先用 LINUX DO 登录。
  app.get('/mapp/pay', async (c) => {
    const user = c.get('user')
    if (!user) {
      setCookie(c, PAY_COOKIE, '1', { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/api', maxAge: 900 })
      return c.redirect('/api/auth/login')
    }
    deleteCookie(c, PAY_COOKIE, { path: '/api' })
    const link = await c.env.DB.prepare('SELECT ref_id, url, created_at FROM mapp_pay_links WHERE user_id = ?')
      .bind(user.id)
      .first<{ ref_id: string; url: string; created_at: number }>()
    if (!link || Date.now() - link.created_at > PAY_LINK_TTL) {
      return PAY_PAGE('没有待付款的单', `没找到你（${user.username}）在微应用里刚开的付款单。请回到 LINUX DO 微应用重新点一次付款；如果网页版登录的不是同一个账号，先退出再用同一个账号登录。`)
    }
    if (link.ref_id.startsWith('direct-tip-')) {
      const url = await contributorTipUrl(c.env.DB, user.id, link.ref_id.slice('direct-tip-'.length))
      return url ? c.redirect(url) : PAY_PAGE('贡献者未开启接受打赏', '这位贡献者已关闭接受打赏，或这次领取已作废。')
    }
    if (!link.url.startsWith(ldcPayPrefix(c.env))) return PAY_PAGE('付款链接无效', '请回到微应用重新发起付款。')
    const status = await payStatus(c.env.DB, user.id, link.ref_id)
    if (status && status !== 'pending') {
      return PAY_PAGE('这笔已经付过了', '这张单已经付款或已关闭，回到 LINUX DO 微应用就能看到最新状态。')
    }
    return c.redirect(link.url)
  })

  // 微应用（管理员）：登记点击头像要打开的 LINUX DO 用户名，随后前端打开固定外链 /api/mapp/profile
  app.post('/mapp/profile-link', async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required', message: '请先登录' }, 401)
    if (!user.is_admin) return c.json({ error: 'forbidden', message: '只有管理员才能使用这个功能' }, 403)
    const b = await c.req.json<{ username?: unknown }>().catch(() => null)
    const username = typeof b?.username === 'string' ? b.username.trim() : ''
    if (!PROFILE_USERNAME_RE.test(username)) {
      return c.json({ error: 'bad_username', message: '用户名格式不对' }, 400)
    }
    await c.env.DB.prepare(
      `INSERT INTO mapp_profile_links (user_id, username, created_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, created_at = excluded.created_at`,
    )
      .bind(user.id, username, Date.now())
      .run()
    return c.json({ ok: true })
  })

  // 网页版（管理员）：跳到微应用里刚点击的用户的 LINUX DO 主页。没登录先用 LINUX DO 登录。
  app.get('/mapp/profile', async (c) => {
    const user = c.get('user')
    if (!user) {
      setCookie(c, PROFILE_COOKIE, '1', { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/api', maxAge: 900 })
      return c.redirect('/api/auth/login')
    }
    deleteCookie(c, PROFILE_COOKIE, { path: '/api' })
    if (!user.is_admin) return PAY_PAGE('只有管理员可用', '这个入口只给管理员打开用户主页用。')
    const link = await c.env.DB.prepare('SELECT username, created_at FROM mapp_profile_links WHERE user_id = ?')
      .bind(user.id)
      .first<{ username: string; created_at: number }>()
    if (!link || Date.now() - link.created_at > PROFILE_LINK_TTL || !PROFILE_USERNAME_RE.test(link.username)) {
      return PAY_PAGE('没有待打开的用户主页', '没找到你刚点击的用户，请回到 LINUX DO 微应用重新点一次用户头像。')
    }
    const forum = ((c.env as MEnv).MAPP_FORUM_BASE || 'https://linux.do').replace(/\/+$/, '')
    return c.redirect(`${forum}/u/${encodeURIComponent(link.username)}`)
  })

  // 微应用：查刚开的那张单到账没有（只能查自己的）
  app.get('/mapp/pay-status', async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required', message: '请先登录' }, 401)
    const id = c.req.query('id') ?? ''
    const status = await payStatus(c.env.DB, user.id, id)
    if (status === null) return c.json({ error: 'no_order', message: '没有这张单' }, 404)
    return c.json({ id, status, paid: status !== 'pending' })
  })

  // 微应用：私信提醒许可（平台在用户点按钮时给的一次性 token）
  app.get('/mapp/notify', async (c) => {
    const user = c.get('user')
    if (!user || !mappUsers.has(c.req.raw)) return c.json({ error: 'login_required', message: '请在论坛微应用里使用' }, 401)
    const row = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n, MAX(expires_at) AS until FROM mapp_notify_permits
        WHERE user_id = ? AND used_at IS NULL AND token IS NOT NULL AND expires_at > ?`,
    )
      .bind(user.id, Date.now())
      .first<{ n: number; until: number | null }>()
    return c.json({ armed: (row?.n ?? 0) > 0, permits: row?.n ?? 0, until: row?.until ?? null })
  })

  app.post('/mapp/notify', async (c) => {
    const user = c.get('user')
    const cfg = config(c)
    if (!cfg || !user || !mappUsers.has(c.req.raw)) return c.json({ error: 'login_required', message: '请在论坛微应用里使用' }, 401)
    const b = await c.req.json<{ token?: unknown; deliveryUrl?: unknown; expiresAt?: unknown }>().catch(() => null)
    const deliveryUrl = validDeliveryUrl(cfg.forum, b?.deliveryUrl)
    const token = typeof b?.token === 'string' && b.token.length > 0 && b.token.length <= 4096 ? b.token : null
    const t = Date.now()
    const maxExp = t + 31 * 24 * 60 * 60 * 1000
    const expiresAt = Number.isSafeInteger(b?.expiresAt) ? Math.min(Number(b!.expiresAt), maxExp) : t + 30 * 24 * 60 * 60 * 1000
    if (!deliveryUrl || !token || expiresAt <= t) return c.json({ error: 'bad_permit', message: '提醒许可格式不对' }, 400)
    const { n } = (await c.env.DB.prepare(
      'SELECT COUNT(*) AS n FROM mapp_notify_permits WHERE user_id = ? AND used_at IS NULL AND token IS NOT NULL AND expires_at > ?',
    )
      .bind(user.id, t)
      .first<{ n: number }>())!
    if (n >= 5) return c.json({ error: 'too_many', message: '已经开了 5 次提醒，用掉一些再开' }, 409)
    await c.env.DB.prepare(
      `INSERT INTO mapp_notify_permits (id, user_id, token, delivery_url, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(crypto.randomUUID(), user.id, token, deliveryUrl, expiresAt, t)
      .run()
    return c.json({ ok: true, permits: n + 1 })
  })
}
