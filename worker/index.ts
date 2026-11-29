import { Hono } from 'hono'
import type { Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { createHash } from 'node:crypto'
import {
  b64urlEncode,
  randomChallenge,
  verifyAuthentication,
  verifyRegistration,
  WebAuthnError,
  SUPPORTED_ALGS,
  type Alg,
} from './webauthn'
import { ldcDistribute, ldcOrderPaid, moneyCents } from './ldc'
import { handleTipNotify, mountCommunity, runTipForwards } from './community'
import { mountSearch } from './search'
import { dispatchUserNotify, mountExtras, pruneColdData } from './extras'
import { drainDeferredJobs } from './defer-queue'
import { mountCluster, refreshClusterHealth } from './cluster'
import { mountCarpool } from './carpool'
import { handleCarpoolLdcNotify, mountCarpoolV2, runCarpoolExpiryReminders } from './carpool-v2'
import { mountFaq } from './faq'
import { mountAdminStats, refreshAdminOverviewDaily } from './admin-stats'
import { applyFormatPrefix, checkAgainstFormat, formatFromPattern, formatHint, looksLikeUrl, parseFormat, storedFormat } from './code-format'
import {
  computeTrust, handleStakeNotify, restrictedMessage, settleStake, rewardPctFor, runTrustJobs, scaledLimit, trustAdmin, trustApp, trustDev,
  trustEffects, withTrustDeposit,
} from './trust'
import { relayLanes, queueTurn, type Lanes } from './relay-queue'
import { pageOf, paged } from './paging'
import { auditTokenCall, authenticateToken, bearerOf, mountApiTokens, pruneTokenLogs, rewriteV1, type TokenInfo } from './api-tokens'
import { deliverQueueTurnNotices, mountMapp, mountMappEntry, mountMappRoutes } from './mapp'

export interface Env {
  DB: D1Database
  LINUXDO_CLIENT_ID: string
  LINUXDO_CLIENT_SECRET: string
  LINUXDO_BASE?: string
  MIN_TRUST_LEVEL?: string
  MAX_CLAIMS_PER_DAY?: string
  MAX_SHARES_PER_DAY?: string
  /** 只在本地 .dev.vars 里设成 "1"：开放 /api/auth/dev-login，方便不连 LinuxDO 也能测试 */
  DEV_LOGIN?: string
  /** 管理员的 LinuxDO 用户名，逗号分隔，不分大小写 */
  ADMIN_USERNAMES?: string
  /** LINUX DO Credit 商户凭证（wrangler secret put），没设就不发 LDC */
  LDC_CLIENT_ID?: string
  LDC_CLIENT_SECRET?: string
  LDC_BASE?: string
  /** 测试账号的登录密码（wrangler secret put），不设就没有测试账号入口 */
  TEST_LOGIN_SECRET?: string
  LINUXDO_DM_API_KEY?: string
  LINUXDO_DM_USERNAME?: string
  /** Passkey 的 RP ID（网站域名，比如 exchange.fshark.cloud）；不设就用请求的域名 */
  PASSKEY_RP_ID?: string
}

type User = {
  id: number
  linuxdo_id: number
  username: string
  name: string | null
  avatar_url: string | null
  trust_level: number
  is_admin: boolean
}

export type AppEnv = { Bindings: Env; Variables: { user: User | null; rawEnv: Env; apiToken: TokenInfo | null } }

const SESSION_COOKIE = 'sid'
const STATE_COOKIE = 'oauth_state'
const SESSION_DAYS = 30
const DAY = 24 * 60 * 60 * 1000

const LIMITS = {
  productName: 40,
  code: 200,
  note: 200,
  codesPerPost: 20,
  description: 200,
  pattern: 200,
  maxUses: 1000,
  reason: 200,
  /** 每人同时最多几条待审核的产品申请 */
  pendingRequests: 3,
  adminNote: 200,
  /** 单笔奖励上限：10000 LDC（单位：分） */
  rewardCents: 1_000_000,
  /** 邀请链接最长多少字符（码本身还是 code） */
  url: 1000,
  /** 兑换时限最长 7 天（分钟） */
  redeemWindow: 7 * 24 * 60,
}

const app = new Hono<AppEnv>().basePath('/api')

// ---------- 小工具 ----------

const now = () => Date.now()
const num = (v: string | undefined, d: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}

function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes))
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export function productKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

// 测试账号：只有一个普通用户，永远不是管理员。linuxdo_id 用负数，真实 LinuxDO 账号不会撞上。
// 用户名用中文，LinuxDO 不允许中文用户名。
const TEST_ACCOUNT = { id: -2, username: '测试用户' } as const

function isAdmin(env: Env, username: string, linuxdoId?: number) {
  // 负数 id 都是测试账号，一律不是管理员
  if (linuxdoId !== undefined && linuxdoId < 0) return false
  const list = (env.ADMIN_USERNAMES ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  return list.includes(username.toLowerCase())
}

function isSecure(c: Context<AppEnv>) {
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  return proto === 'https' || new URL(c.req.url).protocol === 'https:'
}

function fail(c: Context<AppEnv>, status: 400 | 401 | 402 | 403 | 404 | 409 | 429, error: string, message: string) {
  return c.json({ error, message }, status)
}

// ---------- 设置 ----------

type Settings = {
  ldc_enabled: boolean
  share_reward_cents: number
  claim_reward_cents: number
  daily_cap_cents: number
  hold_hours: number
  relay_enabled: boolean
  relay_deposit_cents: number
  queue_premium_cents: number
  /** 领到码后提醒多少分钟内去兑换；0 = 不提醒 */
  redeem_window_minutes: number
  /** 单条奖励发放最大重试次数（0 = 不限制，默认 5 次），防止 LDC 池余额不足或异常时反复重试压垮服务 */
  payout_max_retries: number
}

const SETTING_DEFAULTS: Settings = {
  ldc_enabled: false,
  share_reward_cents: 0,
  claim_reward_cents: 0,
  daily_cap_cents: 0,
  hold_hours: 24,
  relay_enabled: false,
  relay_deposit_cents: 500,
  queue_premium_cents: 20000,
  redeem_window_minutes: 30,
  payout_max_retries: 5,
}

async function getSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>()
  const m = new Map(results.map((r) => [r.key, r.value]))
  const int = (k: keyof Settings) => {
    const n = Number(m.get(k))
    return Number.isInteger(n) && n >= 0 ? n : (SETTING_DEFAULTS[k] as number)
  }
  return {
    ldc_enabled: m.get('ldc_enabled') === '1',
    share_reward_cents: int('share_reward_cents'),
    claim_reward_cents: int('claim_reward_cents'),
    daily_cap_cents: int('daily_cap_cents'),
    hold_hours: int('hold_hours'),
    relay_enabled: m.get('relay_enabled') === '1',
    relay_deposit_cents: int('relay_deposit_cents') || SETTING_DEFAULTS.relay_deposit_cents,
    queue_premium_cents: int('queue_premium_cents') || SETTING_DEFAULTS.queue_premium_cents,
    redeem_window_minutes: int('redeem_window_minutes'),
    payout_max_retries: int('payout_max_retries'),
  }
}

function ldcConfigured(env: Env) {
  return Boolean(env.LDC_CLIENT_ID && env.LDC_CLIENT_SECRET)
}

// ---------- 凭证（管理员在后台填，存在数据库里，优先于环境变量） ----------

export const CREDENTIAL_KEYS = [
  'LINUXDO_CLIENT_ID',
  'LINUXDO_CLIENT_SECRET',
  'LDC_CLIENT_ID',
  'LDC_CLIENT_SECRET',
  'TEST_LOGIN_SECRET',
  'LINUXDO_DM_API_KEY',
  'LINUXDO_DM_USERNAME',
] as const
type CredentialKey = (typeof CREDENTIAL_KEYS)[number]
const CREDENTIALS_TTL_MS = 30_000
let credentialCache: { at: number; values: Partial<Record<CredentialKey, string>> } | null = null

async function storedCredentials(db: D1Database) {
  if (credentialCache && Date.now() - credentialCache.at < CREDENTIALS_TTL_MS) return credentialCache.values
  const values: Partial<Record<CredentialKey, string>> = {}
  try {
    const { results } = await db.prepare('SELECT key, value FROM credentials').all<{ key: string; value: string }>()
    for (const r of results) if ((CREDENTIAL_KEYS as readonly string[]).includes(r.key)) values[r.key as CredentialKey] = r.value
  } catch {
    // 还没跑迁移 0009 时没有这张表，当作没填
  }
  credentialCache = { at: Date.now(), values }
  return values
}

export async function withCredentials(env: Env): Promise<Env> {
  const stored = await storedCredentials(env.DB)
  if (!Object.keys(stored).length) return env
  return { ...env, ...stored }
}

app.use('*', async (c, next) => {
  c.set('rawEnv', c.env)
  c.env = await withCredentials(c.env)
  await next()
})

function rawEnvOf(c: Context<AppEnv>): Env {
  return c.get('rawEnv') ?? c.env
}

// LINUX DO 微应用入口（跨域 + 平台 JWT），要在会话和同源检查之前
mountMappEntry(app)

// ---------- 会话 ----------

app.use('*', async (c, next) => {
  c.set('user', null)
  c.set('apiToken', null)
  // 带了 API 令牌（Authorization: Bearer）：用令牌认人，不看 Cookie；权限和这个用户登录网页时一样（见 worker/api-tokens.ts）
  const bearer = bearerOf(c.req.header('authorization'))
  if (bearer) {
    const r = await authenticateToken(c, bearer, (u) => ({ ...u, is_admin: isAdmin(c.env, u.username, u.linuxdo_id) }))
    if (r instanceof Response) return r
    c.set('user', r.user)
    c.set('apiToken', r.token)
    await next()
    await auditTokenCall(c)
    return
  }
  const token = getCookie(c, SESSION_COOKIE)
  if (token) {
    const row = await c.env.DB.prepare(
      `SELECT u.id, u.linuxdo_id, u.username, u.name, u.avatar_url, u.trust_level
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(await sha256(token), now())
      .first<Omit<User, 'is_admin'>>()
    if (row) c.set('user', { ...row, is_admin: isAdmin(c.env, row.username, row.linuxdo_id) })
  }
  await next()
})

// 微应用转发来的请求用平台 JWT 对应的用户
mountMapp(app)

// 写操作只接受同源请求（Cookie 是 SameSite=Lax，这里再加一道）。
// 用 API 令牌的请求不需要：浏览器不会自动带 Authorization 头，跨站伪造不了。
app.use('*', async (c, next) => {
  // LDC 付款回调是 LDC 服务器直接调的，没有 Origin，靠验签把关
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.path !== '/api/ldc/notify' && !c.get('apiToken')) {
    const origin = c.req.header('origin')
    if (!origin || origin !== new URL(c.req.url).origin) {
      return fail(c, 403, 'bad_origin', '请求来源不对')
    }
  }
  await next()
})

// 写操作成功后清掉广场缓存（付款回调是 GET，在回调里单独清）
app.use('*', async (c, next) => {
  await next()
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.res.status < 400) dropProductsCache(c)
})

function requireUser(c: Context<AppEnv>) {
  return c.get('user')
}

async function createSession(c: Context<AppEnv>, userId: number) {
  const token = randomToken()
  const t = now()
  await c.env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(await sha256(token), userId, t, t + SESSION_DAYS * DAY)
    .run()
  noStore(c)
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 3600,
  })
}

async function upsertUser(
  db: D1Database,
  u: { id: number; username: string; name?: string | null; avatar_url?: string | null; trust_level: number },
) {
  const t = now()
  const row = await db
    .prepare(
      `INSERT INTO users (linuxdo_id, username, name, avatar_url, trust_level, created_at, last_login_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
       ON CONFLICT(linuxdo_id) DO UPDATE SET
         username = excluded.username, name = excluded.name, avatar_url = excluded.avatar_url,
         trust_level = excluded.trust_level, last_login_at = excluded.last_login_at
       RETURNING id`,
    )
    .bind(u.id, u.username, u.name ?? null, u.avatar_url ?? null, u.trust_level, t)
    .first<{ id: number }>()
  return row!.id
}

// ---------- LinuxDO OAuth ----------

function redirectUri(c: Context<AppEnv>) {
  return new URL('/api/auth/callback', c.req.url).toString()
}

app.get('/auth/login', (c) => {
  noStore(c)
  if (!c.env.LINUXDO_CLIENT_ID || !c.env.LINUXDO_CLIENT_SECRET) {
    return c.redirect('/?login_error=config')
  }
  const state = randomToken(16)
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: 'Lax',
    path: '/',
    maxAge: 600,
  })
  const base = c.env.LINUXDO_BASE || 'https://connect.linux.do'
  const url = new URL('/oauth2/authorize', base)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', c.env.LINUXDO_CLIENT_ID)
  url.searchParams.set('redirect_uri', redirectUri(c))
  url.searchParams.set('state', state)
  return c.redirect(url.toString())
})

type LinuxDoUser = {
  id: number
  username: string
  name?: string | null
  avatar_template?: string | null
  avatar_url?: string | null
  trust_level?: number
  active?: boolean
  silenced?: boolean
}

function avatarFrom(u: LinuxDoUser) {
  if (u.avatar_url) return u.avatar_url
  if (u.avatar_template) {
    const p = u.avatar_template.replace('{size}', '96')
    return p.startsWith('http') ? p : `https://linux.do${p}`
  }
  return null
}

app.get('/auth/callback', async (c) => {
  noStore(c)
  const code = c.req.query('code')
  const state = c.req.query('state')
  const expected = getCookie(c, STATE_COOKIE)
  deleteCookie(c, STATE_COOKIE, { path: '/' })
  deleteCookie(c, STATE_COOKIE, { path: '/api/auth' })
  if (!code || !state || !expected || state !== expected) {
    return c.redirect('/?login_error=state')
  }
  if (!c.env.LINUXDO_CLIENT_ID || !c.env.LINUXDO_CLIENT_SECRET) {
    return c.redirect('/?login_error=config')
  }

  const base = c.env.LINUXDO_BASE || 'https://connect.linux.do'
  let tokenRes: Response
  try {
    tokenRes = await fetch(new URL('/oauth2/token', base), {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        authorization: 'Basic ' + btoa(`${c.env.LINUXDO_CLIENT_ID}:${c.env.LINUXDO_CLIENT_SECRET}`),
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(c),
        client_id: c.env.LINUXDO_CLIENT_ID,
        client_secret: c.env.LINUXDO_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return c.redirect('/?login_error=token')
  }
  if (!tokenRes.ok) return c.redirect('/?login_error=token')
  const tok = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null
  if (!tok?.access_token) return c.redirect('/?login_error=token')

  let userRes: Response
  try {
    userRes = await fetch(new URL('/api/user', base), {
      headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return c.redirect('/?login_error=user')
  }
  if (!userRes.ok) return c.redirect('/?login_error=user')
  const lu = (await userRes.json().catch(() => null)) as LinuxDoUser | null
  if (!lu?.id || !lu.username) return c.redirect('/?login_error=user')
  if (lu.active === false || lu.silenced === true) return c.redirect('/?login_error=blocked')

  const id = await upsertUser(c.env.DB, {
    id: lu.id,
    username: lu.username,
    name: lu.name,
    avatar_url: avatarFrom(lu),
    trust_level: lu.trust_level ?? 0,
  })
  await createSession(c, id)
  return c.redirect('/')
})

// 仅本地测试：.dev.vars 里 DEV_LOGIN=1 时可用，线上没有这个变量就是 404
app.get('/auth/dev-login', async (c) => {
  if (c.env.DEV_LOGIN !== '1') return c.notFound()
  const username = (c.req.query('u') || 'tester').slice(0, 20)
  const trust = num(c.req.query('tl'), 2)
  const fakeId = 900000 + [...username].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 99999, 7)
  const id = await upsertUser(c.env.DB, { id: fakeId, username, name: username, avatar_url: null, trust_level: trust })
  await createSession(c, id)
  return c.redirect(c.req.query('to') || '/')
})

// 测试账号登录：密码是 Worker 机密 TEST_LOGIN_SECRET，没设就是 404
app.post('/auth/test-login', async (c) => {
  const secret = c.env.TEST_LOGIN_SECRET
  if (!secret) return c.notFound()
  const body = await c.req.json<{ password?: string }>().catch(() => null)
  const given = typeof body?.password === 'string' ? body.password : ''
  // 比较哈希，不按字符逐个比较原文
  if ((await sha256(given)) !== (await sha256(secret))) {
    await new Promise((r) => setTimeout(r, 500))
    return fail(c, 403, 'bad_password', '测试账号密码不对')
  }
  const acct = TEST_ACCOUNT
  const id = await upsertUser(c.env.DB, {
    id: acct.id,
    username: acct.username,
    name: acct.username,
    avatar_url: null,
    trust_level: 2,
  })
  await createSession(c, id)
  return c.json({ ok: true })
})

app.post('/auth/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE)
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run()
  }
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

// ---------- Passkey 登录 ----------
// 先用 LinuxDO 登录，再绑定 Passkey；之后用 Passkey 登录拿到的会话和 OAuth 登录完全一样（同一个 createSession）。
// 挑战存数据库，5 分钟有效、用一次就删；浏览器只拿到随机 token（Cookie，只发给 /api/auth/passkey）。

const PASSKEY_COOKIE = 'pk_chal'
const PASSKEY_COOKIE_PATH = '/api/auth/passkey'
const PASSKEY_CHALLENGE_MS = 5 * 60 * 1000
const PASSKEY_MAX_PER_USER = 10
const PASSKEY_NAME_MAX = 40
const PASSKEY_RP_NAME = 'DO Exchange'

type PasskeyRow = {
  id: string
  user_id: number
  user_handle: string
  public_key: string
  alg: number
  sign_count: number
}

/** RP ID 和允许的来源：PASSKEY_RP_ID 只在它就是当前域名或上级域名时生效，其他情况用请求的域名 */
function passkeyRp(c: Context<AppEnv>) {
  const url = new URL(c.req.url)
  const host = url.hostname.toLowerCase()
  const configured = (c.env.PASSKEY_RP_ID ?? '').trim().toLowerCase()
  const rpId = configured && (host === configured || host.endsWith(`.${configured}`)) ? configured : host
  // 反向代理后面可能拿到 http，同一个域名的 https 也算本站
  const origins = [...new Set([url.origin, `https://${host}`])]
  return { rpId, origins }
}

function noStore(c: Context<AppEnv>) {
  c.header('cache-control', 'no-store')
}

function cleanPasskeyName(v: unknown) {
  return typeof v === 'string' ? v.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, PASSKEY_NAME_MAX) : ''
}

async function savePasskeyChallenge(
  c: Context<AppEnv>,
  purpose: 'register' | 'login',
  userId: number | null,
  userHandle: string | null,
) {
  const token = randomToken()
  const challenge = randomChallenge()
  const t = now()
  await c.env.DB.batch([
    // 顺手清掉过期的，表里最多只有最近 5 分钟的
    c.env.DB.prepare('DELETE FROM passkey_challenges WHERE expires_at < ?').bind(t),
    c.env.DB.prepare(
      'INSERT INTO passkey_challenges (token_hash, purpose, user_id, user_handle, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(await sha256(token), purpose, userId, userHandle, challenge, t + PASSKEY_CHALLENGE_MS),
  ])
  setCookie(c, PASSKEY_COOKIE, token, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: 'Strict',
    path: PASSKEY_COOKIE_PATH,
    maxAge: PASSKEY_CHALLENGE_MS / 1000,
  })
  return challenge
}

/** 取出并删掉挑战；过期、用途不对、不是这个用户的都当作没有 */
async function takePasskeyChallenge(c: Context<AppEnv>, purpose: 'register' | 'login', userId: number | null) {
  const token = getCookie(c, PASSKEY_COOKIE)
  deleteCookie(c, PASSKEY_COOKIE, { path: PASSKEY_COOKIE_PATH })
  if (!token) return null
  const row = await c.env.DB.prepare(
    'DELETE FROM passkey_challenges WHERE token_hash = ? RETURNING purpose, user_id, user_handle, challenge, expires_at',
  )
    .bind(await sha256(token))
    .first<{ purpose: string; user_id: number | null; user_handle: string | null; challenge: string; expires_at: number }>()
  if (!row || row.purpose !== purpose || row.expires_at < now()) return null
  if (purpose === 'register' && row.user_id !== userId) return null
  return row
}

function passkeyFail(c: Context<AppEnv>, e: unknown) {
  if (e instanceof WebAuthnError) return fail(c, 400, 'passkey_invalid', e.message)
  throw e
}

// 1. 绑定：拿注册参数（要先登录）
app.post('/auth/passkey/register/options', async (c) => {
  noStore(c)
  const u = requireUser(c)
  if (!u) return fail(c, 401, 'login_required', '请先用 LINUX DO 登录')
  if (u.linuxdo_id < 0) return fail(c, 403, 'test_account', '测试账号不能绑定 Passkey')
  const { results } = await c.env.DB.prepare(
    'SELECT id, user_handle, transports FROM passkeys WHERE user_id = ? ORDER BY created_at',
  )
    .bind(u.id)
    .all<{ id: string; user_handle: string; transports: string | null }>()
  if (results.length >= PASSKEY_MAX_PER_USER) {
    return fail(c, 409, 'too_many_passkeys', `每个账号最多绑定 ${PASSKEY_MAX_PER_USER} 个 Passkey，先删掉不用的`)
  }
  const userHandle = results[0]?.user_handle ?? b64urlEncode(crypto.getRandomValues(new Uint8Array(32)))
  const { rpId } = passkeyRp(c)
  const challenge = await savePasskeyChallenge(c, 'register', u.id, userHandle)
  return c.json({
    options: {
      challenge,
      rp: { id: rpId, name: PASSKEY_RP_NAME },
      user: { id: userHandle, name: u.username, displayName: u.name || u.username },
      pubKeyCredParams: SUPPORTED_ALGS.map((alg) => ({ type: 'public-key', alg })),
      timeout: PASSKEY_CHALLENGE_MS,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      // 已经绑过的不让同一台设备重复绑
      excludeCredentials: results.map((p) => ({
        type: 'public-key',
        id: p.id,
        ...(p.transports ? { transports: p.transports.split(',') } : {}),
      })),
    },
  })
})

// 2. 绑定：校验设备返回的结果，存公钥
app.post('/auth/passkey/register', async (c) => {
  noStore(c)
  const u = requireUser(c)
  if (!u) return fail(c, 401, 'login_required', '请先用 LINUX DO 登录')
  if (u.linuxdo_id < 0) return fail(c, 403, 'test_account', '测试账号不能绑定 Passkey')
  const body = await c.req.json<{ credential?: unknown; name?: unknown }>().catch(() => null)
  const chal = await takePasskeyChallenge(c, 'register', u.id)
  if (!chal || !chal.user_handle) return fail(c, 400, 'challenge_expired', '验证已过期，请重新添加')
  const { rpId, origins } = passkeyRp(c)
  let v
  try {
    v = await verifyRegistration({
      credential: (body?.credential ?? {}) as Parameters<typeof verifyRegistration>[0]['credential'],
      challenge: chal.challenge,
      origins,
      rpId,
      requireUV: true,
    })
  } catch (e) {
    return passkeyFail(c, e)
  }
  const name = cleanPasskeyName(body?.name) || (v.backedUp ? '已同步的 Passkey' : '这台设备的 Passkey')
  const t = now()
  // 数量上限和重复绑定都在同一条语句里判断，避免并发时多绑
  const row = await c.env.DB.prepare(
    `INSERT INTO passkeys (id, user_id, user_handle, public_key, alg, sign_count, transports, backed_up, name, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
      WHERE (SELECT count(*) FROM passkeys WHERE user_id = ?2) < ?11
     ON CONFLICT(id) DO NOTHING
     RETURNING id`,
  )
    .bind(
      v.credentialId,
      u.id,
      chal.user_handle,
      JSON.stringify(v.publicKey),
      v.alg,
      v.signCount,
      v.transports.join(',') || null,
      v.backedUp ? 1 : 0,
      name,
      t,
      PASSKEY_MAX_PER_USER,
    )
    .first<{ id: string }>()
  if (!row) {
    const exists = await c.env.DB.prepare('SELECT 1 AS x FROM passkeys WHERE id = ?').bind(v.credentialId).first()
    if (exists) return fail(c, 409, 'passkey_exists', '这个 Passkey 已经绑定过了')
    return fail(c, 409, 'too_many_passkeys', `每个账号最多绑定 ${PASSKEY_MAX_PER_USER} 个 Passkey，先删掉不用的`)
  }
  return c.json({
    passkey: { id: v.credentialId, name, backed_up: v.backedUp ? 1 : 0, created_at: t, last_used_at: null },
  })
})

// 3. 登录：拿登录参数（不用先登录；不列出凭证，让设备自己选本站的 Passkey）
app.post('/auth/passkey/login/options', async (c) => {
  noStore(c)
  const { rpId } = passkeyRp(c)
  const challenge = await savePasskeyChallenge(c, 'login', null, null)
  return c.json({
    options: { challenge, rpId, timeout: PASSKEY_CHALLENGE_MS, userVerification: 'required', allowCredentials: [] },
  })
})

// 4. 登录：校验签名，建会话（和 LinuxDO 登录用同一个 createSession，权限一样）
app.post('/auth/passkey/login', async (c) => {
  noStore(c)
  const body = await c.req.json<{ credential?: Record<string, unknown> }>().catch(() => null)
  const chal = await takePasskeyChallenge(c, 'login', null)
  if (!chal) return fail(c, 400, 'challenge_expired', '验证已过期，请重新登录')
  const cred = (body?.credential ?? {}) as Parameters<typeof verifyAuthentication>[0]['credential']
  const credId = typeof cred.id === 'string' ? cred.id.replace(/=+$/, '') : ''
  if (!credId || credId.length > 1400) return fail(c, 400, 'passkey_invalid', 'Passkey 数据不完整')
  const pk = await c.env.DB.prepare(
    'SELECT id, user_id, user_handle, public_key, alg, sign_count FROM passkeys WHERE id = ?',
  )
    .bind(credId)
    .first<PasskeyRow>()
  if (!pk) {
    return fail(c, 404, 'passkey_unknown', '这个 Passkey 没有绑定本站账号（可能已被删除），请用 LINUX DO 登录后重新添加')
  }
  const handle = cred.response?.userHandle
  if (typeof handle === 'string' && handle && handle.replace(/=+$/, '') !== pk.user_handle) {
    return fail(c, 400, 'passkey_invalid', 'Passkey 和账号对不上')
  }
  const { rpId, origins } = passkeyRp(c)
  let r
  try {
    r = await verifyAuthentication({
      credential: cred,
      challenge: chal.challenge,
      origins,
      rpId,
      publicKey: JSON.parse(pk.public_key) as JsonWebKey,
      alg: pk.alg as Alg,
      storedSignCount: pk.sign_count,
      requireUV: true,
    })
  } catch (e) {
    return passkeyFail(c, e)
  }
  const t = now()
  // 计数器按旧值更新：同一个签名并发提交两次，只有一次能成功
  const upd = await c.env.DB.prepare(
    'UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ? AND sign_count = ?',
  )
    .bind(r.signCount, t, pk.id, pk.sign_count)
    .run()
  if (!upd.meta.changes) return fail(c, 409, 'passkey_retry', '登录冲突，请再试一次')
  await c.env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(t, pk.user_id).run()
  await createSession(c, pk.user_id)
  return c.json({ ok: true })
})

app.get('/my/passkeys', async (c) => {
  noStore(c)
  const u = requireUser(c)
  if (!u) return fail(c, 401, 'login_required', '请先登录')
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC`,
  )
    .bind(u.id)
    .all()
  return c.json({ passkeys: results, max: PASSKEY_MAX_PER_USER, can_add: u.linuxdo_id >= 0 })
})

app.patch('/my/passkeys/:id', async (c) => {
  noStore(c)
  const u = requireUser(c)
  if (!u) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req.json<{ name?: unknown }>().catch(() => null)
  const name = cleanPasskeyName(body?.name)
  if (!name) return fail(c, 400, 'bad_name', '名字不能为空')
  const r = await c.env.DB.prepare('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?')
    .bind(name, c.req.param('id'), u.id)
    .run()
  if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这个 Passkey')
  return c.json({ ok: true, name })
})

app.delete('/my/passkeys/:id', async (c) => {
  noStore(c)
  const u = requireUser(c)
  if (!u) return fail(c, 401, 'login_required', '请先登录')
  const r = await c.env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), u.id)
    .run()
  if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这个 Passkey')
  return c.json({ ok: true })
})

app.get('/me', async (c) => {
  const u = c.get('user')
  // 信用「观察」的用户每日上限按比例缩小，这里给前端的也是缩小后的
  const xt = u ? await trustEffects(c.env.DB, u.id) : null
  const scale = (n: number) => (xt ? scaledLimit(n, xt) : n)
  return c.json({
    user: u,
    test_login: Boolean(c.env.TEST_LOGIN_SECRET),
    limits: {
      minTrustLevel: num(c.env.MIN_TRUST_LEVEL, 1),
      maxClaimsPerDay: scale(num(c.env.MAX_CLAIMS_PER_DAY, 5)),
      maxSharesPerDay: scale(num(c.env.MAX_SHARES_PER_DAY, 30)),
    },
  })
})

// ---------- 产品 ----------

type Mode = 'single' | 'multi'

type ExpiryMode = 'none' | 'optional' | 'required'

type ProductRow = {
  key: string
  name: string
  mode: Mode
  max_uses: number
  max_codes_per_user: number | null
  code_pattern: string | null
  description: string | null
  active: number
  share_reward_cents: number | null
  claim_reward_cents: number | null
  relay_required: number
  /** 这个产品自己的押金（分）；null = 用全站押金 */
  deposit_cents: number | null
  /** 这个产品的最低领取信任等级；null = 用全站的 MIN_TRUST_LEVEL */
  min_trust_level: number | null
  /** 分档押金 JSON：[{"level":3,"cents":0}]，信任等级达到 level 时押金改成 cents */
  deposit_tiers: string | null
  /** 领到后提醒多少分钟内兑换；null = 跟随全站，0 = 不提醒 */
  redeem_window_minutes: number | null
  /** 提交格式选项 JSON（见 code-format.ts）；null = 没设，看旧的 code_pattern */
  code_format: string | null
  /** 邀请码有效期模式：none 不设，optional 可提供，required 强制提供（过期自动销毁） */
  expiry_mode: ExpiryMode
  /** 产品固定有效时长（小时）；非空时用户可填启动时间自动计算到期时间 */
  expiry_duration_hours: number | null
  /** 付费邀请码基准价格（分）；0 = 免费交换 */
  paid_price_cents: number
  /** 是否允许分享者在此价格基础上微调（0/1） */
  price_adjust_allowed: number
  /** 允许微调的最低价（分） */
  price_adjust_min_cents: number
  /** 允许微调的最高价（分） */
  price_adjust_max_cents: number
}

type DepositTier = { level: number; cents: number }

// 分档押金：每档是「信任等级达到 level，押金改成 cents（0 = 免押金）」。返回 undefined 表示格式不对。
function parseTiers(v: unknown): DepositTier[] | undefined {
  if (v === null || v === undefined || v === '') return []
  let arr = v
  if (typeof v === 'string') {
    try {
      arr = JSON.parse(v)
    } catch {
      return undefined
    }
  }
  if (!Array.isArray(arr) || arr.length > 5) return undefined
  const out: DepositTier[] = []
  for (const t of arr) {
    const level = intIn((t as DepositTier)?.level, 0, 4)
    const cents = intIn((t as DepositTier)?.cents, 0, LIMITS.rewardCents)
    if (level === null || cents === null || out.some((x) => x.level === level)) return undefined
    out.push({ level, cents })
  }
  return out.sort((a, b) => a.level - b.level)
}

type ProductRules = Pick<ProductRow, 'relay_required' | 'deposit_cents' | 'min_trust_level' | 'deposit_tiers'>

// 一个产品对某个信任等级的人的规则：最低等级、押金（null = 不用押金）
function rulesFor(p: ProductRules, s: Settings, env: Env, trustLevel: number | null) {
  const minTrust = p.min_trust_level ?? num(env.MIN_TRUST_LEVEL, 1)
  const tiers = parseTiers(p.deposit_tiers) ?? []
  if (!s.relay_enabled || !p.relay_required) return { minTrust, base: null, tiers, deposit: null }
  const base = p.deposit_cents ?? s.relay_deposit_cents
  let deposit = base
  if (trustLevel !== null) {
    for (const t of tiers) if (trustLevel >= t.level) deposit = t.cents
  }
  return { minTrust, base, tiers, deposit: deposit > 0 ? deposit : null }
}

async function productRules(env: Env, key: string, trustLevel: number) {
  const p = await env.DB.prepare(
    'SELECT relay_required, deposit_cents, min_trust_level, deposit_tiers FROM products WHERE key = ?',
  )
    .bind(key)
    .first<ProductRules>()
  const s = await getSettings(env.DB)
  if (!p) return { minTrust: num(env.MIN_TRUST_LEVEL, 1), base: null, tiers: [], deposit: null }
  return rulesFor(p, s, env, trustLevel)
}

function intIn(v: unknown, min: number, max: number) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null
}

function compilePattern(p: string | null) {
  if (!p) return null
  try {
    return new RegExp(`^(?:${p})$`)
  } catch {
    return undefined
  }
}

type ProductInput = {
  name?: unknown
  mode?: unknown
  max_uses?: unknown
  max_codes_per_user?: unknown
  code_pattern?: unknown
  description?: unknown
  active?: unknown
  share_reward_cents?: unknown
  claim_reward_cents?: unknown
  relay_required?: unknown
  deposit_cents?: unknown
  min_trust_level?: unknown
  deposit_tiers?: unknown
  redeem_window_minutes?: unknown
  code_format?: unknown
  expiry_mode?: unknown
  expiry_duration_hours?: unknown
  paid_price_cents?: unknown
  price_adjust_allowed?: unknown
  price_adjust_min_cents?: unknown
  price_adjust_max_cents?: unknown
  /** 「未登录不可查看」开关：true / 1 = 没登录的人只看到名称和说明，服务器不为他们查数据 */
  login_required?: unknown
  /** 只在通过产品申请时用：给申请人的备注 */
  admin_note?: unknown
}

// 校验管理员填的产品设置。返回错误信息，或者规范化后的值。
function checkProduct(b: ProductInput):
  | { error: string; message: string }
  | { value: Omit<ProductRow, 'key' | 'active'> } {
  const name = typeof b.name === 'string' ? b.name.normalize('NFKC').trim().replace(/\s+/g, ' ') : ''
  if (!name || name.length > LIMITS.productName) {
    return { error: 'bad_name', message: `产品名需要 1 到 ${LIMITS.productName} 个字` }
  }
  const empty = (v: unknown) => v === null || v === undefined || v === ''
  const mode = b.mode === 'multi' ? 'multi' : b.mode === 'single' || b.mode === undefined ? 'single' : null
  if (!mode) return { error: 'bad_mode', message: '模式只能是一次性码或多人可用码' }

  let maxUses = 1
  let perUser: number | null = 1
  if (mode === 'single') {
    // 一次性码：固定每个码只用 1 次，支持一次提交多个码
    maxUses = 1
  }
  if (mode === 'multi') {
    const n = intIn(b.max_uses, 1, LIMITS.maxUses)
    if (n === null) return { error: 'bad_max_uses', message: `每个码可用次数需要 1 到 ${LIMITS.maxUses}` }
    maxUses = n
  } else if (b.max_codes_per_user === null || b.max_codes_per_user === undefined || b.max_codes_per_user === '') {
    perUser = null
  } else {
    const n = intIn(b.max_codes_per_user, 1, LIMITS.maxUses)
    if (n === null) return { error: 'bad_per_user', message: `每人最多几个码需要 1 到 ${LIMITS.maxUses}，或者留空表示不限` }
    perUser = n
  }

  const fmt = parseFormat(b.code_format)
  if ('error' in fmt) return { error: 'bad_format_options', message: fmt.error }
  // 设了格式选项就不再用旧正则
  let pattern = typeof b.code_pattern === 'string' && b.code_pattern.trim() ? b.code_pattern.trim() : null
  if (fmt.value) pattern = null
  if (pattern && (pattern.length > LIMITS.pattern || compilePattern(pattern) === undefined)) {
    return { error: 'bad_pattern', message: '邀请码格式不是有效的正则表达式' }
  }
  const windowMin = empty(b.redeem_window_minutes) ? null : intIn(b.redeem_window_minutes, 0, LIMITS.redeemWindow)
  if (windowMin === null && !empty(b.redeem_window_minutes)) {
    return { error: 'bad_redeem_window', message: '兑换时限需要 0 到 10080 分钟（0 = 不提醒），或者留空跟随全站设置' }
  }
  const description =
    typeof b.description === 'string' && b.description.trim() ? b.description.trim().slice(0, LIMITS.description) : null

  // 奖励金额（分）：留空 = 跟随全站设置
  const reward = (v: unknown) =>
    v === null || v === undefined || v === '' ? null : intIn(v, 0, LIMITS.rewardCents) ?? undefined
  const share = reward(b.share_reward_cents)
  const claim = reward(b.claim_reward_cents)
  if (share === undefined || claim === undefined) {
    return { error: 'bad_reward', message: '奖励金额需要 0 到 10000 LDC，最多两位小数，或者留空跟随全站设置' }
  }
  const deposit = empty(b.deposit_cents) ? null : intIn(b.deposit_cents, 1, LIMITS.rewardCents)
  if (deposit === null && !empty(b.deposit_cents)) {
    return { error: 'bad_deposit', message: '押金需要大于 0、最多两位小数，或者留空跟随全站押金' }
  }
  const minTrust = empty(b.min_trust_level) ? null : intIn(b.min_trust_level, 0, 4)
  if (minTrust === null && !empty(b.min_trust_level)) {
    return { error: 'bad_trust_level', message: '最低等级需要是 0 到 4，或者留空跟随全站设置' }
  }
  const tiers = parseTiers(b.deposit_tiers)
  if (!tiers) return { error: 'bad_tiers', message: '分档押金最多 5 档，每档等级 0 到 4 不能重复，押金不小于 0' }

  const expiryMode: ExpiryMode | null =
    empty(b.expiry_mode) || b.expiry_mode === 'none'
      ? 'none'
      : b.expiry_mode === 'optional' || b.expiry_mode === 'required'
        ? b.expiry_mode
        : null
  if (!expiryMode) return { error: 'bad_expiry_mode', message: '有效期模式只能是不设、可提供或强制提供' }
  const expiryDurationHours =
    expiryMode === 'none' || empty(b.expiry_duration_hours)
      ? null
      : intIn(b.expiry_duration_hours, 1, 24 * 365 * 5)
  if (expiryMode !== 'none' && !empty(b.expiry_duration_hours) && expiryDurationHours === null) {
    return { error: 'bad_expiry_duration', message: '固定有效时长需要是 1 到 43800 小时的整数，或留空表示不固定' }
  }

  const paidPrice = empty(b.paid_price_cents) ? 0 : intIn(b.paid_price_cents, 0, LIMITS.rewardCents)
  if (paidPrice === null) {
    return { error: 'bad_paid_price', message: '付费注册价格需要是 0 到 10000 LDC，最多两位小数' }
  }
  const adjustAllowed =
    paidPrice > 0 && (b.price_adjust_allowed === true || b.price_adjust_allowed === 1 || b.price_adjust_allowed === '1')
      ? 1
      : 0
  let adjustMin = paidPrice
  let adjustMax = paidPrice
  if (adjustAllowed) {
    const mn = empty(b.price_adjust_min_cents) ? paidPrice : intIn(b.price_adjust_min_cents, 1, LIMITS.rewardCents)
    const mx = empty(b.price_adjust_max_cents) ? paidPrice : intIn(b.price_adjust_max_cents, 1, LIMITS.rewardCents)
    if (mn === null || mx === null) {
      return { error: 'bad_price_range', message: '微调范围需要大于 0 且不超过 10000 LDC' }
    }
    if (mn > paidPrice || mx < paidPrice || mn > mx) {
      return { error: 'bad_price_range', message: '价格微调范围必须满足：最低价 ≤ 基准价 ≤ 最高价' }
    }
    adjustMin = mn
    adjustMax = mx
  }

  return {
    value: {
      name,
      mode,
      max_uses: maxUses,
      max_codes_per_user: perUser,
      code_pattern: pattern,
      description,
      share_reward_cents: share,
      claim_reward_cents: claim,
      relay_required: b.relay_required === true || b.relay_required === 1 || b.relay_required === '1' ? 1 : 0,
      deposit_cents: deposit,
      min_trust_level: minTrust,
      deposit_tiers: tiers.length ? JSON.stringify(tiers) : null,
      redeem_window_minutes: windowMin,
      code_format: fmt.value ? JSON.stringify(fmt.value) : null,
      expiry_mode: expiryMode,
      expiry_duration_hours: expiryDurationHours,
      paid_price_cents: paidPrice,
      price_adjust_allowed: adjustAllowed,
      price_adjust_min_cents: adjustMin,
      price_adjust_max_cents: adjustMax,
    },
  }
}

// 每个码还剩几次：只算还在池子里的码
const REMAINING = `(c.max_uses - (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id))`
// 给排队的人留着（还没过期）的次数
const RESERVED = `((SELECT COUNT(*) FROM relay_queue_offers o
                     WHERE o.code_id = c.id AND o.status = 'offered' AND o.expires_at > strftime('%s', 'now') * 1000)
                   + (SELECT COUNT(*) FROM paid_orders po
                     WHERE po.code_id = c.id AND (po.status = 'buyer_paid' OR (po.status = 'pending_payment' AND po.expires_at > strftime('%s', 'now') * 1000))))`
// 还能给别人现领的次数 = 剩余次数 − 留给排队的人的
const FREE_USES = `(${REMAINING} - ${RESERVED})`

// ---------- 广场 ----------

// 广场列表分两部分：
//   公共部分（产品、库存、排队人数、总数）所有人一样，放边缘缓存 30 秒，期间的访问共用一次查询；
//   个人部分（我分享的、我领过的、我的押金和排队）只按自己的 user_id 走索引查，很便宜。
// 任何写操作成功后都会清掉缓存（见下面的中间件），所以自己操作完马上能看到变化。
const PRODUCTS_TTL_SECONDS = 30

type PublicProductRow = {
  key: string
  name: string
  /** 产品开关「未登录不可查看」：1 = 没登录的人只看到名称和说明，不查数据 */
  login_required: number
  mode: Mode
  max_uses: number
  max_codes_per_user: number | null
  description: string | null
  share_reward_cents: number | null
  claim_reward_cents: number | null
  relay_required: number
  own_deposit_cents: number | null
  own_min_trust: number | null
  deposit_tiers: string | null
  has_pattern: number
  code_format: string | null
  expiry_mode: ExpiryMode
  expiry_duration_hours: number | null
  paid_price_cents: number
  price_adjust_allowed: number
  price_adjust_min_cents: number
  price_adjust_max_cents: number
  own_redeem_window: number | null
  waiting_relays: number
  queue_reserved: number
  queue_count: number
  available_codes: number
  available: number
  claimed: number
  last_shared_at: number | null
}
type PublicProducts = { rows: PublicProductRow[]; totals: unknown; settings: Settings }

// 没登录的人和登录的人分开缓存：没登录时「未登录不可查看」的产品不查数据
function productsCacheKey(url: string, anon = false) {
  return new Request(new URL(anon ? '/__cache/products-v1-anon' : '/__cache/products-v1', url).toString())
}

async function loadPublicProducts(db: D1Database, anon = false): Promise<PublicProducts> {
  // 没登录时，「未登录不可查看」的产品的统计子查询整个跳过（CASE 不成立的分支 SQLite 不会执行）
  const stat = (sql: string, empty = '0') =>
    anon ? `CASE WHEN p.login_required = 1 THEN ${empty} ELSE ${sql} END` : sql
  const onlyOpen = anon ? ' AND p.login_required = 0' : ''
  const [{ results: rows }, totals, settings] = await Promise.all([
    db
      .prepare(
        `SELECT p.key, p.name, p.login_required, p.mode, p.max_uses, p.max_codes_per_user, p.description,
                p.share_reward_cents, p.claim_reward_cents, p.relay_required,
                p.deposit_cents AS own_deposit_cents, p.min_trust_level AS own_min_trust, p.deposit_tiers,
                p.code_pattern IS NOT NULL AS has_pattern, p.code_format, p.expiry_mode, p.expiry_duration_hours, p.paid_price_cents, p.price_adjust_allowed, p.price_adjust_min_cents, p.price_adjust_max_cents,
                p.redeem_window_minutes AS own_redeem_window,
                ${stat(`(SELECT COUNT(*) FROM relay_deposits d
                  WHERE d.product_key = p.key AND d.status = 'used' AND d.relay_code_id IS NULL
                    AND d.chain_broken_at IS NULL)`)} AS waiting_relays,
                ${stat(`(SELECT COUNT(*) FROM relay_queue_offers o
                  WHERE o.product_key = p.key AND o.status = 'offered'
                    AND o.expires_at > strftime('%s', 'now') * 1000)`)} AS queue_reserved,
                ${stat(`(SELECT COUNT(*) FROM relay_deposits q
                  WHERE q.product_key = p.key AND q.queued = 1 AND q.status = 'paid')`)} AS queue_count,
                ${stat(`(SELECT COUNT(*) FROM codes c WHERE c.product_key = p.key AND c.status = 'available' AND (c.expires_at IS NULL OR c.expires_at > strftime('%s', 'now') * 1000))`)} AS available_codes,
                ${stat(`(SELECT COALESCE(SUM(${REMAINING}), 0) FROM codes c
                  WHERE c.product_key = p.key AND c.status = 'available' AND (c.expires_at IS NULL OR c.expires_at > strftime('%s', 'now') * 1000))`)} AS available,
                ${stat(`(SELECT COUNT(*) FROM claims x WHERE x.product_key = p.key)`)} AS claimed,
                ${stat(`(SELECT MAX(c.created_at) FROM codes c
                  WHERE c.product_key = p.key AND c.status <> 'withdrawn')`, 'NULL')} AS last_shared_at
           FROM products p
          WHERE p.active = 1
          ORDER BY available > 0 DESC, last_shared_at DESC NULLS LAST, p.name
          LIMIT 200`,
      )
      .all<PublicProductRow>(),
    db
      .prepare(
        // 没登录时全站总数也不算「未登录不可查看」的产品
        `SELECT (SELECT COALESCE(SUM(${REMAINING}), 0) FROM codes c JOIN products p ON p.key = c.product_key
                  WHERE c.status = 'available' AND (c.expires_at IS NULL OR c.expires_at > strftime('%s', 'now') * 1000) AND p.active = 1${onlyOpen}) AS available,
                ${
                  anon
                    ? `(SELECT COUNT(*) FROM claims x JOIN products p ON p.key = x.product_key WHERE p.login_required = 0)`
                    : `(SELECT COUNT(*) FROM claims)`
                } AS claimed,
                ${
                  anon
                    ? `(SELECT COUNT(DISTINCT c.sharer_id) FROM codes c JOIN products p ON p.key = c.product_key
                         WHERE c.status <> 'withdrawn' AND p.login_required = 0)`
                    : `(SELECT COUNT(DISTINCT sharer_id) FROM codes WHERE status <> 'withdrawn')`
                } AS sharers,
                (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts WHERE status = 'sent') AS rewarded_cents`,
      )
      .first(),
    getSettings(db),
  ])
  return { rows, totals, settings }
}

async function publicProducts(c: Context<AppEnv>, anon: boolean): Promise<PublicProducts> {
  const cache = typeof caches === 'undefined' ? null : caches.default
  const key = productsCacheKey(c.req.url, anon)
  if (cache) {
    const hit = await cache.match(key).catch(() => undefined)
    if (hit) return hit.json<PublicProducts>()
  }
  const data = await loadPublicProducts(c.env.DB, anon)
  if (cache) {
    const res = new Response(JSON.stringify(data), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${PRODUCTS_TTL_SECONDS}` },
    })
    const put = cache.put(key, res).catch(() => {})
    const wait = waitUntilOf(c)
    if (wait) wait(put)
    else await put
  }
  return data
}

function dropProductsCache(c: Context<AppEnv>) {
  if (typeof caches === 'undefined') return
  const p = Promise.all([
    caches.default.delete(productsCacheKey(c.req.url)).catch(() => false),
    caches.default.delete(productsCacheKey(c.req.url, true)).catch(() => false),
  ])
  const wait = waitUntilOf(c)
  if (wait) wait(p)
}

/** 过了有效期的可用码自动下架销毁（清空码内容、取消排队留码、解绑未退接力记录，适用于所有填了有效期的码） */
async function destroyExpiredCodes(env: Env, at = now(), waitUntil?: WaitUntil): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT c.id
       FROM codes c
      WHERE c.status = 'available' AND c.expires_at IS NOT NULL AND c.expires_at <= ?
      LIMIT 200`,
  )
    .bind(at)
    .all<{ id: string }>()
  if (!results.length) return 0
  for (const r of results) {
    await cancelOffers(env, 'code', r.id, waitUntil)
  }
  await env.DB.batch(
    results.flatMap((r) => [
      env.DB.prepare(
        "UPDATE relay_deposits SET relay_code_id = NULL, updated_at = ? WHERE relay_code_id = ? AND status = 'used'",
      ).bind(at, r.id),
      env.DB.prepare("UPDATE codes SET status = 'withdrawn', code = NULL WHERE id = ? AND status = 'available'").bind(
        r.id,
      ),
    ]),
  )
  return results.length
}

app.get('/products', async (c) => {
  const user = c.get('user')
  const { rows, totals, settings } = await publicProducts(c, !user)
  const db = c.env.DB

  // 个人部分：都按 user_id 走索引
  const mine = new Map<string, { mine_available: number; mine_codes: number }>()
  const claimed = new Set<string>()
  const deposits = new Map<string, { has: boolean; queuePos: number | null }>()
  const cooldowns = new Map<string, number>()
  if (user) {
    const [shared, claims, deps, cds] = await Promise.all([
      db
        .prepare(
          `SELECT c.product_key,
                  COALESCE(SUM(CASE WHEN c.status = 'available' THEN ${REMAINING} END), 0) AS mine_available,
                  SUM(c.status <> 'withdrawn') AS mine_codes
             FROM codes c WHERE c.sharer_id = ? GROUP BY c.product_key`,
        )
        .bind(user.id)
        .all<{ product_key: string; mine_available: number; mine_codes: number }>(),
      db
        .prepare('SELECT product_key FROM claims WHERE user_id = ? AND void_at IS NULL')
        .bind(user.id)
        .all<{ product_key: string }>(),
      db
        .prepare(
          `SELECT id, product_key, queued, ${QUEUE_ORDER} AS order_at FROM relay_deposits WHERE user_id = ? AND status = 'paid'`,
        )
        .bind(user.id)
        .all<{ id: string; product_key: string; queued: number; order_at: number }>(),
      db
        .prepare(
          `SELECT product_key, MAX(created_at) AS last_at
             FROM reports
            WHERE reporter_id = ? AND category = 'unwanted' AND created_at > ?
            GROUP BY product_key`,
        )
        .bind(user.id, now() - UNWANTED_COOLDOWN_MS)
        .all<{ product_key: string; last_at: number }>(),
    ])
    for (const r of shared.results) mine.set(r.product_key, r)
    for (const cd of cds.results) cooldowns.set(cd.product_key, cd.last_at + UNWANTED_COOLDOWN_MS)
    for (const r of claims.results) claimed.add(r.product_key)
    for (const d of deps.results) {
      const cur = deposits.get(d.product_key) ?? { has: true, queuePos: null }
      if (d.queued && cur.queuePos === null) {
        const ahead = await db
          .prepare(
            `SELECT COUNT(*) AS n FROM relay_deposits
              WHERE product_key = ?1 AND queued = 1 AND status = 'paid'
                AND (${QUEUE_ORDER} < ?2 OR (${QUEUE_ORDER} = ?2 AND id < ?3))`,
          )
          .bind(d.product_key, d.order_at, d.id)
          .first<{ n: number }>()
        cur.queuePos = 1 + (ahead?.n ?? 0)
      }
      deposits.set(d.product_key, cur)
    }
  }

  const on = settings.ldc_enabled && ldcConfigured(c.env)
  const xt = user ? await trustEffects(db, user.id) : null
  const weights = await queueWeights(db)
  const products = rows.map(({ relay_required, own_deposit_cents, own_min_trust, deposit_tiers, code_format, own_redeem_window, queue_reserved, ...p }) => {
    // 「未登录不可查看」的产品：没登录的人只拿到名称和说明（数据在上面的查询里已经跳过了）
    if (!user && p.login_required) {
      return { key: p.key, name: p.name, description: p.description, login_required: 1, locked: 1 }
    }
    const fmt = storedFormat(code_format)
    const r0 = rulesFor(
      { relay_required, deposit_cents: own_deposit_cents, min_trust_level: own_min_trust, deposit_tiers },
      settings,
      c.env,
      user?.trust_level ?? null,
    )
    const r = xt ? withTrustDeposit(r0, xt) : r0
    const relay = r.base !== null
    const m = mine.get(p.key)
    // 留给排队的人的码不算在「可领」里，免得现领的人看到有码却领不到
    const reserved = Number(queue_reserved) || 0
    p.available = Math.max(0, Number(p.available) - reserved)
    const chains = relay ? Number(p.available_codes) + Number(p.waiting_relays) : 0
    const w = weights.get(p.key) ?? DEFAULT_QUEUE_WEIGHTS
    const d = deposits.get(p.key)
    return {
      ...p,
      mine_available: m?.mine_available ?? 0,
      mine_codes: m?.mine_codes ?? 0,
      i_claimed: claimed.has(p.key) ? 1 : 0,
      has_deposit: d ? 1 : 0,
      my_queue_pos: d?.queuePos ?? null,
      cooldown_until: cooldowns.get(p.key) ?? null,
      // 接力链：池子里能领的码 + 已被领走、还没放回下一个码的。每条链同一时间只有一个码在流转。
      relay_chains: chains,
      // 即时链 / 排队链各几条（按管理员设的比例和当前链数自动算）；queue = 0 表示现在不开排队
      queue_lanes: relay ? relayLanes(chains, w.instant, w.queue) : null,
      queue_ratio: relay ? { instant: w.instant, queue: w.queue } : null,
      queue_reserved: reserved,
      // 排队押金 = 正常押金 + 排队加价
      queue_deposit_cents: relay ? (user ? (r.deposit ?? 0) : r.base!) + settings.queue_premium_cents : null,
      share_reward_cents: on ? (p.share_reward_cents ?? settings.share_reward_cents) : 0,
      claim_reward_cents: on ? (p.claim_reward_cents ?? settings.claim_reward_cents) : 0,
      min_trust_level: r.minTrust,
      // 接力产品：标准押金（分）和分档；不需要接力是 null / []
      deposit_base_cents: r.base,
      deposit_tiers: r.base === null ? [] : r.tiers,
      // 这个人领要付的押金：null = 不用付（不是接力产品，或等级够了免押金）
      deposit_cents: user ? r.deposit : r.base,
      // 提交格式：选项（前端提交前先查一遍）和一句话说明；没设选项时 has_pattern 表示还有旧正则
      code_format: fmt,
      format_hint: formatHint(fmt),
      // 领到后提醒多少分钟内兑换；0 = 不提醒
      redeem_window_minutes: own_redeem_window ?? settings.redeem_window_minutes,
    }
  })
  return c.json({ products, totals })
})

// ---------- 接力链图 ----------

type ChainNode = { avatar: string | null; me: boolean }

// 接力产品正在运作的链：从最早分享的人开始，经过每个「领了码 → 放回自己的码」的人，
// 一直到现在：码在池子里等人领（pool），或在某人手里、TA 还没放回自己的码（waiting）。
// 只给头像（走本站匿名地址），不给名字。
app.get('/products/:key/chains', async (c) => {
  const user = c.get('user')
  const key = c.req.param('key')
  const db = c.env.DB
  const product = await db
    .prepare('SELECT name, login_required FROM products WHERE key = ? AND active = 1')
    .bind(key)
    .first<{ name: string; login_required: number }>()
  if (!product) return fail(c, 404, 'no_product', '这个产品不存在或已下架')
  // 「未登录不可查看」：没登录就不查链。回的 401 带标记，边缘可以把它缓存一会儿，挡掉重复请求
  if (product.login_required && !user) {
    c.header('x-login-required', '1')
    return fail(c, 401, 'login_required', '登录后才能查看这个产品')
  }
  const [{ results: codes }, { results: claims }, { results: deps }] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.sharer_id, c.status, ${REMAINING} AS remaining, c.created_at
           FROM codes c WHERE c.product_key = ? ORDER BY c.created_at`,
      )
      .bind(key)
      .all<{ id: string; sharer_id: number; status: string; remaining: number; created_at: number }>(),
    db
      .prepare('SELECT id, code_id, user_id FROM claims WHERE product_key = ? AND void_at IS NULL ORDER BY claimed_at')
      .bind(key)
      .all<{ id: string; code_id: string; user_id: number }>(),
    db
      .prepare(
        "SELECT claim_id, relay_code_id, status FROM relay_deposits WHERE product_key = ? AND claim_id IS NOT NULL",
      )
      .bind(key)
      .all<{ claim_id: string; relay_code_id: string | null; status: string }>(),
  ])
  const codeById = new Map(codes.map((x) => [x.id, x]))
  const claimsByCode = new Map<string, typeof claims>()
  for (const x of claims) claimsByCode.set(x.code_id, [...(claimsByCode.get(x.code_id) ?? []), x])
  const depByClaim = new Map(deps.map((d) => [d.claim_id, d]))
  const relayed = new Set(deps.map((d) => d.relay_code_id).filter(Boolean))

  const paths: { users: number[]; state: 'pool' | 'waiting'; since: number }[] = []
  const seen = new Set<string>()
  const walk = (codeId: string, users: number[], since: number) => {
    const code = codeById.get(codeId)
    if (!code || seen.has(codeId) || paths.length >= 200) return
    seen.add(codeId)
    if (code.status === 'available' && code.remaining > 0) paths.push({ users, state: 'pool', since: code.created_at })
    for (const x of claimsByCode.get(codeId) ?? []) {
      const d = depByClaim.get(x.id)
      const next = [...users, x.user_id]
      if (d?.relay_code_id) walk(d.relay_code_id, next, since)
      else if (d?.status === 'used') paths.push({ users: next, state: 'waiting', since })
    }
  }
  for (const code of codes) {
    if (!relayed.has(code.id)) walk(code.id, [code.sharer_id], code.created_at)
  }

  // 头像只走本站匿名地址：第一次用到时给用户生成一个随机编号
  const ids = [...new Set(paths.flatMap((p) => p.users))]
  const avatars = new Map<number, string | null>()
  if (ids.length) {
    await db
      .prepare(
        "UPDATE users SET avatar_key = lower(hex(randomblob(12))) WHERE avatar_key IS NULL AND id IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify(ids))
      .run()
    const { results } = await db
      .prepare('SELECT id, avatar_key, avatar_url IS NOT NULL AS has FROM users WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids))
      .all<{ id: number; avatar_key: string; has: number }>()
    for (const r of results) avatars.set(r.id, r.has ? `/api/avatars/${r.avatar_key}` : null)
  }
  const MAX_NODES = 12
  const chains = paths.map((p) => {
    const shown = p.users.slice(-MAX_NODES)
    return {
      state: p.state,
      length: p.users.length,
      earlier: p.users.length - shown.length,
      nodes: shown.map((id): ChainNode => ({ avatar: avatars.get(id) ?? null, me: id === user?.id })),
    }
  })
  chains.sort((a, b) => b.length - a.length)
  return c.json({ chains, relays: deps.filter((d) => d.relay_code_id).length })
})

// 匿名头像：/api/avatars/{随机编号}，地址里不带 LinuxDO 用户名
app.get('/avatars/:key', async (c) => {
  const row = await c.env.DB.prepare('SELECT avatar_url FROM users WHERE avatar_key = ?')
    .bind(c.req.param('key'))
    .first<{ avatar_url: string | null }>()
  if (!row?.avatar_url || !/^https:\/\//.test(row.avatar_url)) return c.body(null, 404)
  try {
    const r = await fetch(row.avatar_url, { cf: { cacheEverything: true, cacheTtl: 86400 } })
    const type = r.headers.get('content-type') ?? ''
    if (!r.ok || !type.startsWith('image/')) return c.body(null, 404)
    return new Response(r.body, {
      headers: { 'content-type': type, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' },
    })
  } catch {
    return c.body(null, 404)
  }
})

// ---------- 分享 ----------

// ---------- 重复码校验 ----------

// 规范化后再比：去掉所有空白、全角转半角、转小写，「AB C1」和「abc1」算同一个码
function normalizeCode(code: string) {
  return code.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

async function codeHash(code: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeCode(code)))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 旧数据还没有指纹：补上（码已被撤回或作废的旧记录，原文已经清掉了，靠领取记录里的码来比）
async function backfillCodeHashes(env: Env, limit = 200) {
  // 补完一次就记下来，以后不用再扫整张表
  const done = await env.DB.prepare("SELECT 1 FROM settings WHERE key = 'code_hashes_done' AND value = '1'").first()
  if (done) return 0
  const { results } = await env.DB.prepare(
    'SELECT id, code FROM codes WHERE code_hash IS NULL AND code IS NOT NULL LIMIT ?',
  )
    .bind(limit)
    .all<{ id: string; code: string }>()
  if (!results.length) {
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('code_hashes_done', '1')").run()
    return 0
  }
  const stmts = []
  for (const r of results) {
    stmts.push(env.DB.prepare('UPDATE codes SET code_hash = ? WHERE id = ?').bind(await codeHash(r.code), r.id))
  }
  await env.DB.batch(stmts)
  return results.length
}

// 找出不能分享的码：
//   - 这个产品下被领过（包括领了又退还的）、或被确认无效的码
// 已经在池子里的同一个码（大小写、空格不同也算）算重复跳过。
// 分享过、没人领过、已撤回的码可以重新放回。
async function findBlockedCodes(db: D1Database, productKey: string, codes: string[], hashes: string[]) {
  const { results } = await db
    .prepare(
      `SELECT c.code_hash, c.sharer_id, c.status, c.invalid_at IS NOT NULL AS invalid,
              EXISTS (SELECT 1 FROM claims x WHERE x.code_id = c.id) AS claimed
         FROM codes c
        WHERE c.product_key = ?1 AND c.code_hash IN (SELECT value FROM json_each(?2))`,
    )
    .bind(productKey, JSON.stringify(hashes))
    .all<{ code_hash: string; sharer_id: number; status: string; invalid: number; claimed: number }>()
  const skip = new Set<string>()
  for (const r of results) {
    const code = codes[hashes.indexOf(r.code_hash)]
    if (r.claimed || r.invalid) {
      return { block: { reason: 'used_code', message: `「${code}」已经被领过或被确认用不了，不能再分享` }, skip }
    }
    if (r.status !== 'withdrawn') skip.add(r.code_hash) // 已经在池子里了（自己或别人放的），算重复跳过
  }
  // 旧记录：码原文清掉了但领取记录里还留着，也要比
  const norms = codes.map(normalizeCode)
  const { results: old } = await db
    .prepare(
      `SELECT x.code FROM claims x
        WHERE x.product_key = ?1 AND x.code IS NOT NULL
          AND lower(replace(replace(replace(replace(x.code, ' ', ''), char(9), ''), char(10), ''), char(13), ''))
              IN (SELECT value FROM json_each(?2))`,
    )
    .bind(productKey, JSON.stringify(norms))
    .all<{ code: string }>()
  if (old.length) {
    const i = norms.indexOf(normalizeCode(old[0].code))
    return { block: { reason: 'used_code', message: `「${codes[i >= 0 ? i : 0]}」已经被领过，不能再分享` }, skip }
  }
  return { block: null, skip }
}

app.post('/codes', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req
    .json<{ product_key?: string; codes?: string; note?: string; uses?: unknown; expires_at?: unknown; activated_at?: unknown; price_cents?: unknown; payment_info?: unknown; ldc_client_id?: unknown; ldc_client_secret?: unknown }>()
    .catch(() => null)
  const product = await c.env.DB.prepare('SELECT * FROM products WHERE key = ? AND active = 1')
    .bind(body?.product_key ?? '')
    .first<ProductRow>()
  if (!product) return fail(c, 404, 'no_product', '请选择一个广场上已有的产品')

  const note = (body?.note ?? '').trim().slice(0, LIMITS.note) || null
  const fmt = storedFormat(product.code_format)
  const rawCodes = (body?.codes ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (rawCodes.length === 0) return fail(c, 400, 'no_codes', '至少填一个邀请码')
  if (rawCodes.length > LIMITS.codesPerPost) {
    return fail(c, 400, 'too_many', `一次最多 ${LIMITS.codesPerPost} 个`)
  }
  if (fmt) {
    for (const x of rawCodes) {
      const why = checkAgainstFormat(fmt, x)
      if (why) {
        const show = x.length > 40 ? `${x.slice(0, 40)}…` : x
        return fail(c, 400, 'bad_format', `「${show}」不符合 ${product.name} 的格式：${why}`)
      }
    }
  }
  const codes = [...new Set(rawCodes.map((x) => applyFormatPrefix(fmt, x)))]
  if (codes.some((x) => x.length > (looksLikeUrl(x) ? LIMITS.url : LIMITS.code))) {
    return fail(c, 400, 'code_too_long', `单个邀请码不超过 ${LIMITS.code} 个字符，链接不超过 ${LIMITS.url} 个字符`)
  }
  const re = fmt ? null : compilePattern(product.code_pattern)
  if (re) {
    const bad = codes.filter((x) => !re.test(x))
    if (bad.length) {
      return fail(c, 400, 'bad_format', `有 ${bad.length} 个码不像 ${product.name} 的邀请码，比如「${bad[0]}」`)
    }
  }

  const t = now()
  let expiresAt: number | null = null
  const expiryMode: ExpiryMode = product.expiry_mode ?? 'none'
  if (expiryMode !== 'none') {
    const rawAct = body?.activated_at
    const rawExp = body?.expires_at
    if (rawAct !== undefined && rawAct !== null && rawAct !== '' && product.expiry_duration_hours && product.expiry_duration_hours > 0) {
      const act = typeof rawAct === 'string' ? Number(rawAct) : rawAct
      if (typeof act !== 'number' || !Number.isFinite(act) || !Number.isInteger(act) || act < t - 365 * DAY || act > t + 365 * DAY) {
        return fail(c, 400, 'bad_activated_at', '邀请码启动时间无效')
      }
      const calc = act + product.expiry_duration_hours * 3_600_000
      if (calc <= t || calc > t + 365 * 5 * DAY) {
        return fail(c, 400, 'bad_expires_at', `按该产品 ${product.expiry_duration_hours} 小时有效期推算，该邀请码已过期或超出允许范围`)
      }
      expiresAt = calc
    } else if (rawExp !== undefined && rawExp !== null && rawExp !== '') {
      const n = typeof rawExp === 'string' ? Number(rawExp) : rawExp
      if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n) || n <= t || n > t + 365 * 5 * DAY) {
        return fail(c, 400, 'bad_expires_at', '有效期必须是未来的有效时间（最多 5 年内）')
      }
      expiresAt = n
    } else if (expiryMode === 'required') {
      return fail(c, 400, 'expires_at_required', `${product.name} 要求填写邀请码有效期`)
    }
  }

  const mine = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM codes WHERE sharer_id = ? AND product_key = ? AND status <> 'withdrawn'",
  )
    .bind(user.id, product.key)
    .first<{ n: number }>()
  const have = mine?.n ?? 0

  let uses = 1
  if (product.mode === 'multi') {
    if (codes.length > 1) return fail(c, 400, 'one_code', `${product.name} 每人只有一个邀请码，一次只能放一个`)
    if (have > 0) {
      return fail(c, 409, 'has_code', `你已经分享过 ${product.name} 的码了，可以在「我的」里改剩余次数`)
    }
    const n = body?.uses === undefined || body?.uses === '' || body?.uses === null ? product.max_uses : intIn(body.uses, 1, product.max_uses)
    if (n === null) return fail(c, 400, 'bad_uses', `可用次数需要 1 到 ${product.max_uses}`)
    uses = n
  } else if (product.max_codes_per_user !== null && have + codes.length > product.max_codes_per_user) {
    const left = Math.max(0, product.max_codes_per_user - have)
    return fail(
      c,
      409,
      'code_limit',
      `${product.name} 每人最多分享 ${product.max_codes_per_user} 个码，你还能放 ${left} 个`,
    )
  }
  // Exchange Trust：受限不能分享，观察期每日上限减半
  const xt = await trustEffects(c.env.DB, user.id)
  if (!xt.can_share) return fail(c, 403, 'trust_restricted', restrictedMessage(xt, 'share'))
  const maxShares = scaledLimit(num(c.env.MAX_SHARES_PER_DAY, 30), xt)
  const recent = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM codes WHERE sharer_id = ? AND created_at > ?',
  )
    .bind(user.id, t - DAY)
    .first<{ n: number }>()
  if ((recent?.n ?? 0) + codes.length > maxShares) {
    return fail(c, 429, 'share_limit', `24 小时内最多分享 ${maxShares} 个码`)
  }

  // 重复码校验：领过的、被确认无效的、别人正在分享的码都不能再放进来（大小写、空格不同也算同一个）
  await backfillCodeHashes(c.env)
  const hashes = await Promise.all(codes.map((x) => codeHash(x)))
  for (let i = 0; i < codes.length; i++) {
    const j = hashes.indexOf(hashes[i])
    if (j !== i) return fail(c, 400, 'duplicate_in_batch', `「${codes[j]}」和「${codes[i]}」是同一个码`)
  }
  const check = await findBlockedCodes(c.env.DB, product.key, codes, hashes)
  if (check.block) return fail(c, 409, check.block.reason, check.block.message)

  let priceCents = 0
  let paymentInfo: string | null = null
  if ((product.paid_price_cents ?? 0) > 0) {
    const cid = typeof body?.ldc_client_id === 'string' ? body.ldc_client_id.trim() : ''
    const csec = typeof body?.ldc_client_secret === 'string' ? body.ldc_client_secret.trim() : ''
    if (!cid || !csec || cid.length < 4 || cid.length > 200 || csec.length < 4 || csec.length > 200 || /\s/.test(cid) || /\s/.test(csec)) {
      return fail(
        c,
        400,
        'ldc_merchant_required',
        `${product.name} 为付费直付产品，收款信息仅支持填写 LINUX DO Credit 商户的 Client ID 和 Client Secret（不可填写普通文本）`,
      )
    }
    paymentInfo = JSON.stringify({ type: 'ldc_merchant', client_id: cid, client_secret: csec })
    if (product.price_adjust_allowed) {
      const pMin = product.price_adjust_min_cents || product.paid_price_cents
      const pMax = product.price_adjust_max_cents || product.paid_price_cents
      const rawPrice = body?.price_cents === undefined || body?.price_cents === null || body?.price_cents === ''
        ? product.paid_price_cents
        : intIn(body.price_cents, 1, LIMITS.rewardCents)
      if (rawPrice === null || rawPrice < pMin || rawPrice > pMax) {
        return fail(
          c,
          400,
          'bad_price_cents',
          `价格需在允许微调范围 ${(pMin / 100).toFixed(2).replace(/\.?0+$/, '')} ~ ${(pMax / 100).toFixed(2).replace(/\.?0+$/, '')} LDC 之间`,
        )
      }
      priceCents = rawPrice
    } else {
      priceCents = product.paid_price_cents
    }
  }

  const ids = codes.map(() => crypto.randomUUID())
  const fresh = codes.map((_, i) => i).filter((i) => !check.skip.has(hashes[i]))
  const res = !fresh.length ? [] : await c.env.DB.batch(
    fresh.map((i) =>
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO codes (id, sharer_id, product_key, code, note, status, created_at, max_uses, code_hash, expires_at, price_cents, payment_info)
         VALUES (?, ?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?)`,
      ).bind(ids[i], user.id, product.key, codes[i], note, t, uses, hashes[i], expiresAt, priceCents, paymentInfo),
    ),
  )
  // 每条语句只插一行：按「插进去了没有」数（meta.changes 会把站内搜索索引触发器改的行也算进去）
  const added = res.filter((r) => r.meta.changes).length
  // 放回了自己的码：这个产品已用来领码的押金记下这个码，等它被别人领走后退押金
  const firstNew = fresh.map((i) => ids[i]).find((_, k) => res[k].meta.changes)
  let relayed = 0
  if (firstNew) {
    const r = await c.env.DB.prepare(
      `UPDATE relay_deposits SET relay_code_id = ?, chain_broken_at = NULL, updated_at = ?
        WHERE user_id = ? AND product_key = ? AND status = 'used' AND relay_code_id IS NULL`,
    )
      .bind(firstNew, t, user.id, product.key)
      .run()
    relayed = r.meta.changes ?? 0
  }
  if (added) await serveQueue(c.env, product.key, waitUntilOf(c))
  return c.json({ added, duplicates: codes.length - added, product_key: product.key, relayed })
})

app.delete('/codes/:id', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const r = await c.env.DB.prepare(
    `UPDATE codes SET status = 'withdrawn', code = NULL
      WHERE id = ? AND sharer_id = ? AND status = 'available'`,
  )
    .bind(c.req.param('id'), user.id)
    .run()
  if (!r.meta.changes) return fail(c, 409, 'not_withdrawable', '这个码已被用完或不存在')
  // 这个码正留给排队的人：留码取消，TA 还在队首，下一个码先给 TA（不算超时没领）
  await cancelOffers(c.env, 'code', c.req.param('id'), waitUntilOf(c))
  // 用来接力、还没人领的码撤回了：押金要等重新放回码
  await c.env.DB.prepare(
    "UPDATE relay_deposits SET relay_code_id = NULL, updated_at = ? WHERE relay_code_id = ? AND status = 'used'",
  )
    .bind(now(), c.req.param('id'))
    .run()
  return c.json({ ok: true })
})

// 多人可用码：分享者改剩余次数（比如在别处用掉了几次）
app.patch('/codes/:id', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req.json<{ remaining?: unknown }>().catch(() => null)
  const row = await c.env.DB.prepare(
    `SELECT c.id, p.mode, p.max_uses AS product_max,
            (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id) AS used
       FROM codes c JOIN products p ON p.key = c.product_key
      WHERE c.id = ? AND c.sharer_id = ? AND c.status <> 'withdrawn'`,
  )
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; mode: Mode; product_max: number; used: number }>()
  if (!row) return fail(c, 404, 'not_found', '没有这个码')
  if (row.mode !== 'multi') return fail(c, 400, 'not_multi', '一次性码没有剩余次数可改')
  const cap = Math.max(0, row.product_max - row.used)
  const remaining = intIn(body?.remaining, 0, cap)
  if (remaining === null) return fail(c, 400, 'bad_uses', `剩余次数需要 0 到 ${cap}`)

  const r = await c.env.DB.prepare(
    `UPDATE codes
        SET max_uses = ?1, status = CASE WHEN ?2 > 0 THEN 'available' ELSE 'claimed' END
      WHERE id = ?3 AND status <> 'withdrawn'
        AND (SELECT COUNT(*) FROM claims x WHERE x.code_id = codes.id) = ?4`,
  )
    .bind(row.used + remaining, remaining, row.id, row.used)
    .run()
  if (!r.meta.changes) return fail(c, 409, 'changed', '刚好有人领了这个码，请刷新后再改')
  if (remaining > 0) {
    const k = await c.env.DB.prepare('SELECT product_key FROM codes WHERE id = ?').bind(row.id).first<{ product_key: string }>()
    if (k) await serveQueue(c.env, k.product_key, waitUntilOf(c))
  }
  return c.json({ ok: true, remaining })
})

// ---------- LDC 奖励 ----------

// 领取成功后记下要发给分享者的奖励（还不发，等观察期过了由定时任务发）
async function recordRewards(db: D1Database, claimId: string, t: number) {
  const s = await getSettings(db)
  if (!s.ldc_enabled) return
  const due = t + s.hold_hours * 3600 * 1000
  // 贡献奖励每个码只记一次（id 相同时 INSERT OR IGNORE 跳过），领取奖励每次领取一笔
  const insert = (kind: 'share' | 'claim', id: string, amount: string) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO payouts
           (id, kind, code_id, claim_id, product_key, sharer_id, amount_cents, status, due_at, created_at, updated_at)
         SELECT ?1, ?2, x.code_id, x.id, x.product_key, x.sharer_id, ${amount},
                CASE WHEN EXISTS (SELECT 1 FROM reports r WHERE r.code_id = x.code_id AND r.status = 'open')
                     THEN 'held' ELSE 'pending' END,
                ?3, ?4, ?4
           FROM claims x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.sharer_id
          WHERE x.id = ?5 AND ${amount} > 0 AND u.linuxdo_id > 0`,
      )
      .bind(id, kind, due, t, claimId)
  const code = await db
    .prepare('SELECT code_id, sharer_id FROM claims WHERE id = ?')
    .bind(claimId)
    .first<{ code_id: string; sharer_id: number }>()
  if (!code) return
  // Exchange Trust：观察期奖励减半，受限全扣
  const pct = await rewardPctFor(db, code.sharer_id)
  const scaled = (expr: string) => (pct >= 100 ? expr : `CAST((${expr}) * ${pct} / 100 AS INTEGER)`)
  await db.batch([
    insert('share', `share-${code.code_id}`, scaled(`COALESCE(p.share_reward_cents, ${s.share_reward_cents})`)),
    insert('claim', `claim-${claimId}`, scaled(`COALESCE(p.claim_reward_cents, ${s.claim_reward_cents})`)),
  ])
}

type PayoutJob = {
  id: string
  kind: 'share' | 'claim'
  amount_cents: number
  linuxdo_id: number
  username: string
  product: string
}

const cents = (n: number) => (n / 100).toFixed(2)

// 把到期的奖励发出去。每笔先原子地改成 sending，再调 LDC；全站 24 小时上限也在这条 UPDATE 里检查。
// only：只发这几笔（管理员「立即发放」用），不看其他到期的
export async function runPayouts(env: Env, limit = 25, only?: string[]) {
  const s = await getSettings(env.DB)
  const out = { configured: ldcConfigured(env), enabled: s.ldc_enabled, sent: 0, failed: 0, waiting: 0 }
  if (!out.configured || !s.ldc_enabled) return out
  const t = now()

  const maxRetries = s.payout_max_retries
  // 上次发到一半中断的：已达重试上限的直接标记 failed 停止自动重试，未达上限的放回 pending
  if (maxRetries > 0) {
    await env.DB.prepare(
      "UPDATE payouts SET status = 'failed', error = '已达发放重试上限，停止自动重试', updated_at = ?1 WHERE status = 'sending' AND updated_at < ?2 AND attempts >= ?3",
    )
      .bind(t, t - 10 * 60 * 1000, maxRetries)
      .run()
  }
  await env.DB.prepare(
    "UPDATE payouts SET status = 'pending', updated_at = ?1 WHERE status = 'sending' AND updated_at < ?2 AND (?3 = 0 OR attempts < ?3)",
  )
    .bind(t, t - 10 * 60 * 1000, maxRetries)
    .run()

  const { results } = await env.DB.prepare(
    `SELECT y.id, y.kind, y.amount_cents, u.linuxdo_id, u.username, p.name AS product
       FROM payouts y JOIN users u ON u.id = y.sharer_id JOIN products p ON p.key = y.product_key
      WHERE y.status = 'pending' AND y.due_at <= ?1
        AND (?4 = 0 OR y.attempts < ?4)
        AND (?3 IS NULL OR y.id IN (SELECT value FROM json_each(?3)))
      ORDER BY y.due_at
      LIMIT ?2`,
  )
    .bind(t, limit, only ? JSON.stringify(only) : null, maxRetries)
    .all<PayoutJob>()

  // 批次熔断：若 LDC 池异常/余额不足导致连续失败 3 笔，立即暂停本批次剩余请求，避免压垮上游
  let consecutiveFails = 0
  for (const job of results) {
    const lock = await env.DB.prepare(
      `UPDATE payouts SET status = 'sending', attempts = attempts + 1, updated_at = ?1
        WHERE id = ?2 AND status = 'pending'
          AND (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts
                WHERE (status = 'sent' AND sent_at > ?3) OR status = 'sending') + amount_cents <= ?4`,
    )
      .bind(t, job.id, t - DAY, s.daily_cap_cents)
      .run()
    if (!lock.meta.changes) {
      out.waiting++
      continue
    }
    const r = await ldcDistribute(env, {
      user_id: job.linuxdo_id,
      username: job.username,
      amount_cents: job.amount_cents,
      out_trade_no: job.id,
      remark: `${job.kind === 'share' ? '分享' : '有人领取了'} ${job.product} 邀请码的奖励`,
    })
    const tradeNo = r.tradeNo
    const error = r.error ?? null
    const done = now()
    if (tradeNo) {
      consecutiveFails = 0
      out.sent++
      await env.DB.prepare(
        "UPDATE payouts SET status = 'sent', trade_no = ?, error = NULL, sent_at = ?, updated_at = ? WHERE id = ?",
      )
        .bind(tradeNo, done, done, job.id)
        .run()
    } else {
      consecutiveFails++
      out.failed++
      await env.DB.prepare("UPDATE payouts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
        .bind(error, done, job.id)
        .run()
      if (consecutiveFails >= 3) break
    }
  }
  return out
}

// ---------- 领取（原子操作） ----------

// ---------- 接力押金 ----------

async function md5Hex(s: string) {
  // Workers 的 subtle 支持 MD5，Node（Linux 服务器部署）不支持，用 node:crypto（Workers 开了 nodejs_compat 也有）
  return createHash('md5').update(s, 'utf8').digest('hex')
}

// LINUX DO Credit（易支付兼容）签名：去掉空值和 sign / sign_type，按键名排序拼成 k=v&k=v，末尾接密钥，取 MD5
async function epaySign(params: Record<string, string>, secret: string) {
  const s = Object.keys(params)
    .filter((k) => params[k] !== '' && k !== 'sign' && k !== 'sign_type')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return md5Hex(s + secret)
}

const epayBase = (env: Env) => `${(env.LDC_BASE || 'https://credit.linux.do').replace(/\/+$/, '')}/epay`

type DepositRow = {
  id: string
  queued: number
  user_id: number
  product_key: string
  amount_cents: number
  status: string
  trade_no: string | null
  claim_id: string | null
  relay_code_id: string | null
}

// 把一笔押金原路退回。from 是允许的当前状态，先改成 refunding 再调 LDC，防止重复退。
async function refundDeposit(env: Env, id: string, from: string[]) {
  const t = now()
  const lock = await env.DB.prepare(
    `UPDATE relay_deposits SET status = 'refunding', attempts = attempts + 1, updated_at = ?1
      WHERE id = ?2 AND status IN (SELECT value FROM json_each(?3)) AND trade_no IS NOT NULL`,
  )
    .bind(t, id, JSON.stringify(from))
    .run()
  // 状态已经变了（比如已退回、正在退），不再调 LDC：这就是批量退款不重复退的保证
  if (!lock.meta.changes) return { ok: false as const, skipped: true as const, error: '这笔押金现在不能退' }
  // 先收回留给这笔押金的码（轮次还回去、给下一位），免得退款失败时留码还能领、之后又被自动重试退一次
  await cancelOffers(env, 'deposit', id)
  const d = await env.DB.prepare('SELECT * FROM relay_deposits WHERE id = ?').bind(id).first<DepositRow>()
  let error: string | null = null
  try {
    const res = await fetch(`${epayBase(env)}/api.php`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        act: 'refund',
        pid: env.LDC_CLIENT_ID!,
        key: env.LDC_CLIENT_SECRET!,
        trade_no: d!.trade_no!,
        money: cents(d!.amount_cents),
      }),
    })
    const data = (await res.json().catch(() => null)) as { code?: number | string; msg?: string } | null
    if (Number(data?.code) !== 1) error = (data?.msg || `LDC 返回 ${res.status}`).slice(0, 300)
  } catch (e) {
    error = `连不上 LDC：${String(e).slice(0, 200)}`
  }
  const done = now()
  if (error) {
    await env.DB.prepare("UPDATE relay_deposits SET status = 'refund_failed', error = ?, updated_at = ? WHERE id = ?")
      .bind(error, done, id)
      .run()
    return { ok: false as const, error }
  }
  await env.DB.prepare(
    "UPDATE relay_deposits SET status = 'refunded', error = NULL, refunded_at = ?, updated_at = ? WHERE id = ?",
  )
    .bind(done, done, id)
    .run()
  return { ok: true as const }
}

// 定时退押金：放回的码被别人领了、观察期过了、这个码没有待处理的无效反馈
export async function runRefunds(env: Env, limit = 25) {
  const out = { refunded: 0, failed: 0 }
  if (!ldcConfigured(env)) return out
  const { results } = await env.DB.prepare(
    `SELECT d.id FROM relay_deposits d
      WHERE d.status = 'refund_due' AND d.refund_due_at <= ?
        AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.code_id = d.relay_code_id AND r.status = 'open')
      ORDER BY d.refund_due_at LIMIT ?`,
  )
    .bind(now(), limit)
    .all<{ id: string }>()
  for (const { id } of results) {
    const r = await refundDeposit(env, id, ['refund_due'])
    if (r.ok) out.refunded++
    else out.failed++
  }
  return out
}

// 付押金：生成 LINUX DO Credit 付款链接，浏览器跳过去付，付完 LDC 回调 /api/ldc/notify
app.post('/products/:key/deposit', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const key = c.req.param('key')
  const queue = Boolean((await c.req.json<{ queue?: unknown }>().catch(() => null))?.queue)
  const product = await c.env.DB.prepare('SELECT name FROM products WHERE key = ? AND active = 1')
    .bind(key)
    .first<{ name: string }>()
  if (!product) return fail(c, 404, 'no_product', '这个产品不存在或已下架')
  // Exchange Trust：受限不能领；良好押金减半，优秀免押金
  const xt = await trustEffects(c.env.DB, user.id)
  if (!xt.can_claim) return fail(c, 403, 'trust_restricted', restrictedMessage(xt, 'claim'))
  const rules = withTrustDeposit(await productRules(c.env, key, user.trust_level), xt)
  if (user.trust_level < rules.minTrust) {
    return fail(c, 403, 'trust_level', `LinuxDO 信任等级达到 ${rules.minTrust} 级才能领 ${product.name}`)
  }
  if (queue && rules.base === null) return fail(c, 409, 'no_queue', `${product.name} 不用接力，没有排队`)
  const premium = queue ? (await getSettings(c.env.DB)).queue_premium_cents : 0
  // 排队押金 = 你领这个产品的正常押金 + 排队加价，放回码被别人领走后一起退
  const amount = (rules.deposit ?? 0) + premium
  if (!amount) return fail(c, 409, 'no_deposit_needed', `你领 ${product.name} 不用押金`)
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '站点还没接上 LINUX DO Credit，暂时付不了押金')
  const db = c.env.DB
  if (await db.prepare('SELECT 1 FROM claims WHERE user_id = ? AND product_key = ? AND void_at IS NULL').bind(user.id, key).first()) {
    return fail(c, 409, 'already_claimed', '这个产品你已经领过一个了')
  }
  // 之前开的单可能已经付了、只是 LDC 回调没到：先问 LDC 补记，免得再开一张让人重复付
  await reconcileUserDeposits(c.env, user.id, key, waitUntilOf(c))
  if (
    await db
      .prepare("SELECT 1 FROM relay_deposits WHERE user_id = ? AND product_key = ? AND status = 'paid'")
      .bind(user.id, key)
      .first()
  ) {
    return fail(
      c,
      409,
      'has_deposit',
      queue ? '你已经付过这个产品的押金了，有码时直接领就行；想排队可以先在「我的」里退回押金' : '押金已经付过了，直接领取就行',
    )
  }
  const pool = await db
    .prepare(
      `SELECT 1 FROM codes c WHERE c.product_key = ? AND c.status = 'available' AND c.sharer_id <> ? AND ${FREE_USES} > 0 LIMIT 1`,
    )
    .bind(key, user.id)
    .first()
  if (queue && pool) return fail(c, 409, 'not_empty', '现在有码可以领，不用排队，直接领就行')
  if (!queue && !pool) return fail(c, 409, 'empty', '现在没有可领的码，先别付押金')
  if (queue) {
    const lanes = await productLanes(c.env.DB, key)
    if (lanes.queue === 0) {
      return fail(
        c,
        409,
        'queue_closed',
        lanes.chains <= 1
          ? `${product.name} 现在只有 ${lanes.chains} 条接力链，不开排队，有人放回码时直接抢`
          : `${product.name} 没有开排队，有人放回码时直接抢`,
      )
    }
  }

  const t = now()
  const recent = await db
    .prepare("SELECT COUNT(*) AS n FROM relay_deposits WHERE user_id = ? AND status = 'pending' AND created_at > ?")
    .bind(user.id, t - DAY)
    .first<{ n: number }>()
  if ((recent?.n ?? 0) >= 10) return fail(c, 429, 'too_many_orders', '24 小时内开了太多没付的押金单，晚点再试')
  const id = `dep-${crypto.randomUUID()}`
  await db
    .prepare(
      `INSERT INTO relay_deposits (id, user_id, product_key, amount_cents, status, queued, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .bind(id, user.id, key, amount, queue ? 1 : 0, t, t)
    .run()
  const origin = new URL(c.req.url).origin
  const params: Record<string, string> = {
    pid: c.env.LDC_CLIENT_ID!,
    type: 'epay',
    name: `${product.name} 邀请码${queue ? '排队' : '接力'}押金`.slice(0, 60),
    money: cents(amount),
    out_trade_no: id,
    notify_url: `${origin}/api/ldc/notify`,
    return_url: `${origin}/#square`,
    sign_type: 'MD5',
  }
  params.sign = await epaySign(params, c.env.LDC_CLIENT_SECRET!)
  return c.json({
    url: `${epayBase(c.env)}/pay/submit.php?${new URLSearchParams(params)}`,
    id,
    amount_cents: amount,
    queued: queue,
  })
})

// LINUX DO Credit 付款成功的异步通知。易支付惯例是 GET 带参数，也接受 POST 表单（参数在请求体里），两边合并。
// 验签、核对商户号和金额后记为已付。必须回纯文本 success。每次收到都记一行日志，方便查回调到没到。
app.on(['GET', 'POST'], '/ldc/notify', async (c) => {
  const q: Record<string, string> = Object.fromEntries(new URL(c.req.url).searchParams)
  if (c.req.method === 'POST') {
    const body = await c.req.text().catch(() => '')
    for (const [k, v] of new URLSearchParams(body)) if (!(k in q)) q[k] = v
  }
  console.log('ldc notify received:', c.req.method, q.out_trade_no ?? '-', q.money ?? '-', q.trade_status ?? '-')
  const bad = async (why: string) => {
    console.warn('ldc notify rejected:', why, q.out_trade_no)
    // 被拒的付款回调都给管理员报警：签名、商户号、金额对不上都可能意味着有人付了钱却没记上
    await notifyHealth(c.env, 'rejected', why, q.out_trade_no ?? '').catch(() => {})
    return c.text('fail', 400)
  }
  if (!ldcConfigured(c.env)) return bad('not configured')
  await notifyHealth(c.env, 'received', '', q.out_trade_no ?? '').catch(() => {})
  const want = await epaySign(q, c.env.LDC_CLIENT_SECRET!)
  if ((q.sign ?? '').toLowerCase() !== want) return bad('sign')
  if (q.pid !== c.env.LDC_CLIENT_ID) return bad('pid')
  if (q.trade_status !== 'TRADE_SUCCESS') return bad('status')
  // 感谢打赏的付款单（tip- 开头）由 community.ts 处理
  if ((q.out_trade_no ?? '').startsWith('tip-')) return handleTipNotify(c, q, waitUntilOf(c))
  // 信用押金（stk- 开头）走 Exchange Trust 自己的处理
  if ((q.out_trade_no ?? '').startsWith('stk-')) return handleStakeNotify(c, q)
  if ((q.out_trade_no ?? '').startsWith('cp-')) return handleCarpoolLdcNotify(c, q)
  const d = await c.env.DB.prepare('SELECT * FROM relay_deposits WHERE id = ?')
    .bind(q.out_trade_no ?? '')
    .first<DepositRow>()
  if (!d) return bad('order')
  // 金额按数值比，以下单时存在押金单上的数为准（LDC 回 "2.5" 和下单时的 "2.50" 是同一笔）
  if (moneyCents(q.money) !== d.amount_cents) return bad('money')
  const fresh = await settleDeposit(c.env, d, q.trade_no || null, waitUntilOf(c))
  console.log('ldc notify accepted:', d.id, fresh ? 'paid' : `already ${d.status}`)
  dropProductsCache(c)
  return c.text('success')
})

// 押金单付款成功：记为已付（金额已经由调用方核对过，和下单时押金单上的一致）
async function settleDeposit(
  env: Env,
  d: Pick<DepositRow, 'id' | 'queued' | 'product_key'>,
  tradeNo: string | null,
  wait?: (p: Promise<unknown>) => void,
) {
  const t = now()
  const r = await env.DB.prepare(
    "UPDATE relay_deposits SET status = 'paid', trade_no = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(tradeNo, t, t, d.id)
    .run()
  // 排队押金付好了：如果刚好有码、又轮到排队，马上发
  if (r.meta.changes && d.queued) await serveQueue(env, d.product_key, wait)
  return r.meta.changes > 0
}

// 付款回调的看护：最近一次收到回调、最近一次被拒的时间记在 settings 里，管理后台和日志都能看到。
const NOTIFY_KEYS = { received: 'ldc_notify_last_at', rejected: 'ldc_notify_last_reject_at' } as const
async function notifyHealth(env: Env, what: 'received' | 'rejected', why: string, orderId: string) {
  const t = now()
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(NOTIFY_KEYS[what], String(t))
    .run()
  if (what === 'rejected') {
    await raiseAlert(
      env.DB,
      'ldc_notify_rejected',
      why,
      null,
      `LDC 付款回调被拒（原因：${why}，单号 ${orderId || '无'}）。如果是签名或商户号不对，检查「凭证」里的 LDC 配置；金额不对的单不会自动补记，要人看`,
      t,
    )
  }
}

// 用户的站内通知（复用 relay_notices，同一笔押金同一种通知只发一次）
async function depositNotice(env: Env, d: { id: string; user_id: number; product_key: string; amount_cents: number }, kind: string) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO relay_notices (id, user_id, deposit_id, product_key, kind, amount_cents, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), d.user_id, d.id, d.product_key, kind, d.amount_cents, now())
    .run()
}

// 某个人在某个产品上还在「待付款」的押金单：按单号问 LDC，已经付了（金额和下单时一致）就马上记为已付。
// 领码、再下押金单时调用：LDC 回调没到（网络、防火墙、回调被拦）也不会让付了钱的人领不到码或重复付。
// 只查询，不发起付款或退款。最多查最近 3 张、7 天内的单。返回补记了几张。
async function reconcileUserDeposits(env: Env, userId: number, productKey: string, wait?: (p: Promise<unknown>) => void) {
  if (!ldcConfigured(env)) return 0
  const t = now()
  const { results } = await env.DB.prepare(
    `SELECT id, queued, product_key, amount_cents FROM relay_deposits
      WHERE user_id = ? AND product_key = ? AND status = 'pending' AND created_at > ?
      ORDER BY created_at DESC LIMIT 3`,
  )
    .bind(userId, productKey, t - 7 * DAY)
    .all<Pick<DepositRow, 'id' | 'queued' | 'product_key' | 'amount_cents'>>()
  let settled = 0
  for (const d of results) {
    const paid = await ldcOrderPaid(env, d.id)
    if (!paid || paid === 'error') continue
    if (paid.cents !== d.amount_cents) {
      console.warn('ldc order amount mismatch:', d.id, paid.cents, d.amount_cents)
      await raiseAlert(env.DB, 'ldc_amount_mismatch', d.id, d.product_key, `押金单 ${d.id}：下单 ${cents(d.amount_cents)} LDC，LDC 实收 ${cents(paid.cents)} LDC，金额对不上，没有自动补记，要人看`, now())
      continue
    }
    if (await settleDeposit(env, d, paid.tradeNo, wait)) {
      console.log('ldc order reconciled on demand:', d.id)
      await raiseAlert(env.DB, 'ldc_notify_missed', d.id, d.product_key, `押金单 ${d.id} 已在 LDC 付款，但没有收到（或没认下）付款回调；用户领码或下单时主动查单补记为已付。经常出现说明付款回调有问题`, now())
      settled++
    }
  }
  return settled
}

// 补认：LDC 已经收了钱、但回调没被认下（或回调根本没到）的押金单。
// 定时任务每次查一小批还在「待付款」的单（最近 7 天、下单超过 2 分钟），按「最久没查过的先查」轮着查，按单号问 LDC：付了就记为已付。
// 只有 LDC 记的金额和下单金额一致才补记；对不上的只列出来（mismatch），给管理员报警、给本人发通知，不改单子。
// 靠查单补记上的单说明回调漏了：给管理员报警，给本人发「补记好了，可以领码」的通知。
// 查单接口一直出错（一张都没查成）也报警。只查询，不发起任何付款或退款。dryRun 时只列出来，不改库、不报警、不通知。
export async function reconcilePendingPayments(env: Env, opts: { limit?: number; dryRun?: boolean; days?: number } = {}) {
  const limit = opts.limit ?? 30
  const t = now()
  const since = t - (opts.days ?? 7) * DAY
  const found: { kind: 'deposit' | 'stake'; id: string; user_id: number; username: string; product: string | null; ordered_cents: number; paid_cents: number; mismatch: boolean; created_at: number }[] = []
  if (!ldcConfigured(env)) return { checked: 0, found, settled: 0, errors: 0 }
  const { results } = await env.DB.prepare(
    `SELECT * FROM (
       SELECT 'deposit' AS kind, d.id AS id, d.user_id AS user_id, u.username AS username, p.name AS product,
              d.amount_cents AS amount_cents, d.queued AS queued, d.product_key AS product_key, d.created_at AS created_at,
              d.pay_checked_at AS pay_checked_at
         FROM relay_deposits d JOIN users u ON u.id = d.user_id LEFT JOIN products p ON p.key = d.product_key
        WHERE d.status = 'pending' AND d.created_at > ?1 AND d.created_at < ?2
       UNION ALL
       SELECT 'stake', s.id, s.user_id, u.username, NULL, s.amount_cents, 0, NULL, s.created_at, s.pay_checked_at
         FROM trust_stakes s JOIN users u ON u.id = s.user_id
        WHERE s.status = 'pending' AND s.created_at > ?1 AND s.created_at < ?2
     ) ORDER BY COALESCE(pay_checked_at, 0), created_at DESC LIMIT ?3`,
  )
    .bind(since, t - 2 * 60 * 1000, opts.dryRun ? 500 : limit)
    .all<{ kind: 'deposit' | 'stake'; id: string; user_id: number; username: string; product: string | null; amount_cents: number; queued: number; product_key: string | null; created_at: number }>()
  let settled = 0
  let errors = 0
  for (const r of results) {
    const paid = await ldcOrderPaid(env, r.id)
    if (!opts.dryRun && paid !== 'error') {
      await env.DB.prepare(`UPDATE ${r.kind === 'deposit' ? 'relay_deposits' : 'trust_stakes'} SET pay_checked_at = ? WHERE id = ?`)
        .bind(now(), r.id)
        .run()
    }
    if (paid === 'error') {
      errors++
      continue
    }
    if (!paid) continue
    const mismatch = paid.cents !== r.amount_cents
    found.push({ kind: r.kind, id: r.id, user_id: r.user_id, username: r.username, product: r.product, ordered_cents: r.amount_cents, paid_cents: paid.cents, mismatch, created_at: r.created_at })
    if (opts.dryRun) continue
    const dep = r.kind === 'deposit' ? { id: r.id, user_id: r.user_id, product_key: r.product_key!, amount_cents: r.amount_cents } : null
    if (mismatch) {
      console.error('ldc paid amount mismatch:', r.id, 'ordered', r.amount_cents, 'paid', paid.cents)
      await raiseAlert(
        env.DB,
        'ldc_amount_mismatch',
        r.id,
        r.product_key,
        `${r.kind === 'deposit' ? '押金' : '信用押金'}单 ${r.id}：下单 ${cents(r.amount_cents)} LDC，LDC 实收 ${cents(paid.cents)} LDC，金额对不上，没有自动补记，要人看`,
        now(),
      )
      if (dep) await depositNotice(env, dep, 'paid_mismatch')
      continue
    }
    const ok =
      r.kind === 'deposit'
        ? await settleDeposit(env, { id: r.id, queued: r.queued, product_key: r.product_key! }, paid.tradeNo)
        : await settleStake(env, r.id, paid.tradeNo)
    if (!ok) continue
    settled++
    console.error('ldc notify missed, settled by lookup:', r.id)
    await raiseAlert(
      env.DB,
      'ldc_notify_missed',
      r.id,
      r.product_key,
      `${r.kind === 'deposit' ? '押金' : '信用押金'}单 ${r.id} 已在 LDC 付款，但没有收到（或没认下）付款回调；已主动查单补记为已付。经常出现说明付款回调有问题`,
      now(),
    )
    if (dep) await depositNotice(env, dep, 'late_paid')
  }
  if (!opts.dryRun && results.length > 0 && errors === results.length) {
    console.error('ldc order lookup failing:', errors, 'errors')
    await raiseAlert(env.DB, 'ldc_lookup_failed', 'all', null, `主动查单这次 ${errors} 张全部查询出错（LDC 查单接口连不上或返回异常），漏掉的付款补不上，要人看`, now())
  }
  return { checked: results.length, found, settled, errors }
}

app.get('/my/deposits', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.product_key, p.name AS product, d.amount_cents, d.status, d.claim_id, d.queued,
            d.relay_code_id IS NOT NULL AS relayed, d.refund_due_at, d.error, d.created_at, d.paid_at, d.refunded_at,
            (SELECT n.kind FROM relay_notices n WHERE n.deposit_id = d.id AND n.kind IN ('chains_dead', 'idle') ORDER BY n.created_at DESC LIMIT 1) AS auto_refund
       FROM relay_deposits d JOIN products p ON p.key = d.product_key
      WHERE d.user_id = ? AND d.status <> 'pending'
      ORDER BY d.created_at DESC LIMIT 200`,
  )
    .bind(user.id)
    .all()
  return c.json({ deposits: results })
})

// 预约排队：我在排的队（顺便看看有没有轮到我），和最近排到的码。网页开着时每隔一会儿查一次。
app.get('/my/queue', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const db = c.env.DB
  const mine = await db
    .prepare(
      `SELECT product_key FROM relay_deposits WHERE user_id = ?1 AND queued = 1 AND status = 'paid'
       UNION SELECT product_key FROM relay_queue_offers WHERE user_id = ?1 AND status = 'offered'`,
    )
    .bind(user.id)
    .all<{ product_key: string }>()
  for (const r of mine.results) await serveQueue(c.env, r.product_key, waitUntilOf(c))
  const qs = await getQueueSettings(db)
  const { results: waiting } = await db
    .prepare(
      `SELECT d.id, d.product_key, p.name AS product, d.amount_cents, d.paid_at, d.queue_misses,
              1 + (SELECT COUNT(*) FROM relay_deposits q
                    WHERE q.product_key = d.product_key AND q.queued = 1 AND q.status = 'paid'
                      AND (COALESCE(q.queue_order_at, q.paid_at) < COALESCE(d.queue_order_at, d.paid_at)
                           OR (COALESCE(q.queue_order_at, q.paid_at) = COALESCE(d.queue_order_at, d.paid_at) AND q.id < d.id))
                      AND NOT EXISTS (SELECT 1 FROM relay_queue_offers o WHERE o.deposit_id = q.id AND o.status = 'offered')) AS position
         FROM relay_deposits d JOIN products p ON p.key = d.product_key
        WHERE d.user_id = ? AND d.queued = 1 AND d.status = 'paid'
          AND NOT EXISTS (SELECT 1 FROM relay_queue_offers o WHERE o.deposit_id = d.id AND o.status = 'offered')
        ORDER BY COALESCE(d.queue_order_at, d.paid_at)`,
    )
    .bind(user.id)
    .all()
  // 排到了、留着等我领的码（不给码本身，点领取后才给）
  const { results: offers } = await db
    .prepare(
      `SELECT o.id, o.product_key, p.name AS product, o.offered_at, o.expires_at
         FROM relay_queue_offers o JOIN products p ON p.key = o.product_key
        WHERE o.user_id = ? AND o.status = 'offered' AND o.expires_at > ?
        ORDER BY o.expires_at`,
    )
    .bind(user.id, now())
    .all()
  // 最近排到了却超时没领的：告诉 TA 是排回了队尾还是被移出了队列
  const { results: missed } = await db
    .prepare(
      `SELECT o.id, p.name AS product, o.expires_at, d.queue_misses, d.queued AND d.status = 'paid' AS still_queued
         FROM relay_queue_offers o JOIN products p ON p.key = o.product_key JOIN relay_deposits d ON d.id = o.deposit_id
        WHERE o.user_id = ? AND o.status = 'expired' AND o.expires_at > ?
        ORDER BY o.expires_at DESC LIMIT 10`,
    )
    .bind(user.id, now() - 3 * DAY)
    .all()
  const { results: served } = await db
    .prepare(
      `SELECT d.id, x.id AS claim_id, p.name AS product, x.code, x.claimed_at, x.redeem_by
         FROM relay_deposits d JOIN claims x ON x.id = d.claim_id JOIN products p ON p.key = d.product_key
        WHERE d.user_id = ? AND d.queued = 1 AND x.void_at IS NULL AND x.claimed_at > ?
        ORDER BY x.claimed_at DESC LIMIT 20`,
    )
    .bind(user.id, now() - 7 * DAY)
    .all()
  // 系统自动退了押金的站内通知（没看过的）：页面上弹出来写清楚为什么退、退多少、退到哪、退好了没
  const { results: notices } = await db
    .prepare(
      `SELECT n.id, n.kind, n.amount_cents, n.created_at, p.name AS product, d.status AS deposit_status, d.refunded_at
         FROM relay_notices n JOIN products p ON p.key = n.product_key JOIN relay_deposits d ON d.id = n.deposit_id
        WHERE n.user_id = ? AND n.read_at IS NULL
        ORDER BY n.created_at DESC LIMIT 20`,
    )
    .bind(user.id)
    .all()
  return c.json({
    waiting,
    offers,
    missed,
    served,
    notices,
    offer_minutes: qs.queue_offer_minutes,
    redeem_extra_minutes: qs.queue_redeem_extra_minutes,
  })
})

// 看过了系统自动退款的通知
app.post('/my/notices/:id/read', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  await c.env.DB.prepare('UPDATE relay_notices SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL')
    .bind(now(), c.req.param('id'), user.id)
    .run()
  return c.json({ ok: true })
})

// 押金付了但没用上（没领到码、领到的码被确认无效），可以自己退回
app.post('/deposits/:id/refund', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const d = await c.env.DB.prepare('SELECT id, status FROM relay_deposits WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; status: string }>()
  if (!d) return fail(c, 404, 'not_found', '没有这笔押金')
  if (d.status !== 'paid') return fail(c, 409, 'not_refundable', '这笔押金已经用来领码了，要等你放回的码被别人领走才退')
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '站点还没接上 LINUX DO Credit')
  const r = await refundDeposit(c.env, d.id, ['paid'])
  if (!r.ok) return fail(c, 409, 'refund_failed', `退款没成功：${r.error}`)
  return c.json({ ok: true })
})

// ---------- 发码（现领和排队共用） ----------

type Granted = { id: string; code_id: string; code: string; claimed_at: number; redeem_by: number | null }
type WaitUntil = ((p: Promise<unknown>) => void) | undefined

function waitUntilOf(c: { executionCtx: { waitUntil(p: Promise<unknown>): void } }): WaitUntil {
  try {
    const ctx = c.executionCtx
    return (p) => ctx.waitUntil(p)
  } catch {
    return undefined // 没有执行上下文（比如测试里）就等定时任务
  }
}

// 给一个人发一个码，并处理奖励和接力押金。maxClaims = null 表示不受每日上限限制（排队的人）。
async function grantCode(
  env: Env,
  userId: number,
  key: string,
  depositId: string | null,
  maxClaims: number | null,
  waitUntil: WaitUntil,
  /** 排队的人领留给 TA 的码：只发这个码，并且不受自己的留码影响 */
  onlyCodeId: string | null = null,
): Promise<Granted | null> {
  const t = now()
  const s = await getSettings(env.DB)
  // 一条语句完成：挑码 → 确认我没领过这个产品 → 确认没超每日上限 → 记一次领取。
  // 挑码时优先给被领得最少的分享者，同样少的随机挑，让每个分享者都能轮到。
  // 码用满时由触发器在同一条语句里标记为 claimed，D1 串行执行写操作，不会超发。
  const row = await env.DB.prepare(
    `INSERT INTO claims (id, code_id, product_key, sharer_id, user_id, code, claimed_at, redeem_by)
     SELECT ?1, c.id, c.product_key, c.sharer_id, ?2, c.code, ?3,
            CASE WHEN COALESCE(p.redeem_window_minutes, ?9) > 0 THEN ?3 + (COALESCE(p.redeem_window_minutes, ?9) + ?10) * 60000 END
       FROM codes c JOIN products p ON p.key = c.product_key
      WHERE c.product_key = ?4 AND c.status = 'available' AND c.sharer_id <> ?2 AND p.active = 1
        AND COALESCE(p.paid_price_cents, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM paid_orders po WHERE po.code_id = c.id AND po.status IN ('pending_payment', 'buyer_paid'))
        AND (c.expires_at IS NULL OR c.expires_at > ?3)
        AND ${REMAINING} - (SELECT COUNT(*) FROM relay_queue_offers o
                             WHERE o.code_id = c.id AND o.status = 'offered' AND o.expires_at > ?3
                               AND o.deposit_id IS NOT ?7) > 0
        AND (?8 IS NULL OR c.id = ?8)
        AND NOT EXISTS (SELECT 1 FROM claims y WHERE y.user_id = ?2 AND y.product_key = ?4 AND y.void_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM claims v WHERE v.user_id = ?2 AND v.code_id = c.id)
        AND (SELECT COUNT(*) FROM claims z WHERE z.user_id = ?2 AND z.claimed_at > ?5) < ?6
      -- 有效期优先发码算法（v3）：
      -- 1. 快到期严格优先（所有时间跨度按 1 小时桶归类“同样有效期”），无有效期延后派发；
      -- 2. 同有效期内保持分享者有效被领次数最低（所有人均被随机过一遍后才会二次随机，适配 MUSE 等多分享者池）；
      -- 3. 轮次交界处对 10 分钟内刚被随机过的分享者降权，避免连续重复命中，同条件内随机打散。
      ORDER BY CASE WHEN c.expires_at IS NOT NULL THEN 0 ELSE 1 END ASC,
               CASE WHEN c.expires_at IS NOT NULL THEN CAST(c.expires_at / 3600000 AS INTEGER) ELSE 9223372036854775807 END ASC,
               (SELECT COUNT(*) FROM claims s WHERE s.sharer_id = c.sharer_id AND s.product_key = c.product_key AND s.void_at IS NULL) ASC,
               CASE WHEN COALESCE((SELECT MAX(s.claimed_at) FROM claims s WHERE s.sharer_id = c.sharer_id AND s.product_key = c.product_key AND s.void_at IS NULL), 0) >= ?3 - 600000 THEN 1 ELSE 0 END ASC,
               random()
      LIMIT 1
     RETURNING id, code_id, code, claimed_at, redeem_by`,
  )
    .bind(
      crypto.randomUUID(),
      userId,
      t,
      key,
      t - DAY,
      maxClaims ?? 1_000_000_000,
      depositId,
      onlyCodeId,
      s.redeem_window_minutes,
      // 排队领到的码兑换时间多给一些（管理页「接力排队」里设）
      onlyCodeId ? (await getQueueSettings(env.DB)).queue_redeem_extra_minutes : 0,
    )
    .first<Granted>()
  if (!row) return null

  await recordRewards(env.DB, row.id, t)
  if (depositId) {
    // 押金绑到这次领取；如果手上已经有这个产品还在池子里的码，直接算放回了
    const own = await env.DB.prepare(
      `SELECT c.id FROM codes c WHERE c.sharer_id = ? AND c.product_key = ? AND c.status = 'available'
          AND NOT EXISTS (SELECT 1 FROM relay_deposits d WHERE d.relay_code_id = c.id) LIMIT 1`,
    )
      .bind(userId, key)
      .first<{ id: string }>()
    await env.DB.prepare(
      "UPDATE relay_deposits SET status = 'used', claim_id = ?, relay_code_id = ?, updated_at = ? WHERE id = ? AND status = 'paid'",
    )
      .bind(row.id, own?.id ?? null, t, depositId)
      .run()
  }
  // 领到的是别人用来接力的码：那个人的押金在观察期后退回
  await env.DB.prepare(
    `UPDATE relay_deposits SET status = 'refund_due', refund_due_at = ?, updated_at = ?
      WHERE relay_code_id = ? AND status = 'used'`,
  )
    .bind(t + s.hold_hours * 60 * 60 * 1000, t, row.code_id)
    .run()
  // 接力链：A 分享 → B 领了 A 的码 → B 放回自己的码 → 现在被领走。
  // 说明 B 用 A 的码注册成功了，A 的押金不用再等观察期，马上退。
  const proven = await env.DB.prepare(
    `UPDATE relay_deposits SET refund_due_at = ?1, updated_at = ?1
      WHERE status = 'refund_due' AND refund_due_at > ?1
        AND relay_code_id IN (
          SELECT x.code_id FROM claims x JOIN codes k ON k.id = ?2
           WHERE x.user_id = k.sharer_id AND x.product_key = k.product_key AND x.void_at IS NULL)`,
  )
    .bind(t, row.code_id)
    .run()
  if (proven.meta.changes && waitUntil) waitUntil(runRefunds(env))
  return row
}

// ---------- 接力排队：即时 / 排队比例、排到后限时领取、断链兜底 ----------
// 算法说明见 worker/relay-queue.ts 和 README「接力排队」一节。

// 有码没人现领多久后，就算没轮到也留给排队的人
const QUEUE_STALE_MS = 10 * 60 * 1000
// 排队顺序：被排回队尾 / 排到队首时用 queue_order_at，否则按付款时间
const QUEUE_ORDER = 'COALESCE(queue_order_at, paid_at)'
const DEFAULT_QUEUE_WEIGHTS = { instant: 2, queue: 1 }
// 排到后没领几次就移出队列
const QUEUE_MAX_MISSES = 2
// 退款失败自动重试：最多几次、隔多久
// 退款失败自动重试：前 5 次每 30 分钟一次，之后每 6 小时一次，一共 20 次（大约 4 天）后才停下等人看
const REFUND_RETRY_FAST = 5
const REFUND_RETRY_MAX = 20
const REFUND_RETRY_GAP_MS = 30 * 60 * 1000
const REFUND_RETRY_SLOW_GAP_MS = 6 * 3600_000
// 退款中途断了（改成「退款中」后没等到结果）超过这么久告警。不自动重退，免得 LDC 那边其实退过了又退一次
const REFUND_STUCK_MS = 60 * 60 * 1000

type QueueSettings = {
  /** 排到后多少分钟内要点「领取」 */
  queue_offer_minutes: number
  /** 排队领到的码，兑换时限比普通领取多给几分钟（兑换时限功能读这个） */
  queue_redeem_extra_minutes: number
  /** 领了接力码多少小时还没放回自己的码，算这条链断了 */
  relay_return_hours: number
  /** 一个产品的接力链全断了，多少分钟内没恢复就自动退还所有没用上的押金（0 = 发现就退） */
  dead_chain_refund_minutes: number
  /** 付了押金却一直没用上（不在排队、没领码），多少小时后自动退 */
  idle_deposit_refund_hours: number
}
const QUEUE_SETTING_DEFAULTS: QueueSettings = {
  queue_offer_minutes: 30,
  queue_redeem_extra_minutes: 15,
  relay_return_hours: 24,
  dead_chain_refund_minutes: 60,
  idle_deposit_refund_hours: 72,
}
const QUEUE_SETTING_LIMITS: Record<keyof QueueSettings, [number, number]> = {
  queue_offer_minutes: [5, 24 * 60],
  queue_redeem_extra_minutes: [0, 24 * 60],
  relay_return_hours: [1, 24 * 30],
  dead_chain_refund_minutes: [0, 7 * 24 * 60],
  idle_deposit_refund_hours: [1, 24 * 30],
}

export async function getQueueSettings(db: D1Database): Promise<QueueSettings> {
  const keys = Object.keys(QUEUE_SETTING_DEFAULTS) as (keyof QueueSettings)[]
  const { results } = await db
    .prepare('SELECT key, value FROM settings WHERE key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(keys))
    .all<{ key: string; value: string }>()
  const m = new Map(results.map((r) => [r.key, Number(r.value)]))
  const out = { ...QUEUE_SETTING_DEFAULTS }
  for (const k of keys) {
    const n = m.get(k)
    const [lo, hi] = QUEUE_SETTING_LIMITS[k]
    if (n !== undefined && Number.isInteger(n) && n >= lo && n <= hi) out[k] = n
  }
  return out
}

async function queueWeights(db: D1Database) {
  const { results } = await db
    .prepare('SELECT product_key, instant_weight, queue_weight FROM relay_queue_config')
    .all<{ product_key: string; instant_weight: number; queue_weight: number }>()
  return new Map(results.map((r) => [r.product_key, { instant: r.instant_weight, queue: r.queue_weight }]))
}

// 这个产品现在有几条有效的接力链：池子里还能领的码 + 已被领走、还没放回、也没判定断链的
async function relayChainCount(db: D1Database, key: string) {
  const r = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM codes c WHERE c.product_key = ?1 AND c.status = 'available') +
              (SELECT COUNT(*) FROM relay_deposits d
                WHERE d.product_key = ?1 AND d.status = 'used' AND d.relay_code_id IS NULL
                  AND d.chain_broken_at IS NULL) AS n`,
    )
    .bind(key)
    .first<{ n: number }>()
  return r?.n ?? 0
}

async function productLanes(db: D1Database, key: string): Promise<Lanes> {
  const [chains, w] = await Promise.all([
    relayChainCount(db, key),
    db
      .prepare('SELECT instant_weight, queue_weight FROM relay_queue_config WHERE product_key = ?')
      .bind(key)
      .first<{ instant_weight: number; queue_weight: number }>(),
  ])
  return relayLanes(chains, w?.instant_weight ?? DEFAULT_QUEUE_WEIGHTS.instant, w?.queue_weight ?? DEFAULT_QUEUE_WEIGHTS.queue)
}

// 管理员告警：同一件事（kind + ref_id）只记一条，内容随时更新；还开着时保留最早发现的时间，已处理过的又发生了就重新打开
async function raiseAlert(db: D1Database, kind: string, refId: string, productKey: string | null, detail: string, t: number) {
  await db
    .prepare(
      `INSERT INTO relay_alerts (id, kind, ref_id, product_key, detail, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(kind, ref_id) DO UPDATE SET
         detail = excluded.detail,
         created_at = CASE WHEN relay_alerts.resolved_at IS NULL THEN relay_alerts.created_at ELSE excluded.created_at END,
         resolved_at = NULL`,
    )
    .bind(crypto.randomUUID(), kind, refId, productKey, detail, t)
    .run()
}

// 取消留给排队的人的码（押金退了、码撤下了），轮次还回去，然后看下一位
async function cancelOffers(env: Env, by: 'deposit' | 'code', id: string, waitUntil?: WaitUntil) {
  const { results } = await env.DB.prepare(
    `UPDATE relay_queue_offers SET status = 'canceled', updated_at = ?
      WHERE ${by === 'deposit' ? 'deposit_id' : 'code_id'} = ? AND status = 'offered'
     RETURNING product_key, credit_cost`,
  )
    .bind(now(), id)
    .all<{ product_key: string; credit_cost: number }>()
  for (const o of results) {
    await env.DB.prepare('UPDATE products SET queue_slot = queue_slot + ? WHERE key = ?').bind(o.credit_cost, o.product_key).run()
    await serveQueue(env, o.product_key, waitUntil)
  }
  return results.length
}

// 排到了却超时没领：码转给下一位。第 1 次排回队尾，第 2 次移出队列（押金还是「已付」，可以现领或自己退）。
async function expireOffers(env: Env, key: string | null, at: number) {
  const { results } = await env.DB.prepare(
    `UPDATE relay_queue_offers SET status = 'expired', updated_at = ?1
      WHERE status = 'offered' AND expires_at <= ?1 AND (?2 IS NULL OR product_key = ?2)
     RETURNING id, product_key, deposit_id, credit_cost`,
  )
    .bind(at, key)
    .all<{ id: string; product_key: string; deposit_id: string; credit_cost: number }>()
  for (const o of results) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE relay_deposits
            SET queue_misses = queue_misses + 1,
                queued = CASE WHEN queue_misses + 1 >= ?1 THEN 0 ELSE queued END,
                queue_order_at = ?2, updated_at = ?2
          WHERE id = ?3 AND status = 'paid'`,
      ).bind(QUEUE_MAX_MISSES, at, o.deposit_id),
      env.DB.prepare('UPDATE products SET queue_slot = queue_slot + ? WHERE key = ?').bind(o.credit_cost, o.product_key),
    ])
  }
  return results.length
}

// 预约排队：有人排队时按「即时 : 排队」的比例轮流，轮到排队时把码留给排第一的人，TA 限时点领取。
// 码放进池子后 10 分钟都没人现领，也直接留给排队的人。at 只在测试里用来模拟时间。
// 同一个产品的排队发码一次只跑一个：并发的请求（轮询、现领、放码）都读同一个轮次，同时跑会一轮发出两个留码
const queueLocks = new Map<string, Promise<number>>()

export function serveQueue(env: Env, key: string, _waitUntil?: WaitUntil, at = now()): Promise<number> {
  const prev = queueLocks.get(key) ?? Promise.resolve(0)
  const run = prev.catch(() => 0).then(() => serveQueueNow(env, key, at))
  queueLocks.set(key, run)
  void run
    .finally(() => {
      if (queueLocks.get(key) === run) queueLocks.delete(key)
    })
    .catch(() => {})
  return run
}

async function serveQueueNow(env: Env, key: string, at: number) {
  await destroyExpiredCodes(env, at)
  await expireOffers(env, key, at)
  const qs = await getQueueSettings(env.DB)
  let offered = 0
  for (let round = 0; round < 20; round++) {
    const { results: queue } = await env.DB.prepare(
      `SELECT d.id, d.user_id FROM relay_deposits d
        WHERE d.product_key = ? AND d.queued = 1 AND d.status = 'paid'
          AND NOT EXISTS (SELECT 1 FROM relay_queue_offers o WHERE o.deposit_id = d.id AND o.status = 'offered')
        ORDER BY ${QUEUE_ORDER.replace(/(queue_order_at|paid_at)/g, 'd.$1')}, d.id LIMIT 5`,
    )
      .bind(key)
      .all<{ id: string; user_id: number }>()
    if (queue.length === 0) {
      const live = await env.DB.prepare(
        "SELECT 1 FROM relay_deposits WHERE product_key = ? AND queued = 1 AND status = 'paid' LIMIT 1",
      )
        .bind(key)
        .first()
      if (!live) await env.DB.prepare('UPDATE products SET queue_slot = 0 WHERE key = ? AND queue_slot <> 0').bind(key).run()
      break
    }
    const p = await env.DB.prepare(
      `SELECT p.queue_slot,
              MAX(COALESCE((SELECT MAX(x.claimed_at) FROM claims x WHERE x.product_key = p.key), 0),
                  COALESCE((SELECT MIN(c.created_at) FROM codes c
                             WHERE c.product_key = p.key AND c.status = 'available' AND ${FREE_USES} > 0), 0)) AS since
         FROM products p WHERE p.key = ? AND p.active = 1`,
    )
      .bind(key)
      .first<{ queue_slot: number; since: number }>()
    if (!p) break
    const lanes = await productLanes(env.DB, key)
    const stale = p.since > 0 && p.since < at - QUEUE_STALE_MS
    if (!queueTurn(p.queue_slot, lanes) && !stale) break
    // 用掉的轮次：正常轮到时扣「即时链条数」；只因为没人现领才给的，有多少扣多少
    const cost = Math.min(p.queue_slot, Math.max(1, lanes.instant))
    let done = false
    for (const q of queue) {
      // 排队期间已经领到这个产品了：退出排队，押金留着可以自己退
      const had = await env.DB.prepare(
        'SELECT 1 FROM claims WHERE user_id = ? AND product_key = ? AND void_at IS NULL',
      )
        .bind(q.user_id, key)
        .first()
      if (had) {
        await env.DB.prepare('UPDATE relay_deposits SET queued = 0, updated_at = ? WHERE id = ?').bind(at, q.id).run()
        done = true // 队伍变了，重新看一轮
        break
      }
      // 一条语句挑码并留下：和现领用同样的挑法（不能是自己的、没领过的、被领得少的分享者优先）
      const offer = await env.DB.prepare(
        `INSERT INTO relay_queue_offers (id, product_key, deposit_id, user_id, code_id, status, credit_cost, offered_at, expires_at, updated_at)
         SELECT ?1, c.product_key, ?2, ?3, c.id, 'offered', ?4, ?5, ?6, ?5
           FROM codes c JOIN products p ON p.key = c.product_key
          WHERE c.product_key = ?7 AND c.status = 'available' AND c.sharer_id <> ?3 AND p.active = 1
            AND (c.expires_at IS NULL OR c.expires_at > ?5)
            AND ${REMAINING} - (SELECT COUNT(*) FROM relay_queue_offers o
                                 WHERE o.code_id = c.id AND o.status = 'offered' AND o.expires_at > ?5) > 0
            AND NOT EXISTS (SELECT 1 FROM claims v WHERE v.user_id = ?3 AND v.code_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM relay_queue_offers w WHERE w.deposit_id = ?2 AND w.status = 'offered')
          ORDER BY CASE WHEN c.expires_at IS NOT NULL THEN 0 ELSE 1 END ASC,
                   CASE WHEN c.expires_at IS NOT NULL THEN CAST(c.expires_at / 3600000 AS INTEGER) ELSE 9223372036854775807 END ASC,
                   (SELECT COUNT(*) FROM claims s WHERE s.sharer_id = c.sharer_id AND s.product_key = c.product_key AND s.void_at IS NULL) ASC,
                   CASE WHEN COALESCE((SELECT MAX(s.claimed_at) FROM claims s WHERE s.sharer_id = c.sharer_id AND s.product_key = c.product_key AND s.void_at IS NULL), 0) >= ?5 - 600000 THEN 1 ELSE 0 END ASC,
                   random()
          LIMIT 1
         RETURNING id`,
      )
        .bind(crypto.randomUUID(), q.id, q.user_id, cost, at, at + qs.queue_offer_minutes * 60_000, key)
        .first<{ id: string }>()
        .catch(() => null) // 同一笔押金同时被留两个码时唯一索引会拦下，当作没留成
      if (offer) {
        await env.DB.prepare('UPDATE products SET queue_slot = MAX(queue_slot - ?, 0) WHERE key = ?').bind(cost, key).run()
        offered++
        done = true
        break
      }
    }
    if (!done) break // 池子里没有能留给排队的人的码
  }
  return offered
}

// 定时任务：每个有人排队的产品看一遍
export async function serveAllQueues(env: Env, at = now()) {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT product_key FROM relay_deposits WHERE queued = 1 AND status = 'paid'
     UNION SELECT DISTINCT product_key FROM relay_queue_offers WHERE status = 'offered'`,
  ).all<{ product_key: string }>()
  let served = 0
  for (const r of results) served += await serveQueue(env, r.product_key, undefined, at)
  return served
}

// 系统自动退一笔还没用上的押金（状态「已付」），退成功或失败都给本人记一条站内通知：为什么退、退多少、退到哪。
// 退款失败会自动重试，通知里显示的是押金当时的状态。押金状态已经变了（比如刚领了码）就不退也不通知。
async function autoRefund(env: Env, d: { id: string; user_id: number; product_key: string; amount_cents: number }, kind: string, at: number) {
  const r = await refundDeposit(env, d.id, ['paid'])
  if ('skipped' in r && r.skipped) return r
  await env.DB.prepare(
    `INSERT OR IGNORE INTO relay_notices (id, user_id, deposit_id, product_key, kind, amount_cents, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), d.user_id, d.id, d.product_key, kind, d.amount_cents, at)
    .run()
  return r
}

const ldcText = (cents: number) => (cents / 100).toFixed(2).replace(/\.?0+$/, '')

// 断链兜底，定时任务每次都跑（各种访问时也会顺手处理过期的留码）。重复跑结果一样。目标是没人看着也不会卡住：
//   1. 排到了超时没领 → 转给下一位（expireOffers）
//   2. 领了接力码超过 relay_return_hours 没放回自己的码 → 这条链判定断开：不再算进链数，比例自动重算，告警。
//      押金不动（还是「已用」，不会退），管理员可以在押金页没收；TA 之后放回码，链自动恢复。
//   3. 一个产品的接力链全断了（0 条）还有没用上的押金（排队的、付了准备现领的）→ 记下发现时间并通知管理员；
//      dead_chain_refund_minutes 内恢复了就撤掉；没恢复就把这些押金全部原路退回，每人一条站内通知，管理员只收到结果
//   4. 付了押金却一直没用上（不在排队、没领码，比如排到两次都没领被移出了队列）超过 idle_deposit_refund_hours → 自动退回并通知
//   5. 退款失败 → 自动重试（前 5 次每 30 分钟，之后每 6 小时，共 20 次）；失败 3 次起通知管理员
//   6. 退款中途断了（一直停在「退款中」）→ 告警，不自动重退
export async function runRelayHousekeeping(env: Env, at = now()) {
  const qs = await getQueueSettings(env.DB)
  const out = { expired: 0, broken: 0, dead_products: 0, dead_refunded: 0, idle_refunded: 0, refund_retried: 0, refund_alerts: 0 }
  const ldc = ldcConfigured(env)
  out.expired = await expireOffers(env, null, at)

  const { results: broken } = await env.DB.prepare(
    `UPDATE relay_deposits SET chain_broken_at = ?1
      WHERE status = 'used' AND relay_code_id IS NULL AND chain_broken_at IS NULL AND updated_at <= ?2
     RETURNING id, product_key, user_id`,
  )
    .bind(at, at - qs.relay_return_hours * 3600_000)
    .all<{ id: string; product_key: string; user_id: number }>()
  for (const b of broken) {
    const u = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(b.user_id).first<{ username: string }>()
    await raiseAlert(
      env.DB,
      'chain_broken',
      b.id,
      b.product_key,
      `${u?.username ?? '某用户'} 领了接力码超过 ${qs.relay_return_hours} 小时没放回自己的码，这条链算断了（押金未退，可在押金页没收）`,
      at,
    )
  }
  out.broken = broken.length
  // 断链的人后来放回了码：告警自动消掉
  await env.DB.prepare(
    `UPDATE relay_alerts SET resolved_at = ?1
      WHERE kind = 'chain_broken' AND resolved_at IS NULL
        AND ref_id IN (SELECT id FROM relay_deposits WHERE chain_broken_at IS NULL)`,
  )
    .bind(at)
    .run()

  // 3. 链全断
  type Dep = { id: string; user_id: number; product_key: string; amount_cents: number }
  const { results: unused } = await env.DB.prepare(
    `SELECT product_key, COUNT(*) AS n FROM relay_deposits
      WHERE status = 'paid' AND trade_no IS NOT NULL GROUP BY product_key`,
  ).all<{ product_key: string; n: number }>()
  const deadKeys = new Set<string>()
  for (const u of unused) {
    if ((await relayChainCount(env.DB, u.product_key)) > 0) continue
    deadKeys.add(u.product_key)
    out.dead_products++
    const p = await env.DB.prepare('SELECT name FROM products WHERE key = ?').bind(u.product_key).first<{ name: string }>()
    const name = p?.name ?? u.product_key
    await raiseAlert(
      env.DB,
      'chains_dead',
      u.product_key,
      u.product_key,
      ldc
        ? `${name} 的接力链全断了，还有 ${u.n} 笔押金没用上。${qs.dead_chain_refund_minutes} 分钟内没恢复会自动全部退回，不用处理`
        : `${name} 的接力链全断了，还有 ${u.n} 笔押金没用上。站点没接上 LINUX DO Credit，没法自动退款，接上后会自动退`,
      at,
    )
    if (!ldc) continue
    const a = await env.DB.prepare(
      "SELECT created_at FROM relay_alerts WHERE kind = 'chains_dead' AND ref_id = ? AND resolved_at IS NULL",
    )
      .bind(u.product_key)
      .first<{ created_at: number }>()
    if (!a || a.created_at > at - qs.dead_chain_refund_minutes * 60_000) continue
    const { results: deps } = await env.DB.prepare(
      `SELECT id, user_id, product_key, amount_cents FROM relay_deposits
        WHERE product_key = ? AND status = 'paid' AND trade_no IS NOT NULL`,
    )
      .bind(u.product_key)
      .all<Dep>()
    let ok = 0
    let failed = 0
    let cents = 0
    for (const d of deps) {
      const r = await autoRefund(env, d, 'chains_dead', at)
      if ('skipped' in r && r.skipped) continue
      cents += d.amount_cents
      if (r.ok) ok++
      else failed++
    }
    out.dead_refunded += ok + failed
    // 告警改成「已自动退款」的通知并关掉；这次没退成的走自动重试，一直失败另有告警
    await env.DB.prepare(
      "UPDATE relay_alerts SET detail = ?, resolved_at = ? WHERE kind = 'chains_dead' AND ref_id = ? AND resolved_at IS NULL",
    )
      .bind(
        `${name} 的接力链全断了，已自动给 ${ok + failed} 人退押金，共 ${ldcText(cents)} LDC，并发了站内通知${failed ? `（其中 ${failed} 笔这次没退成，会自动重试）` : ''}。不用处理`,
        at,
        u.product_key,
      )
      .run()
  }
  // 链恢复了（有人放回码或分享了新码）、或者押金都退完了：还没退款的告警撤掉，下次断了重新计时
  const { results: openDead } = await env.DB.prepare(
    "SELECT ref_id FROM relay_alerts WHERE kind = 'chains_dead' AND resolved_at IS NULL",
  ).all<{ ref_id: string }>()
  for (const a of openDead) {
    if (!deadKeys.has(a.ref_id)) {
      await env.DB.prepare("DELETE FROM relay_alerts WHERE kind = 'chains_dead' AND ref_id = ? AND resolved_at IS NULL")
        .bind(a.ref_id)
        .run()
    }
  }

  // 4. 付了押金一直没用上
  if (ldc) {
    const { results: idle } = await env.DB.prepare(
      `SELECT d.id, d.user_id, d.product_key, d.amount_cents FROM relay_deposits d
        WHERE d.status = 'paid' AND d.queued = 0 AND d.trade_no IS NOT NULL AND d.updated_at <= ?
          AND NOT EXISTS (SELECT 1 FROM relay_queue_offers o WHERE o.deposit_id = d.id AND o.status = 'offered')
        ORDER BY d.updated_at LIMIT 25`,
    )
      .bind(at - qs.idle_deposit_refund_hours * 3600_000)
      .all<Dep>()
    for (const d of idle) {
      const r = await autoRefund(env, d, 'idle', at)
      if (!('skipped' in r && r.skipped)) out.idle_refunded++
    }
  }

  // 5. 退款失败自动重试（已手动关闭的订单不再自动重试）
  if (ldc) {
    const { results: retry } = await env.DB.prepare(
      `SELECT id FROM relay_deposits
        WHERE status = 'refund_failed' AND closed_at IS NULL AND attempts < ?1
          AND updated_at <= CASE WHEN attempts < ?2 THEN ?3 ELSE ?4 END
        ORDER BY updated_at LIMIT 10`,
    )
      .bind(REFUND_RETRY_MAX, REFUND_RETRY_FAST, at - REFUND_RETRY_GAP_MS, at - REFUND_RETRY_SLOW_GAP_MS)
      .all<{ id: string }>()
    for (const r of retry) {
      await refundDeposit(env, r.id, ['refund_failed'])
      out.refund_retried++
    }
  }
  const { results: failing } = await env.DB.prepare(
    `SELECT d.id, d.product_key, d.attempts, d.error, u.username FROM relay_deposits d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'refund_failed' AND d.closed_at IS NULL AND d.attempts >= 3`,
  ).all<{ id: string; product_key: string; attempts: number; error: string | null; username: string }>()
  for (const f of failing) {
    await raiseAlert(
      env.DB,
      'refund_failed',
      f.id,
      f.product_key,
      `给 ${f.username} 退押金失败 ${f.attempts} 次：${f.error ?? '原因不明'}${
        f.attempts >= REFUND_RETRY_MAX
          ? '（已经重试了 ' + REFUND_RETRY_MAX + ' 次，不再自动重试，请到押金页手动退）'
          : '（会继续自动重试，不用处理）'
      }`,
      at,
    )
    out.refund_alerts++
  }
  await env.DB.prepare(
    `UPDATE relay_alerts SET resolved_at = ?1
      WHERE kind = 'refund_failed' AND resolved_at IS NULL
        AND ref_id IN (SELECT id FROM relay_deposits WHERE status <> 'refund_failed' OR closed_at IS NOT NULL)`,
  )
    .bind(at)
    .run()

  // 6. 退款中途断了
  const { results: stuck } = await env.DB.prepare(
    `SELECT d.id, d.product_key, d.trade_no, u.username FROM relay_deposits d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'refunding' AND d.closed_at IS NULL AND d.updated_at <= ?`,
  )
    .bind(at - REFUND_STUCK_MS)
    .all<{ id: string; product_key: string; trade_no: string | null; username: string }>()
  for (const r of stuck) {
    await raiseAlert(
      env.DB,
      'refund_stuck',
      r.id,
      r.product_key,
      `给 ${r.username} 退押金时中途断了，不知道 LINUX DO Credit 那边退没退（订单 ${r.trade_no ?? '?'}）。为了不重复退款没有自动重试，请到 LDC 后台核对这笔订单再处理`,
      at,
    )
  }
  await env.DB.prepare(
    `UPDATE relay_alerts SET resolved_at = ?1
      WHERE kind = 'refund_stuck' AND resolved_at IS NULL
        AND ref_id IN (SELECT id FROM relay_deposits WHERE status <> 'refunding' OR closed_at IS NOT NULL)`,
  )
    .bind(at)
    .run()
  return out
}

// 排队的人点「领取」留给 TA 的码
app.post('/queue-offers/:id/claim', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const t = now()
  await expireOffers(c.env, null, t)
  const o = await c.env.DB.prepare('SELECT * FROM relay_queue_offers WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; product_key: string; deposit_id: string; code_id: string; status: string; credit_cost: number; expires_at: number }>()
  if (!o) return fail(c, 404, 'not_found', '没有这个排队码')
  if (o.status === 'expired') return fail(c, 409, 'offer_expired', '超时没领，这个码已经转给下一位了')
  if (o.status !== 'offered') return fail(c, 409, 'offer_closed', '这个排队码已经领过或取消了')
  const dep = await c.env.DB.prepare('SELECT status FROM relay_deposits WHERE id = ?').bind(o.deposit_id).first<{ status: string }>()
  if (dep?.status !== 'paid') {
    // 押金已经在退或用掉了：这次留码作废
    await cancelOffers(c.env, 'deposit', o.deposit_id, waitUntilOf(c))
    return fail(c, 409, 'offer_closed', '这笔排队押金已经退回或用掉了，这个码不能再领')
  }
  const row = await grantCode(c.env, user.id, o.product_key, o.deposit_id, null, waitUntilOf(c), o.code_id)
  if (!row) {
    // 码刚被撤下或确认无效：取消这次留码，TA 还在队首，下一个轮到排队的码先给 TA
    await cancelOffers(c.env, 'deposit', o.deposit_id, waitUntilOf(c))
    return fail(c, 409, 'offer_gone', '这个码刚被撤下了。你还在队伍最前面，下一个码会先留给你')
  }
  await c.env.DB.prepare(
    "UPDATE relay_queue_offers SET status = 'claimed', claim_id = ?, updated_at = ? WHERE id = ? AND status = 'offered'",
  )
    .bind(row.id, t, o.id)
    .run()
  dropProductsCache(c)
  const qs = await getQueueSettings(c.env.DB)
  const info = await c.env.DB.prepare(
    `SELECT c.note, p.name AS product, p.mode, u.username AS sharer_username,
            COALESCE(pr.accept_tips, 0) AS sharer_accepts_tips
       FROM codes c JOIN products p ON p.key = c.product_key JOIN users u ON u.id = c.sharer_id
       LEFT JOIN user_prefs pr ON pr.user_id = u.id AND u.linuxdo_id > 0
      WHERE c.id = ?`,
  )
    .bind(row.code_id)
    .first<{ note: string | null; product: string; mode: Mode; sharer_username: string; sharer_accepts_tips: number }>()
  return c.json({
    claim: { id: row.id, code: row.code, claimed_at: row.claimed_at, redeem_by: row.redeem_by, ...info, queued: true },
    redeem_extra_minutes: qs.queue_redeem_extra_minutes,
  })
})

app.post('/claim', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req.json<{ product_key?: string }>().catch(() => null)
  const key = body?.product_key ?? ''
  if (!key) return fail(c, 400, 'bad_product', '缺少产品')
  // Exchange Trust：受限不能领，观察期每日上限减半；良好押金减半，优秀免押金
  const xt = await trustEffects(c.env.DB, user.id)
  if (!xt.can_claim) return fail(c, 403, 'trust_restricted', restrictedMessage(xt, 'claim'))
  const rules = withTrustDeposit(await productRules(c.env, key, user.trust_level), xt)
  if (user.trust_level < rules.minTrust) {
    return fail(c, 403, 'trust_level', `LinuxDO 信任等级达到 ${rules.minTrust} 级才能领这个产品`)
  }

  const t = now()
  // 弃用该产品邀请码后的 12 小时冷静期（仅限制同一产品，其他产品不受影响）
  const cool = await c.env.DB.prepare(
    `SELECT created_at FROM reports
      WHERE reporter_id = ? AND product_key = ? AND category = 'unwanted' AND created_at > ?
      ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(user.id, key, t - UNWANTED_COOLDOWN_MS)
    .first<{ created_at: number }>()
  if (cool) {
    const leftMs = Math.max(60_000, cool.created_at + UNWANTED_COOLDOWN_MS - t)
    const hrs = Math.floor(leftMs / (60 * 60 * 1000))
    const mins = Math.ceil((leftMs % (60 * 60 * 1000)) / 60_000)
    const leftText = hrs > 0 ? `${hrs} 小时 ${mins} 分钟` : `${mins} 分钟`
    return fail(
      c,
      429,
      'unwanted_cooldown',
      `你刚弃用了这个产品的邀请码，需冷静 12 小时后才能再次领取（还剩 ${leftText}），其他产品不受影响`,
    )
  }
  const maxClaims = scaledLimit(num(c.env.MAX_CLAIMS_PER_DAY, 5), xt)

  // 要接力的产品：先付押金。
  // 已经付过的押金单直接用，金额以下单时那张单上的为准：信用等级后来变了（押金减免变多或变少）也照样能领。
  const depositCents = rules.deposit
  let deposit: { id: string; amount_cents: number } | null = null
  if (rules.base !== null) {
    const claimed = await c.env.DB.prepare(
      'SELECT 1 FROM claims WHERE user_id = ? AND product_key = ? AND void_at IS NULL',
    )
      .bind(user.id, key)
      .first()
    if (claimed) return fail(c, 409, 'already_claimed', '这个产品你已经领过一个了')
    deposit = await c.env.DB.prepare(
      "SELECT id, amount_cents FROM relay_deposits WHERE user_id = ? AND product_key = ? AND status = 'paid' ORDER BY queued, paid_at LIMIT 1",
    )
      .bind(user.id, key)
      .first<{ id: string; amount_cents: number }>()
    // 没有已付的押金单：可能是付了钱但 LDC 回调没到，先按单号问一下 LDC 再说
    if (!deposit && (await reconcileUserDeposits(c.env, user.id, key, waitUntilOf(c)))) {
      deposit = await c.env.DB.prepare(
        "SELECT id, amount_cents FROM relay_deposits WHERE user_id = ? AND product_key = ? AND status = 'paid' ORDER BY queued, paid_at LIMIT 1",
      )
        .bind(user.id, key)
        .first<{ id: string; amount_cents: number }>()
    }
    if (!deposit && depositCents) {
      return fail(c, 402, 'deposit_required', `领这个产品要先付 ${cents(depositCents)} LDC 押金，放回你自己的码并被别人领走后退回`)
    }
  }

  // 强制有效期模式下，先销毁已过期的码，避免领到过期码
  await destroyExpiredCodes(c.env, t, waitUntilOf(c))
  // 有人排队时先看是不是轮到排队的人（按即时 : 排队的比例），轮到就把码留给 TA
  await serveQueue(c.env, key, waitUntilOf(c))
  const row = await grantCode(c.env, user.id, key, deposit?.id ?? null, maxClaims, waitUntilOf(c))
  if (row) {
    // 排队押金被现领用掉了：还留着给 TA 的码收回，给下一位
    if (deposit) await cancelOffers(c.env, 'deposit', deposit.id, waitUntilOf(c))
    // 现领成功：有人在排队就记一轮（加排队链的条数），轮次够了把下一个码留给排队的人
    const lanes = await productLanes(c.env.DB, key)
    await c.env.DB.prepare(
      `UPDATE products SET queue_slot = queue_slot + ?
        WHERE key = ? AND EXISTS (SELECT 1 FROM relay_deposits q WHERE q.product_key = products.key AND q.queued = 1 AND q.status = 'paid')`,
    )
      .bind(Math.max(1, lanes.queue), key)
      .run()
    await serveQueue(c.env, key, waitUntilOf(c))
    const info = await c.env.DB.prepare(
      `SELECT c.note, c.expires_at, p.name AS product, p.mode, c.max_uses AS code_uses, u.username AS sharer_username,
              COALESCE(pr.accept_tips, 0) AS sharer_accepts_tips
         FROM codes c JOIN products p ON p.key = c.product_key JOIN users u ON u.id = c.sharer_id
         LEFT JOIN user_prefs pr ON pr.user_id = u.id AND u.linuxdo_id > 0
        WHERE c.id = ?`,
    )
      .bind(row.code_id)
      .first<{ note: string | null; expires_at: number | null; product: string; mode: Mode; code_uses: number; sharer_username: string; sharer_accepts_tips: number }>()
    return c.json({
      claim: {
        id: row.id,
        code: row.code,
        claimed_at: row.claimed_at,
        // 建议在这个时间前完成兑换（只提醒，不强制）；null = 不提醒
        redeem_by: row.redeem_by,
        ...info,
        deposit_cents: deposit ? deposit.amount_cents : null,
      },
    })
  }

  // 没领到：查清原因告诉用户
  const product = await c.env.DB.prepare('SELECT 1 FROM products WHERE key = ? AND active = 1').bind(key).first()
  if (!product) return fail(c, 404, 'no_product', '这个产品不存在或已下架')
  const already = await c.env.DB.prepare(
    'SELECT 1 FROM claims WHERE user_id = ? AND product_key = ? AND void_at IS NULL',
  )
    .bind(user.id, key)
    .first()
  if (already) return fail(c, 409, 'already_claimed', '这个产品你已经领过一个了')
  const today = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM claims WHERE user_id = ? AND claimed_at > ?')
    .bind(user.id, t - DAY)
    .first<{ n: number }>()
  if ((today?.n ?? 0) >= maxClaims) {
    return fail(c, 429, 'claim_limit', `24 小时内最多领 ${maxClaims} 个`)
  }
  const onlyMine = await c.env.DB.prepare(
    "SELECT 1 FROM codes WHERE product_key = ? AND status = 'available' AND sharer_id = ?",
  )
    .bind(key, user.id)
    .first()
  if (onlyMine) return fail(c, 409, 'only_own', '池子里只剩你自己分享的码')
  return fail(c, 409, 'empty', '这个产品的码刚被领完了')
})

app.post('/claims/:id/thanks', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const r = await c.env.DB.prepare(
    'UPDATE claims SET thanked_at = ? WHERE id = ? AND user_id = ? AND thanked_at IS NULL',
  )
    .bind(now(), c.req.param('id'), user.id)
    .run()
  if (!r.meta.changes) return fail(c, 409, 'not_thankable', '已经感谢过了')
  return c.json({ ok: true })
})

// 领取人反馈码用不了：先扣下这个码还没发的奖励，等管理员处理
const REPORT_CATEGORIES = ['code_invalid', 'wrong_product', 'unwanted', 'personal_reason', 'other'] as const
type ReportCategory = (typeof REPORT_CATEGORIES)[number]
const UNWANTED_CREDIT_PENALTY = 5
const UNWANTED_COOLDOWN_MS = 12 * 60 * 60 * 1000

app.post('/claims/:id/report', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req.json<{ category?: unknown; reason?: string }>().catch(() => null)
  const rawCat = body?.category === undefined || body?.category === null || body?.category === '' ? 'code_invalid' : body.category
  if (typeof rawCat !== 'string' || !(REPORT_CATEGORIES as readonly string[]).includes(rawCat)) {
    return fail(c, 400, 'bad_category', '请选择有效的问题分类')
  }
  const category = rawCat as ReportCategory
  const reason = (body?.reason ?? '').trim().slice(0, LIMITS.reason) || null
  const claim = await c.env.DB.prepare('SELECT * FROM claims WHERE id = ? AND user_id = ? AND void_at IS NULL')
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; code_id: string; product_key: string; sharer_id: number }>()
  if (!claim) return fail(c, 404, 'not_found', '没有这条领取记录')
  const t = now()

  // 「不想要这个码了」：扣除领取人信用分，将该码重新放回号池，并匿名向分享者反馈此记录（不透露领取人用户名）
  if (category === 'unwanted') {
    const [paidLinked, depositLinked] = await Promise.all([
      c.env.DB.prepare('SELECT 1 FROM paid_orders WHERE claim_id = ? LIMIT 1').bind(claim.id).first(),
      c.env.DB.prepare("SELECT 1 FROM relay_deposits WHERE claim_id = ? AND status IN ('used', 'refund_due') LIMIT 1").bind(claim.id).first(),
    ])
    if (paidLinked) {
      return fail(c, 409, 'paid_claim_not_returnable', '付费直付购买的邀请码不支持「不想要退回号池」，如有问题请通过站内反馈联系管理员')
    }
    if (depositLinked) {
      return fail(c, 409, 'relay_claim_not_returnable', '该邀请码关联了进行中的接力押金，不能直接退回号池；若无法继续接力请在「我的 → 押金」中提交断链退款申诉')
    }
    const r = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO reports (id, claim_id, code_id, product_key, reporter_id, sharer_id, category, reason, status, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, 'unwanted', ?, 'confirmed', ?, ?)`,
    )
      .bind(crypto.randomUUID(), claim.id, claim.code_id, claim.product_key, user.id, claim.sharer_id, reason, t, t)
      .run()
    if (!r.meta.changes) return fail(c, 409, 'already_reported', '这个码你已经报告过问题了')

    const prodInfo = await c.env.DB.prepare('SELECT name, created_by FROM products WHERE key = ?')
      .bind(claim.product_key)
      .first<{ name: string; created_by: number }>()
    const prodName = prodInfo?.name ?? claim.product_key
    // 使用产品创建者（管理员）或分享者自身作为系统通知发送方，绝不暴露领取人身份
    const systemSenderId = prodInfo?.created_by ?? claim.sharer_id
    const noticeText = `【系统提醒：邀请码已重新放回号池】\n你分享的「${prodName}」邀请码因有匿名领取人选择「不想要这个码了」，系统已扣除对方 ${UNWANTED_CREDIT_PENALTY} 点信用分，并将该码重新放回号池。${reason ? `\n对方补充说明：${reason}` : ''}\n提示：该码曾展示给该领取人，若你担心泄露风险，可随时在「我的 → 我分享的」里撤回。`

    await c.env.DB.batch([
      // 补回 1 次可用次数并将码重新置为 available（因为 claims 表保留已作废记录用于外键与审计）
      c.env.DB.prepare(
        "UPDATE codes SET status = 'available', max_uses = max_uses + 1 WHERE id = ? AND status <> 'withdrawn'",
      ).bind(claim.code_id),
      c.env.DB.prepare('UPDATE claims SET void_at = ? WHERE id = ? AND void_at IS NULL').bind(t, claim.id),
      c.env.DB.prepare("UPDATE payouts SET status = 'canceled', updated_at = ? WHERE claim_id = ? AND status IN ('pending', 'held')").bind(t, claim.id),
      c.env.DB.prepare(
        `UPDATE users
            SET xt_adjust = MAX(-100, COALESCE(xt_adjust, 0) - ?1),
                xt_note = ?2,
                xt_adjusted_at = ?3
          WHERE id = ?4`,
      ).bind(UNWANTED_CREDIT_PENALTY, `弃用已领取的邀请码自动扣 ${UNWANTED_CREDIT_PENALTY} 分`, t, user.id),
      c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      ).bind(crypto.randomUUID(), systemSenderId, claim.sharer_id, noticeText.slice(0, 1000), t),
    ])
    await computeTrust(c.env.DB, user.id, t)
    await serveQueue(c.env, claim.product_key, waitUntilOf(c))
    dispatchUserNotify(c.env.DB, claim.sharer_id, '邀请码已重新放回号池', noticeText, waitUntilOf(c))
    return c.json({
      ok: true,
      returned_to_pool: true,
      credit_deducted: UNWANTED_CREDIT_PENALTY,
      cooldown_until: t + UNWANTED_COOLDOWN_MS,
    })
  }

  const r = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO reports (id, claim_id, code_id, product_key, reporter_id, sharer_id, category, reason, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
  )
    .bind(crypto.randomUUID(), claim.id, claim.code_id, claim.product_key, user.id, claim.sharer_id, category, reason, t)
    .run()
  if (!r.meta.changes) return fail(c, 409, 'already_reported', '这个码你已经报告过问题了')
  // 只有「码不可用」才暂扣分享者奖励，由管理员断夺此码最终去向
  if (category === 'code_invalid') {
    await c.env.DB.prepare(
      "UPDATE payouts SET status = 'held', updated_at = ? WHERE code_id = ? AND status IN ('pending', 'failed')",
    )
      .bind(t, claim.code_id)
      .run()
  }
  return c.json({ ok: true, returned_to_pool: false, credit_deducted: 0 })
})

// 确认一个码无效（管理员确认，或领取人自己退还的一次性码）：
// 领到它的人押金回到「已付」、领取作废；拿它接力的人要重新放回；码作废，没发的奖励取消。
function invalidateCode(db: D1Database, codeId: string, t: number, by: number | null) {
  return [
    db
      .prepare(
        // 领到假码的人押金回到「已付」，并排到排队的最前面：下一个轮到排队的码先给 TA（池子里有码也可以直接领）
        `UPDATE relay_deposits SET status = 'paid', claim_id = NULL, relay_code_id = NULL,
                queued = 1, queue_order_at = 0, queue_misses = 0, chain_broken_at = NULL, updated_at = ?1
          WHERE status = 'used'
            AND claim_id IN (SELECT claim_id FROM reports WHERE code_id = ?2 AND status = 'open')`,
      )
      .bind(t, codeId),
    db
      .prepare(
        `UPDATE relay_deposits SET status = 'used', relay_code_id = NULL, refund_due_at = NULL, updated_at = ?
          WHERE relay_code_id = ? AND status IN ('used', 'refund_due')`,
      )
      .bind(t, codeId),
    db
      .prepare(
        `UPDATE claims SET void_at = ?1
          WHERE void_at IS NULL
            AND id IN (SELECT claim_id FROM reports WHERE code_id = ?2 AND status = 'open')`,
      )
      .bind(t, codeId),
    db
      .prepare(
        "UPDATE reports SET status = 'confirmed', resolved_at = ?, resolved_by = ? WHERE code_id = ? AND status = 'open'",
      )
      .bind(t, by, codeId),
    db
      .prepare(
        "UPDATE codes SET status = 'withdrawn', code = NULL, invalid_at = ? WHERE id = ? AND status <> 'withdrawn'",
      )
      .bind(t, codeId),
    db
      .prepare(
        "UPDATE payouts SET status = 'canceled', updated_at = ? WHERE code_id = ? AND status IN ('pending', 'held', 'failed')",
      )
      .bind(t, codeId),
  ]
}

// 领到的码用不了，领取人可以自己退还：领到后 24 小时内，30 天内最多 3 次。
const RETURN_WINDOW_MS = 24 * 60 * 60 * 1000
const RETURNS_PER_30_DAYS = 3

app.post('/claims/:id/return', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req.json<{ reason?: string }>().catch(() => null)
  const reason = (body?.reason ?? '').trim().slice(0, LIMITS.reason) || null
  const db = c.env.DB
  const claim = await db
    .prepare(
      `SELECT x.id, x.code_id, x.product_key, x.sharer_id, x.claimed_at, p.mode
         FROM claims x JOIN products p ON p.key = x.product_key
        WHERE x.id = ? AND x.user_id = ? AND x.void_at IS NULL`,
    )
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; code_id: string; product_key: string; sharer_id: number; claimed_at: number; mode: Mode }>()
  if (!claim) return fail(c, 404, 'not_found', '没有这条领取记录，或已经退还过了')
  const t = now()
  if (claim.claimed_at < t - RETURN_WINDOW_MS) {
    return fail(c, 409, 'return_expired', '领到超过 24 小时了，不能自己退还；可以点「码用不了？」反馈给管理员')
  }
  const prior = await db
    .prepare('SELECT status FROM reports WHERE claim_id = ?')
    .bind(claim.id)
    .first<{ status: string }>()
  if (prior && prior.status !== 'open') {
    return fail(c, 409, 'already_reviewed', '管理员已经处理过这个码的反馈，不能再退还')
  }
  const used = await db
    .prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND self_return = 1 AND created_at > ?')
    .bind(user.id, t - 30 * DAY)
    .first<{ n: number }>()
  if ((used?.n ?? 0) >= RETURNS_PER_30_DAYS) {
    return fail(c, 429, 'return_limit', `30 天内最多自己退还 ${RETURNS_PER_30_DAYS} 次，这次请点「码用不了？」反馈给管理员`)
  }
  if (prior) {
    await db
      .prepare('UPDATE reports SET self_return = 1, created_at = ?, reason = COALESCE(?, reason) WHERE claim_id = ?')
      .bind(t, reason, claim.id)
      .run()
  } else {
    await db
      .prepare(
        `INSERT INTO reports (id, claim_id, code_id, product_key, reporter_id, sharer_id, reason, status, created_at, self_return)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, 1)`,
      )
      .bind(crypto.randomUUID(), claim.id, claim.code_id, claim.product_key, user.id, claim.sharer_id, reason, t)
      .run()
  }
  if (claim.mode === 'single') {
    // 一次性码：直接作废，不会再发给别人
    await db.batch(invalidateCode(db, claim.code_id, t, null))
    await cancelOffers(c.env, 'code', claim.code_id, waitUntilOf(c))
  } else {
    // 多人可用码：只作废我这次领取，码本身留给管理员判断；码上没发的奖励先扣下
    await db.batch([
      db
        .prepare(
          "UPDATE relay_deposits SET status = 'paid', claim_id = NULL, relay_code_id = NULL, updated_at = ? WHERE claim_id = ? AND status = 'used'",
        )
        .bind(t, claim.id),
      db.prepare('UPDATE claims SET void_at = ? WHERE id = ? AND void_at IS NULL').bind(t, claim.id),
      db
        .prepare("UPDATE payouts SET status = 'held', updated_at = ? WHERE code_id = ? AND status IN ('pending', 'failed')")
        .bind(t, claim.code_id),
    ])
  }
  return c.json({ ok: true, invalidated: claim.mode === 'single' })
})

// ---------- 申请新产品 ----------

const REQUEST_COLUMNS = `r.id, r.name, r.product_key, r.mode, r.max_uses, r.description, r.status, r.admin_note,
            r.created_at, r.resolved_at`

app.post('/product-requests', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req
    .json<{ name?: unknown; mode?: unknown; max_uses?: unknown; description?: unknown }>()
    .catch(() => null)
  const name = typeof body?.name === 'string' ? body.name.normalize('NFKC').trim().replace(/\s+/g, ' ') : ''
  if (!name || name.length > LIMITS.productName) {
    return fail(c, 400, 'bad_name', `产品名需要 1 到 ${LIMITS.productName} 个字`)
  }
  const mode = body?.mode === 'multi' ? 'multi' : 'single'
  let maxUses: number | null = null
  if (mode === 'multi' && body?.max_uses !== undefined && body?.max_uses !== null && body?.max_uses !== '') {
    maxUses = intIn(body.max_uses, 1, LIMITS.maxUses)
    if (maxUses === null) return fail(c, 400, 'bad_max_uses', `每个码可用次数需要 1 到 ${LIMITS.maxUses}`)
  }
  const description =
    typeof body?.description === 'string' && body.description.trim()
      ? body.description.trim().slice(0, LIMITS.description)
      : null
  const key = productKey(name)

  const existing = await c.env.DB.prepare('SELECT name, active FROM products WHERE key = ?')
    .bind(key)
    .first<{ name: string; active: number }>()
  if (existing?.active) return fail(c, 409, 'exists', `广场上已经有 ${existing.name} 了，直接去分享吧`)

  const mine = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM product_requests WHERE user_id = ? AND status = 'pending'",
  )
    .bind(user.id)
    .first<{ n: number }>()
  if ((mine?.n ?? 0) >= LIMITS.pendingRequests) {
    return fail(c, 429, 'too_many_requests', `你已经有 ${LIMITS.pendingRequests} 个申请在等审核，等管理员处理后再申请`)
  }

  const id = crypto.randomUUID()
  const r = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO product_requests (id, user_id, name, product_key, mode, max_uses, description, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  )
    .bind(id, user.id, name, key, mode, maxUses, description, now())
    .run()
  if (!r.meta.changes) return fail(c, 409, 'already_requested', `已经有人申请了 ${name}，正在等管理员审核`)
  return c.json({ id })
})

app.get('/my/product-requests', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const { results } = await c.env.DB.prepare(
    `SELECT ${REQUEST_COLUMNS} FROM product_requests r WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100`,
  )
    .bind(user.id)
    .all()
  return c.json({ requests: results })
})

app.delete('/product-requests/:id', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const r = await c.env.DB.prepare(
    "UPDATE product_requests SET status = 'canceled', resolved_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
  )
    .bind(now(), c.req.param('id'), user.id)
    .run()
  if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这条待审核的申请')
  return c.json({ ok: true })
})

// ---------- 我的 ----------

const CODE_COLUMNS = `c.id, c.product_key, p.name AS product, p.mode, c.code, c.note, c.status, c.created_at,
            c.expires_at, c.max_uses, p.max_uses AS product_max_uses,
            (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id) AS used,
            (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id AND x.thanked_at IS NOT NULL) AS thanks,
            (SELECT COUNT(*) FROM reports r WHERE r.code_id = c.id AND r.status = 'open') AS reports_open,
            (SELECT COUNT(*) FROM reports r WHERE r.code_id = c.id AND r.category = 'unwanted') AS unwanted_returns`

app.get('/my/shared', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const { results: codes } = await c.env.DB.prepare(
    `SELECT c.id, c.product_key, p.name AS product, p.mode,
            COALESCE(c.code, (SELECT x.code FROM claims x WHERE x.code_id = c.id ORDER BY x.claimed_at DESC LIMIT 1)) AS code,
            c.note, c.status, c.created_at, c.expires_at, c.invalid_at, c.max_uses, p.max_uses AS product_max_uses,
            (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id) AS used,
            (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id AND x.thanked_at IS NOT NULL) AS thanks,
            (SELECT COUNT(*) FROM reports r WHERE r.code_id = c.id AND r.status = 'open') AS reports_open,
            (SELECT COUNT(*) FROM reports r WHERE r.code_id = c.id AND r.category = 'unwanted') AS unwanted_returns,
            EXISTS (SELECT 1 FROM tickets t WHERE t.kind = 'appeal' AND t.user_id = c.sharer_id AND t.product_key = c.product_key AND t.ref_hash = c.code_hash AND t.status = 'open') AS appeal_pending
       FROM codes c JOIN products p ON p.key = c.product_key
      WHERE c.sharer_id = ? AND (c.status <> 'withdrawn' OR c.invalid_at IS NOT NULL)
      ORDER BY c.created_at DESC
      LIMIT 500`,
  )
    .bind(user.id)
    .all()
  const { results: claimers } = await c.env.DB.prepare(
    `SELECT x.id, x.code_id, x.claimed_at, x.thanked_at, u.username, u.avatar_url
       FROM claims x JOIN users u ON u.id = x.user_id
      WHERE x.sharer_id = ?
      ORDER BY x.claimed_at DESC
      LIMIT 2000`,
  )
    .bind(user.id)
    .all()
  const summary = await c.env.DB.prepare(
    `SELECT (SELECT COALESCE(SUM(${REMAINING}), 0) FROM codes c
              WHERE c.sharer_id = ?1 AND c.status = 'available') AS available,
            (SELECT COUNT(*) FROM claims WHERE sharer_id = ?1) AS claimed,
            (SELECT COUNT(*) FROM claims WHERE sharer_id = ?1 AND thanked_at IS NOT NULL) AS thanks,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts WHERE sharer_id = ?1 AND status = 'sent') AS rewarded_cents,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts
              WHERE sharer_id = ?1 AND status IN ('pending', 'held', 'sending', 'failed')) AS pending_cents`,
  )
    .bind(user.id)
    .first()
  const { results: payouts } = await c.env.DB.prepare(
    `SELECT y.id, y.kind, y.code_id, p.name AS product, y.amount_cents, y.status, y.due_at, y.created_at, y.sent_at
       FROM payouts y JOIN products p ON p.key = y.product_key
      WHERE y.sharer_id = ?
      ORDER BY y.created_at DESC
      LIMIT 200`,
  )
    .bind(user.id)
    .all()
  return c.json({ codes, claimers, summary, payouts })
})

app.get('/my/claimed', async (c) => {
  const user = requireUser(c)
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const { results } = await c.env.DB.prepare(
    `SELECT x.id, x.product_key, p.name AS product, p.mode, x.code, c.note, c.expires_at, x.claimed_at, x.redeem_by, x.thanked_at, x.void_at,
            u.username AS sharer_username, u.avatar_url AS sharer_avatar,
            COALESCE(pr.accept_tips, 0) AS sharer_accepts_tips,
            r.status AS report_status, r.resolution AS report_resolution, r.self_return AS self_returned,
            d.id AS deposit_id, d.status AS deposit_status, d.amount_cents AS deposit_cents,
            d.relay_code_id IS NOT NULL AS relayed, d.refund_due_at
       FROM claims x
       JOIN products p ON p.key = x.product_key
       JOIN codes c ON c.id = x.code_id
       JOIN users u ON u.id = x.sharer_id
       LEFT JOIN user_prefs pr ON pr.user_id = u.id AND u.linuxdo_id > 0
       LEFT JOIN reports r ON r.claim_id = x.id
       LEFT JOIN relay_deposits d ON d.claim_id = x.id
      WHERE x.user_id = ?
      ORDER BY x.claimed_at DESC
      LIMIT 500`,
  )
    .bind(user.id)
    .all()
  return c.json({ claims: results })
})

// ---------- 管理员 ----------

const admin = new Hono<AppEnv>()

function describeAdminAction(method: string, path: string): string {
  const p = path.replace(/^\/api(?:\/v1)?\/admin/, '')
  if (p.startsWith('/products') && method === 'POST') return '新建产品'
  if (p.startsWith('/products') && method === 'PATCH') return '修改产品设置'
  if (p.startsWith('/products') && method === 'DELETE') return '删除已下架产品'
  if (p.includes('/product-requests/') && p.endsWith('/approve')) return '通过产品申请'
  if (p.includes('/product-requests/') && p.endsWith('/reject')) return '拒绝产品申请'
  if (p.includes('/reports/')) return '处理问题/无效反馈'
  if (p.includes('/appeals/') && p.endsWith('/approve')) return '通过二次分享申诉'
  if (p.includes('/appeals/') && p.endsWith('/reject')) return '驳回二次分享申诉'
  if (p.includes('/feedback/') && p.endsWith('/resolve')) return '处理网站反馈'
  if (p === '/messages' && method === 'POST') return '发送管理员站内私信'
  if (p.includes('/messages/') && p.endsWith('/handle')) return '处理用户私信回复'
  if (p.startsWith('/changelogs') && method === 'POST') return '发布更新日志或公告'
  if (p.startsWith('/changelogs') && method === 'PATCH') return '修改更新日志或公告'
  if (p.startsWith('/changelogs') && method === 'DELETE') return '删除更新日志或公告'
  if (p.includes('/relay-queue/alerts/')) return '处理接力告警'
  if (p.includes('/deposits/') && p.endsWith('/close')) return '关闭 LDC 押金订单'
  if (p.includes('/stakes/') && p.endsWith('/close')) return '关闭 LDC 信用押金订单'
  if (p.includes('/tips/') && p.endsWith('/close')) return '关闭 LDC 打赏订单'
  if (p.startsWith('/deposits')) return '操作押金管理'
  if (p.startsWith('/payouts')) return '操作奖励发放'
  if (p.startsWith('/trust')) return '操作信用管理'
  if (p.startsWith('/settings')) return '修改全站设置'
  if (p.startsWith('/credentials')) return '修改系统凭证'
  if (p.startsWith('/codes')) return '管理邀请码'
  if (p.startsWith('/cluster')) return '管理分布式运行节点'
  return `${method} ${p}`
}

admin.use('*', async (c, next) => {
  const u = c.get('user')
  if (!u) return fail(c, 401, 'login_required', '请先登录')
  if (!u.is_admin) return fail(c, 403, 'not_admin', '只有管理员能用')
  await next()
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const path = new URL(c.req.url).pathname
    const action = describeAdminAction(c.req.method, path)
    const write = c.env.DB.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, method, path, action, detail, status_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(crypto.randomUUID(), u.id, c.req.method, path, action, null, c.res.status, now())
      .run()
      .catch(() => {})
    const wait = waitUntilOf(c)
    if (wait) wait(write)
    else await write
  }
})

// 后台标签上的数字：只数个数，不拉列表
admin.get('/summary', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM reports WHERE status = 'open') AS open_reports,
            (SELECT COUNT(*) FROM product_requests WHERE status = 'pending') AS pending_requests,
            (SELECT COUNT(*) FROM tickets WHERE kind = 'appeal' AND status = 'open') AS pending_appeals,
            (SELECT COUNT(*) FROM tickets WHERE kind = 'feedback' AND status = 'open') AS open_feedback,
            (SELECT COUNT(*) FROM user_messages WHERE reply_content IS NOT NULL AND reply_handled_at IS NULL) AS unread_replies,
            (SELECT COUNT(*) FROM relay_alerts WHERE resolved_at IS NULL) AS open_relay_alerts,
            (SELECT COUNT(*) FROM reports WHERE status = 'open' AND in_progress_at IS NOT NULL) +
            (SELECT COUNT(*) FROM tickets WHERE status = 'open' AND in_progress_at IS NOT NULL) AS in_progress_issues`,
  ).first<{
    open_reports: number
    pending_requests: number
    pending_appeals: number
    open_feedback: number
    unread_replies: number
    open_relay_alerts: number
    in_progress_issues: number
  }>()
  const open_reports = r?.open_reports ?? 0
  const pending_requests = r?.pending_requests ?? 0
  const pending_appeals = r?.pending_appeals ?? 0
  const open_feedback = r?.open_feedback ?? 0
  const unread_replies = r?.unread_replies ?? 0
  const open_relay_alerts = r?.open_relay_alerts ?? 0
  const in_progress_issues = r?.in_progress_issues ?? 0
  const total_issues = open_reports + pending_appeals + open_feedback + unread_replies + open_relay_alerts
  return c.json({
    open_reports,
    pending_requests,
    pending_appeals,
    open_feedback,
    unread_replies,
    open_relay_alerts,
    in_progress_issues,
    total_issues,
  })
})

// 凭证：只返回设没设、来源和更新时间，不返回值
admin.get('/credentials', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT key, updated_at FROM credentials').all<{ key: string; updated_at: number }>()
  const stored = new Map(results.map((r) => [r.key, r.updated_at]))
  // c.env 已经合并过数据库里的值，这里要看的是原始环境变量有没有
  const raw = rawEnvOf(c)
  return c.json({
    credentials: CREDENTIAL_KEYS.map((key) => ({
      key,
      source: stored.has(key) ? 'admin' : raw[key] ? 'env' : null,
      updated_at: stored.get(key) ?? null,
    })),
  })
})

admin.put('/credentials/:key', async (c) => {
  const key = c.req.param('key') as CredentialKey
  if (!CREDENTIAL_KEYS.includes(key)) return fail(c, 404, 'not_found', '没有这个凭证')
  const body = await c.req.json<{ value?: unknown }>().catch(() => ({}) as { value?: unknown })
  const value = typeof body.value === 'string' ? body.value.trim() : ''
  if (!value) return fail(c, 400, 'empty', '值不能为空')
  if (value.length > 500 || /\s/.test(value)) return fail(c, 400, 'bad_value', '值里不能有空格或换行，长度不超过 500')
  await c.env.DB.prepare(
    `INSERT INTO credentials (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  )
    .bind(key, value, now(), c.get('user')!.id)
    .run()
  credentialCache = null
  return c.json({ ok: true })
})

admin.delete('/credentials/:key', async (c) => {
  const key = c.req.param('key') as CredentialKey
  if (!CREDENTIAL_KEYS.includes(key)) return fail(c, 404, 'not_found', '没有这个凭证')
  await c.env.DB.prepare('DELETE FROM credentials WHERE key = ?').bind(key).run()
  credentialCache = null
  return c.json({ ok: true })
})

admin.get('/products', async (c) => {
  // lite=1：只要产品名（邀请码栏的筛选下拉框用），不算码数、领取数这些统计
  if (c.req.query('lite') === '1') {
    const { results } = await c.env.DB.prepare(
      'SELECT key, name, mode, active FROM products ORDER BY active DESC, created_at DESC',
    ).all()
    return c.json({ products: results })
  }
  const { results } = await c.env.DB.prepare(
    `SELECT p.key, p.name, p.mode, p.max_uses, p.max_codes_per_user, p.code_pattern, p.description,
            p.active, p.created_at, p.share_reward_cents, p.claim_reward_cents, p.relay_required,
            p.deposit_cents, p.min_trust_level, p.deposit_tiers, p.redeem_window_minutes, p.code_format,
            p.expiry_mode, p.expiry_duration_hours, p.paid_price_cents, p.price_adjust_allowed, p.price_adjust_min_cents, p.price_adjust_max_cents, p.login_required,
            (SELECT COUNT(*) FROM codes c WHERE c.product_key = p.key AND c.status <> 'withdrawn') AS codes,
            (SELECT COALESCE(SUM(${REMAINING}), 0) FROM codes c
              WHERE c.product_key = p.key AND c.status = 'available') AS available,
            (SELECT COUNT(*) FROM claims x WHERE x.product_key = p.key) AS claimed,
            (SELECT COUNT(DISTINCT c.sharer_id) FROM codes c
              WHERE c.product_key = p.key AND c.status <> 'withdrawn') AS sharers
       FROM products p
      ORDER BY p.active DESC, p.created_at DESC`,
  ).all<{ deposit_tiers: string | null; code_format: string | null; code_pattern: string | null }>()
  return c.json({
    products: results.map((p) => {
      const fmt = storedFormat(p.code_format)
      return {
        ...p,
        deposit_tiers: parseTiers(p.deposit_tiers) ?? [],
        code_format: fmt,
        format_hint: formatHint(fmt),
        // 只有旧正则、还没设选项：能自动看懂的给出对应选项，页面上预先填好，管理员保存后生效
        format_from_pattern: fmt ? null : formatFromPattern(p.code_pattern),
      }
    }),
  })
})

admin.post('/products', async (c) => {
  const body = await c.req.json<ProductInput>().catch(() => ({}) as ProductInput)
  const checked = checkProduct(body)
  if ('error' in checked) return fail(c, 400, checked.error, checked.message)
  const v = checked.value
  const key = productKey(v.name)
  const t = now()
  const r = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO products
       (key, name, created_by, created_at, updated_at, mode, max_uses, max_codes_per_user, code_pattern, description,
        share_reward_cents, claim_reward_cents, relay_required, deposit_cents, min_trust_level, deposit_tiers,
        redeem_window_minutes, code_format, expiry_mode, expiry_duration_hours, paid_price_cents, price_adjust_allowed, price_adjust_min_cents, price_adjust_max_cents, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  )
    .bind(
      key,
      v.name,
      c.get('user')!.id,
      t,
      t,
      v.mode,
      v.max_uses,
      v.max_codes_per_user,
      v.code_pattern,
      v.description,
      v.share_reward_cents,
      v.claim_reward_cents,
      v.relay_required,
      v.deposit_cents,
      v.min_trust_level,
      v.deposit_tiers,
      v.redeem_window_minutes,
      v.code_format,
      v.expiry_mode,
      v.expiry_duration_hours,
      v.paid_price_cents,
      v.price_adjust_allowed,
      v.price_adjust_min_cents,
      v.price_adjust_max_cents,
    )
    .run()
  if (!r.meta.changes) return fail(c, 409, 'exists', `已经有 ${v.name} 这个产品了`)
  if (body.login_required !== undefined) {
    await c.env.DB.prepare('UPDATE products SET login_required = ? WHERE key = ?')
      .bind(body.login_required ? 1 : 0, key)
      .run()
  }
  return c.json({ key })
})

admin.patch('/products/:key', async (c) => {
  const key = c.req.param('key')
  const cur = await c.env.DB.prepare('SELECT * FROM products WHERE key = ?').bind(key).first<ProductRow>()
  if (!cur) return fail(c, 404, 'no_product', '没有这个产品')
  const body = await c.req.json<ProductInput>().catch(() => ({}) as ProductInput)
  const merged: ProductInput = { ...cur, ...body }
  const checked = checkProduct(merged)
  if ('error' in checked) return fail(c, 400, checked.error, checked.message)
  const v = checked.value
  if (v.mode !== cur.mode) {
    const used = await c.env.DB.prepare(
      "SELECT 1 FROM codes WHERE product_key = ? AND status <> 'withdrawn' LIMIT 1",
    )
      .bind(key)
      .first()
    if (used) return fail(c, 409, 'mode_locked', '这个产品已经有人分享了码，不能再改模式')
  }
  const active = body.active === undefined ? cur.active : body.active ? 1 : 0
  const loginRequired =
    body.login_required === undefined ? (cur as { login_required?: number }).login_required ?? 0 : body.login_required ? 1 : 0
  await c.env.DB.prepare(
    `UPDATE products SET name = ?, mode = ?, max_uses = ?, max_codes_per_user = ?, code_pattern = ?,
            description = ?, share_reward_cents = ?, claim_reward_cents = ?, relay_required = ?, deposit_cents = ?,
            min_trust_level = ?, deposit_tiers = ?, redeem_window_minutes = ?, code_format = ?, expiry_mode = ?, expiry_duration_hours = ?,
            paid_price_cents = ?, price_adjust_allowed = ?, price_adjust_min_cents = ?, price_adjust_max_cents = ?,
            active = ?, login_required = ?, updated_at = ?
      WHERE key = ?`,
  )
    .bind(
      v.name,
      v.mode,
      v.max_uses,
      v.max_codes_per_user,
      v.code_pattern,
      v.description,
      v.share_reward_cents,
      v.claim_reward_cents,
      v.relay_required,
      v.deposit_cents,
      v.min_trust_level,
      v.deposit_tiers,
      v.redeem_window_minutes,
      v.code_format,
      v.expiry_mode,
      v.expiry_duration_hours,
      v.paid_price_cents,
      v.price_adjust_allowed,
      v.price_adjust_min_cents,
      v.price_adjust_max_cents,
      active,
      loginRequired,
      now(),
      key,
    )
    .run()
  return c.json({ ok: true })
})

// 删除已下架的产品（仅允许删除已下架且无进行中押金/待发奖励的产品）
admin.delete('/products/:key', async (c) => {
  const key = c.req.param('key')
  const cur = await c.env.DB.prepare('SELECT key, name, active FROM products WHERE key = ?')
    .bind(key)
    .first<{ key: string; name: string; active: number }>()
  if (!cur) return fail(c, 404, 'no_product', '没有这个产品')
  if (cur.active) return fail(c, 409, 'product_active', '请先下架这个产品，再执行删除')

  const [activeDep, activePay, activePaidOrder] = await Promise.all([
    c.env.DB.prepare(
      "SELECT 1 FROM relay_deposits WHERE product_key = ? AND closed_at IS NULL AND status IN ('pending', 'paid', 'used', 'refund_due', 'refunding', 'refund_failed') LIMIT 1",
    )
      .bind(key)
      .first(),
    c.env.DB.prepare(
      "SELECT 1 FROM payouts WHERE product_key = ? AND status IN ('pending', 'held', 'sending', 'failed') LIMIT 1",
    )
      .bind(key)
      .first(),
    c.env.DB.prepare(
      "SELECT 1 FROM paid_orders WHERE product_key = ? AND status IN ('pending_payment', 'buyer_paid', 'disputed') LIMIT 1",
    )
      .bind(key)
      .first(),
  ])
  if (activeDep || activePay || activePaidOrder) {
    return fail(c, 409, 'has_active_funds', '这个产品还有未结清的押金、待发奖励或进行中的付费直付订单，请先处理完毕后再删除')
  }

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE tips SET product_key = NULL, claim_id = NULL WHERE product_key = ?').bind(key),
    c.env.DB.prepare('UPDATE product_requests SET product_key = NULL WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM trust_reviews WHERE report_id IN (SELECT id FROM reports WHERE product_key = ?)').bind(key),
    c.env.DB.prepare('DELETE FROM reports WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM relay_queue_offers WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM relay_queue_config WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM tickets WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM relay_alerts WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM payouts WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM paid_orders WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM relay_notices WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM relay_deposits WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM claims WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM codes WHERE product_key = ?').bind(key),
    c.env.DB.prepare('DELETE FROM products WHERE key = ? AND active = 0').bind(key),
  ])
  return c.json({ ok: true })
})

admin.get('/codes', async (c) => {
  const page = pageOf(c.req)
  const product = c.req.query('product') ?? ''
  const q = (c.req.query('q') ?? '').trim()
  const like = q ? `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%` : ''
  const { results } = await c.env.DB.prepare(
    `SELECT ${CODE_COLUMNS}, u.username AS sharer_username, u.avatar_url AS sharer_avatar
       FROM codes c JOIN products p ON p.key = c.product_key JOIN users u ON u.id = c.sharer_id
      WHERE c.status <> 'withdrawn'
        AND (?1 = '' OR c.product_key = ?1)
        AND (?2 = '' OR u.username LIKE ?2 ESCAPE '\\' OR c.code LIKE ?2 ESCAPE '\\')
      ORDER BY c.created_at DESC, c.id
      LIMIT ?3 OFFSET ?4`,
  )
    .bind(product, like, page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ codes: rows, has_more, next_offset })
})

// 管理员撤下一个码：没发的奖励一起取消
admin.delete('/codes/:id', async (c) => {
  const id = c.req.param('id')
  const t = now()
  const [r] = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE codes SET status = 'withdrawn', code = NULL WHERE id = ? AND status <> 'withdrawn'").bind(id),
    c.env.DB.prepare(
      "UPDATE payouts SET status = 'canceled', updated_at = ? WHERE code_id = ? AND status IN ('pending', 'held', 'failed')",
    ).bind(t, id),
  ])
  if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这个码')
  await cancelOffers(c.env, 'code', id, waitUntilOf(c))
  return c.json({ ok: true })
})

// ----- 无效反馈 -----

admin.get('/reports', async (c) => {
  const page = pageOf(c.req)
  const status = c.req.query('status') ?? 'open'
  const stage = c.req.query('stage') ?? ''
  const where =
    status === 'in_progress'
      ? "r.status = 'open' AND r.in_progress_at IS NOT NULL"
      : status === 'open' && stage === 'waiting'
        ? "r.status = 'open' AND r.in_progress_at IS NULL"
        : "(?1 = 'all' OR r.status = ?1)"
  const bindArgs =
    status === 'in_progress' || (status === 'open' && stage === 'waiting')
      ? [page.limit + 1, page.offset]
      : [status, page.limit + 1, page.offset]
  const limitPh = bindArgs.length === 2 ? 'LIMIT ?1 OFFSET ?2' : 'LIMIT ?2 OFFSET ?3'
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.code_id, r.claim_id, r.category, r.reason, r.status, r.resolution,
            r.in_progress_at, r.more_info_requested_at, r.notified_at,
            r.self_return, r.created_at, r.resolved_at,
            p.name AS product, p.mode, x.code, c.status AS code_status,
            ru.username AS reporter_username, ru.avatar_url AS reporter_avatar,
            su.username AS sharer_username, su.avatar_url AS sharer_avatar,
            (SELECT COUNT(*) FROM claims y WHERE y.code_id = r.code_id) AS used,
            (SELECT COUNT(*) FROM reports z WHERE z.code_id = r.code_id) AS reports_on_code,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts w
              WHERE w.code_id = r.code_id AND w.status = 'held') AS held_cents
       FROM reports r
       JOIN products p ON p.key = r.product_key
       JOIN claims x ON x.id = r.claim_id
       JOIN codes c ON c.id = r.code_id
       JOIN users ru ON ru.id = r.reporter_id
       JOIN users su ON su.id = r.sharer_id
      WHERE ${where}
      ORDER BY r.created_at DESC, r.id
      ${limitPh}`,
  )
    .bind(...bindArgs)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ reports: rows, has_more, next_offset })
})

// confirm：码确实不能用 → 撤下这个码、取消它没发的奖励、作废反馈人的领取（他们可以再领一个）
// dismiss：码没问题 → 关闭反馈，没有别的待处理反馈时恢复发奖励
// return_to_pool：允许通过退回 → 码重新放回可用号池、反馈人本次领取作废（可重领）、不扣任何一方信用分
admin.post('/reports/:id/resolve', async (c) => {
  const body = await c.req.json<{ action?: string }>().catch(() => null)
  const action = body?.action
  if (action !== 'confirm' && action !== 'dismiss' && action !== 'return_to_pool') {
    return fail(c, 400, 'bad_action', '只能确认无效、允许退回号池或驳回')
  }
  const report = await c.env.DB.prepare(
    `SELECT r.id, r.code_id, r.claim_id, r.product_key, r.reporter_id, r.sharer_id,
            c.status AS code_status, c.code AS code_text, p.name AS product_name
       FROM reports r
       JOIN codes c ON c.id = r.code_id
       JOIN products p ON p.key = c.product_key
      WHERE r.id = ? AND r.status = 'open'`,
  )
    .bind(c.req.param('id'))
    .first<{
      id: string
      code_id: string
      claim_id: string
      product_key: string
      reporter_id: number
      sharer_id: number
      code_status: string
      code_text: string | null
      product_name: string
    }>()
  if (!report) return fail(c, 404, 'not_found', '这条反馈不存在或已处理')
  const t = now()
  const by = c.get('user')!.id
  const db = c.env.DB
  if (action === 'confirm') {
    await db.batch(invalidateCode(db, report.code_id, t, by))
    await cancelOffers(c.env, 'code', report.code_id, waitUntilOf(c))
  } else if (action === 'return_to_pool') {
    if (report.code_status === 'withdrawn' || !report.code_text) {
      return fail(c, 409, 'code_withdrawn', '该邀请码已被撤下，无法退回号池')
    }
    await db.batch([
      db
        .prepare("UPDATE codes SET status = 'available', max_uses = max_uses + 1, invalid_at = NULL WHERE id = ? AND status <> 'withdrawn'")
        .bind(report.code_id),
      db.prepare('UPDATE claims SET void_at = ? WHERE id = ? AND void_at IS NULL').bind(t, report.claim_id),
      db
        .prepare(
          "UPDATE relay_deposits SET status = 'paid', claim_id = NULL, relay_code_id = NULL, chain_broken_at = NULL, updated_at = ? WHERE claim_id = ? AND status = 'used'",
        )
        .bind(t, report.claim_id),
      db
        .prepare("UPDATE reports SET status = 'dismissed', resolution = 'return_to_pool', resolved_at = ?, resolved_by = ? WHERE id = ?")
        .bind(t, by, report.id),
      db
        .prepare("UPDATE payouts SET status = 'canceled', updated_at = ? WHERE claim_id = ? AND kind = 'claim' AND status IN ('pending', 'held')")
        .bind(t, report.claim_id),
      db
        .prepare(
          `UPDATE payouts SET status = 'pending', updated_at = ?1
            WHERE code_id = ?2 AND status = 'held'
              AND NOT EXISTS (SELECT 1 FROM reports WHERE code_id = ?2 AND status = 'open')`,
        )
        .bind(t, report.code_id),
    ])
    await serveQueue(c.env, report.product_key, waitUntilOf(c))
    const sharerMsg = `【问题反馈处理结果：码已放回号池】管理员已审核通过「${report.product_name}」邀请码的退回申请，该邀请码已重新放回可用号池，本次处理不会扣除你的信用分。`
    await db
      .prepare('INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), by, report.sharer_id, sharerMsg, t)
      .run()
      .catch(() => {})
    dispatchUserNotify(db, report.sharer_id, '邀请码已重新放回号池', sharerMsg, waitUntilOf(c))
  } else {
    await db.batch([
      db
        .prepare("UPDATE reports SET status = 'dismissed', resolved_at = ?, resolved_by = ? WHERE id = ?")
        .bind(t, by, report.id),
      db
        .prepare(
          `UPDATE payouts SET status = 'pending', updated_at = ?1
            WHERE code_id = ?2 AND status = 'held'
              AND NOT EXISTS (SELECT 1 FROM reports WHERE code_id = ?2 AND status = 'open')`,
        )
        .bind(t, report.code_id),
    ])
  }
  const noticeMsg =
    action === 'confirm'
      ? `【无效反馈处理结果：已判定无效】你反馈的「${report.product_name}」邀请码已确认无效并撤下，你本次的领取资格已退还，可以重新领取。`
      : action === 'return_to_pool'
        ? `【问题反馈处理结果：已允许退回号池】你反馈的「${report.product_name}」邀请码已由管理员允许退回号池，你本次的领取资格已退还，可以重新领取，且不会扣除信用分。`
        : `【无效反馈处理结果：已驳回】管理员核实后认为你反馈的「${report.product_name}」邀请码有效，已关闭该条反馈并保留原领取记录。`
  await db
    .prepare('INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), by, report.reporter_id, noticeMsg, t)
    .run()
    .catch(() => {})
  dispatchUserNotify(db, report.reporter_id, '问题反馈处理结果', noticeMsg, waitUntilOf(c))
  return c.json({ ok: true })
})

// ----- LDC 设置和发放记录 -----

async function payoutStats(env: Env) {
  const t = now()
  return env.DB.prepare(
    `SELECT (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts WHERE status = 'sent' AND sent_at > ?1) AS sent_24h_cents,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts WHERE status = 'sent') AS sent_total_cents,
            (SELECT COUNT(*) FROM payouts WHERE status = 'pending') AS pending,
            (SELECT COUNT(*) FROM payouts WHERE status = 'held') AS held,
            (SELECT COUNT(*) FROM payouts WHERE status = 'failed') AS failed`,
  )
    .bind(t - DAY)
    .first()
}

admin.get('/settings', async (c) => {
  // stats=0：只要设置（接力押金栏用），不算发放统计
  const withStats = c.req.query('stats') !== '0'
  return c.json({
    settings: await getSettings(c.env.DB),
    ldc_configured: ldcConfigured(c.env),
    ...(withStats ? { stats: await payoutStats(c.env) } : {}),
  })
})

admin.put('/settings', async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null)
  if (!body) return fail(c, 400, 'bad_body', '请求格式不对')
  const cur = await getSettings(c.env.DB)
  const next = { ...cur }
  if (body.ldc_enabled !== undefined) next.ldc_enabled = Boolean(body.ldc_enabled)
  for (const k of ['share_reward_cents', 'claim_reward_cents', 'daily_cap_cents'] as const) {
    if (body[k] === undefined) continue
    const n = intIn(body[k], 0, k === 'daily_cap_cents' ? 100 * LIMITS.rewardCents : LIMITS.rewardCents)
    if (n === null) return fail(c, 400, 'bad_amount', '金额不对：不能是负数，最多两位小数')
    next[k] = n
  }
  if (body.hold_hours !== undefined) {
    const n = intIn(body.hold_hours, 0, 24 * 30)
    if (n === null) return fail(c, 400, 'bad_hold', '观察期需要 0 到 720 小时')
    next.hold_hours = n
  }
  if (body.relay_enabled !== undefined) next.relay_enabled = Boolean(body.relay_enabled)
  if (body.relay_deposit_cents !== undefined) {
    const n = intIn(body.relay_deposit_cents, 1, LIMITS.rewardCents)
    if (n === null) return fail(c, 400, 'bad_relay_deposit', '押金需要大于 0，最多两位小数')
    next.relay_deposit_cents = n
  }
  if (body.queue_premium_cents !== undefined) {
    const n = intIn(body.queue_premium_cents, 1, LIMITS.rewardCents)
    if (n === null) return fail(c, 400, 'bad_queue_premium', '排队加价需要大于 0，最多两位小数')
    next.queue_premium_cents = n
  }
  if (body.redeem_window_minutes !== undefined) {
    const n = intIn(body.redeem_window_minutes, 0, LIMITS.redeemWindow)
    if (n === null) return fail(c, 400, 'bad_redeem_window', '兑换时限需要 0 到 10080 分钟（0 = 不提醒）')
    next.redeem_window_minutes = n
  }
  if (body.payout_max_retries !== undefined) {
    const n = intIn(body.payout_max_retries, 0, 50)
    if (n === null) return fail(c, 400, 'bad_payout_max_retries', '发放重试次数上限需要是 0 到 50 的整数（0 = 不限制）')
    next.payout_max_retries = n
  }
  const entries: [string, string][] = [
    ['ldc_enabled', next.ldc_enabled ? '1' : '0'],
    ['share_reward_cents', String(next.share_reward_cents)],
    ['claim_reward_cents', String(next.claim_reward_cents)],
    ['daily_cap_cents', String(next.daily_cap_cents)],
    ['hold_hours', String(next.hold_hours)],
    ['relay_enabled', next.relay_enabled ? '1' : '0'],
    ['relay_deposit_cents', String(next.relay_deposit_cents)],
    ['queue_premium_cents', String(next.queue_premium_cents)],
    ['redeem_window_minutes', String(next.redeem_window_minutes)],
    ['payout_max_retries', String(next.payout_max_retries)],
  ]
  await c.env.DB.batch(
    entries.map(([k, v]) =>
      c.env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).bind(k, v),
    ),
  )
  return c.json({ settings: next })
})

admin.get('/payouts', async (c) => {
  const page = pageOf(c.req)
  const status = c.req.query('status') ?? 'all'
  const { results } = await c.env.DB.prepare(
    `SELECT y.id, y.kind, y.code_id, y.amount_cents, y.status, y.due_at, y.trade_no, y.error, y.attempts,
            y.created_at, y.sent_at, p.name AS product, u.username AS sharer_username, u.avatar_url AS sharer_avatar
       FROM payouts y JOIN products p ON p.key = y.product_key JOIN users u ON u.id = y.sharer_id
      WHERE ?1 = 'all' OR y.status = ?1
      ORDER BY y.created_at DESC, y.id
      LIMIT ?2 OFFSET ?3`,
  )
    .bind(status, page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  // 统计只在第一页带上，翻页时不重复算
  return c.json({ payouts: rows, has_more, next_offset, ...(page.offset === 0 ? { stats: await payoutStats(c.env) } : {}) })
})

// 立刻处理到期的奖励（定时任务每 10 分钟也会跑一次）
admin.post('/payouts/run', async (c) => {
  return c.json(await runPayouts(c.env))
})

// 立即发放：跳过观察期，马上发。有人反馈无效（held）的不发；全站 24 小时上限照样算。
async function sendNow(c: Context<AppEnv>, ids: string[]) {
  const s = await getSettings(c.env.DB)
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '还没设置 LDC 商户凭证，发不了')
  if (!s.ldc_enabled) return fail(c, 409, 'ldc_disabled', 'LDC 奖励没开启，先在设置里打开')
  if (ids.length === 0) return fail(c, 404, 'nothing_to_send', '没有可以立即发放的奖励')
  const t = now()
  await c.env.DB.prepare(
    `UPDATE payouts SET status = 'pending', due_at = ?1, updated_at = ?1
      WHERE id IN (SELECT value FROM json_each(?2)) AND status IN ('pending', 'failed')`,
  )
    .bind(t, JSON.stringify(ids))
    .run()
  const r = await runPayouts(c.env, ids.length, ids)
  return c.json(r)
}

admin.post('/payouts/:id/send-now', async (c) => {
  const row = await c.env.DB.prepare("SELECT id, status FROM payouts WHERE id = ?")
    .bind(c.req.param('id'))
    .first<{ id: string; status: string }>()
  if (!row) return fail(c, 404, 'not_found', '没有这笔奖励')
  if (row.status === 'held') return fail(c, 409, 'held', '这个码有人反馈无效，先处理反馈再发')
  if (row.status !== 'pending' && row.status !== 'failed') return fail(c, 409, 'not_sendable', '已经发出或已取消')
  return sendNow(c, [row.id])
})

admin.post('/users/:id/send-now', async (c) => {
  const s = await getSettings(c.env.DB)
  const { results } = await c.env.DB.prepare(
    "SELECT id FROM payouts WHERE sharer_id = ?1 AND status IN ('pending', 'failed') AND (?2 = 0 OR attempts < ?2) ORDER BY created_at LIMIT 100",
  )
    .bind(Number(c.req.param('id')), s.payout_max_retries)
    .all<{ id: string }>()
  return sendNow(
    c,
    results.map((r) => r.id),
  )
})

admin.post('/payouts/:id/retry', async (c) => {
  const s = await getSettings(c.env.DB)
  const cur = await c.env.DB.prepare("SELECT status, attempts FROM payouts WHERE id = ?")
    .bind(c.req.param('id'))
    .first<{ status: string; attempts: number }>()
  if (!cur || cur.status !== 'failed') return fail(c, 409, 'not_retryable', '只有发送失败的可以重试')
  if (s.payout_max_retries > 0 && cur.attempts >= s.payout_max_retries) {
    return fail(
      c,
      409,
      'retry_limit_reached',
      `这条记录已重试 ${cur.attempts} 次，达到当前发放重试上限（${s.payout_max_retries} 次）；如需继续重试，请在奖励设置中调高上限`,
    )
  }
  await c.env.DB.prepare(
    "UPDATE payouts SET status = 'pending', due_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'failed'",
  )
    .bind(now(), c.req.param('id'))
    .run()
  return c.json({ ok: true })
})

admin.post('/payouts/:id/cancel', async (c) => {
  const r = await c.env.DB.prepare(
    "UPDATE payouts SET status = 'canceled', updated_at = ? WHERE id = ? AND status IN ('pending', 'held', 'failed')",
  )
    .bind(now(), c.req.param('id'))
    .run()
  if (!r.meta.changes) return fail(c, 409, 'not_cancelable', '已经发出或已取消的不能取消')
  return c.json({ ok: true })
})

admin.get('/users', async (c) => {
  const page = pageOf(c.req)
  const q = (c.req.query('q') ?? '').trim()
  const like = q ? `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%` : ''
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.linuxdo_id, u.username, u.name, u.avatar_url, u.trust_level, u.created_at, u.last_login_at,
            (SELECT COUNT(*) FROM codes c WHERE c.sharer_id = u.id AND c.status <> 'withdrawn') AS codes,
            (SELECT COUNT(*) FROM claims x WHERE x.sharer_id = u.id) AS given,
            (SELECT COUNT(*) FROM claims x WHERE x.user_id = u.id) AS received,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts y
              WHERE y.sharer_id = u.id AND y.status IN ('pending', 'failed')) AS unpaid_cents,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts y
              WHERE y.sharer_id = u.id AND y.status = 'held') AS held_cents,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM payouts y
              WHERE y.sharer_id = u.id AND y.status = 'sent') AS sent_cents
       FROM users u
      WHERE ?1 = '' OR u.username LIKE ?1 ESCAPE '\\' OR u.name LIKE ?1 ESCAPE '\\'
      ORDER BY u.last_login_at DESC, u.id
      LIMIT ?2 OFFSET ?3`,
  )
    .bind(like, page.limit + 1, page.offset)
    .all<{ username: string; linuxdo_id: number }>()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({
    users: rows.map((u) => ({
      ...u,
      is_admin: isAdmin(c.env, u.username, u.linuxdo_id),
      is_test: u.linuxdo_id < 0,
    })),
    has_more,
    next_offset,
  })
})

type RequestRow = {
  id: string
  user_id: number
  name: string
  product_key: string
  mode: 'single' | 'multi'
  max_uses: number | null
  description: string | null
  status: string
}

admin.get('/product-requests', async (c) => {
  const page = pageOf(c.req)
  const status = c.req.query('status') ?? 'pending'
  const { results } = await c.env.DB.prepare(
    `SELECT ${REQUEST_COLUMNS}, u.username, u.avatar_url, ru.username AS resolved_by_username,
            (SELECT name FROM products p WHERE p.key = r.product_key) AS existing_product,
            (SELECT active FROM products p WHERE p.key = r.product_key) AS existing_active
       FROM product_requests r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN users ru ON ru.id = r.resolved_by
      WHERE ?1 = 'all' OR r.status = ?1
      ORDER BY r.created_at DESC, r.id
      LIMIT ?2 OFFSET ?3`,
  )
    .bind(status, page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ requests: rows, has_more, next_offset })
})

// 通过：用管理员填的产品设置（没填的用申请里的）建产品；产品已存在但下架了就重新上架
admin.post('/product-requests/:id/approve', async (c) => {
  const req = await c.env.DB.prepare("SELECT * FROM product_requests WHERE id = ? AND status = 'pending'")
    .bind(c.req.param('id'))
    .first<RequestRow>()
  if (!req) return fail(c, 404, 'not_found', '没有这条待审核的申请')
  const body = await c.req.json<ProductInput>().catch(() => ({}) as ProductInput)
  const input: ProductInput = {
    name: req.name,
    mode: req.mode,
    max_uses: req.max_uses ?? (req.mode === 'multi' ? 30 : undefined),
    description: req.description,
    ...body,
  }
  const checked = checkProduct(input)
  if ('error' in checked) return fail(c, 400, checked.error, checked.message)
  const v = checked.value
  const key = productKey(v.name)
  const t = now()
  const adminId = c.get('user')!.id

  const existing = await c.env.DB.prepare('SELECT active FROM products WHERE key = ?').bind(key).first<{ active: number }>()
  if (existing?.active) {
    return fail(c, 409, 'exists', `已经有 ${v.name} 这个产品了，可以拒绝这条申请并说明`)
  }
  const createOrReactivate = existing
    ? c.env.DB.prepare('UPDATE products SET active = 1, updated_at = ? WHERE key = ?').bind(t, key)
    : c.env.DB.prepare(
        `INSERT INTO products
           (key, name, created_by, created_at, updated_at, mode, max_uses, max_codes_per_user, code_pattern, description,
            share_reward_cents, claim_reward_cents, relay_required, deposit_cents, min_trust_level, deposit_tiers,
            redeem_window_minutes, code_format, expiry_mode, expiry_duration_hours, paid_price_cents, price_adjust_allowed, price_adjust_min_cents, price_adjust_max_cents, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      ).bind(
        key,
        v.name,
        adminId,
        t,
        t,
        v.mode,
        v.max_uses,
        v.max_codes_per_user,
        v.code_pattern,
        v.description,
        v.share_reward_cents,
        v.claim_reward_cents,
        v.relay_required,
        v.deposit_cents,
        v.min_trust_level,
        v.deposit_tiers,
        v.redeem_window_minutes,
        v.code_format,
        v.expiry_mode,
        v.expiry_duration_hours,
        v.paid_price_cents,
        v.price_adjust_allowed,
        v.price_adjust_min_cents,
        v.price_adjust_max_cents,
      )
  const note = typeof body.admin_note === 'string' ? body.admin_note.trim().slice(0, LIMITS.adminNote) || null : null
  await c.env.DB.batch([
    createOrReactivate,
    c.env.DB.prepare(
      `UPDATE product_requests SET status = 'approved', product_key = ?, admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ? AND status = 'pending'`,
    ).bind(key, note, t, adminId, req.id),
  ])
  if (!existing && body.login_required !== undefined) {
    await c.env.DB.prepare('UPDATE products SET login_required = ? WHERE key = ?')
      .bind(body.login_required ? 1 : 0, key)
      .run()
  }
  const approveMsg = `【产品申请结果：已通过】你申请添加的产品「${v.name}」已审核通过并上线广场！${note ? `\n管理员说明：${note}` : ''}`
  await c.env.DB.prepare('INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), adminId, req.user_id, approveMsg.slice(0, 1000), t)
    .run()
    .catch(() => {})
  return c.json({ key, reactivated: Boolean(existing) })
})

admin.post('/product-requests/:id/reject', async (c) => {
  const body = await c.req.json<{ note?: unknown }>().catch(() => null)
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, LIMITS.adminNote) || null : null
  const r = await c.env.DB.prepare(
    `UPDATE product_requests SET status = 'rejected', admin_note = ?, resolved_at = ?, resolved_by = ?
      WHERE id = ? AND status = 'pending'`,
  )
    .bind(note, now(), c.get('user')!.id, c.req.param('id'))
    .run()
  if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这条待审核的申请')
  const pr = await c.env.DB.prepare('SELECT user_id, name FROM product_requests WHERE id = ?')
    .bind(c.req.param('id'))
    .first<{ user_id: number; name: string }>()
  if (pr) {
    const msg = `【产品申请结果：未通过】你申请添加的产品「${pr.name}」暂未通过审核。${note ? `\n管理员说明：${note}` : ''}`
    await c.env.DB.prepare('INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), c.get('user')!.id, pr.user_id, msg.slice(0, 1000), now())
      .run()
      .catch(() => {})
  }
  return c.json({ ok: true })
})

// 管理员处理断链退款申诉：原路退回押金 + 终止该条接力链 + 不扣信用分 + 站内弹窗通知
admin.post('/relay-break-appeals/:id/refund-terminate', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json<{ admin_note?: unknown; notify_user?: unknown }>().catch(() => null)
  const adminNote = typeof body?.admin_note === 'string' && body.admin_note.trim() ? body.admin_note.trim().slice(0, 500) : null
  const notifyUser = body?.notify_user !== false

  const ticket = await c.env.DB.prepare(
    `SELECT t.id, t.user_id, t.product_key, t.ref_hash AS deposit_id, p.name AS product_name
       FROM tickets t JOIN products p ON p.key = t.product_key
      WHERE t.id = ? AND t.kind = 'appeal' AND t.category = 'relay_break' AND t.status = 'open'`,
  )
    .bind(id)
    .first<{ id: string; user_id: number; product_key: string; deposit_id: string | null; product_name: string }>()
  if (!ticket || !ticket.deposit_id) return fail(c, 404, 'not_found', '没有这条待处理的断链退款申诉')

  const dep = await c.env.DB.prepare('SELECT id, status, trade_no, amount_cents FROM relay_deposits WHERE id = ? AND user_id = ?')
    .bind(ticket.deposit_id, ticket.user_id)
    .first<{ id: string; status: string; trade_no: string | null; amount_cents: number }>()
  if (!dep) return fail(c, 404, 'deposit_not_found', '未找到对应的押金记录')

  const t = now()
  const by = c.get('user')!.id
  const ticketLock = await c.env.DB.prepare(
    "UPDATE tickets SET status = 'approved', admin_note = ?, resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'open'",
  )
    .bind(adminNote, t, by, ticket.id)
    .run()
  if (!ticketLock.meta.changes) return fail(c, 409, 'already_resolved', '这条断链申诉已被处理')

  if (dep.status !== 'refunded') {
    if (!ldcConfigured(c.env)) {
      await c.env.DB.prepare("UPDATE tickets SET status = 'open', resolved_at = NULL, resolved_by = NULL WHERE id = ?").bind(ticket.id).run()
      return fail(c, 409, 'ldc_not_configured', '还没设置 LDC 商户凭证，无法原路退回押金')
    }
    const r = await refundDeposit(c.env, dep.id, ['paid', 'used', 'refund_due', 'refund_failed'])
    if (!r.ok) {
      await c.env.DB.prepare("UPDATE tickets SET status = 'open', resolved_at = NULL, resolved_by = NULL WHERE id = ?").bind(ticket.id).run()
      return fail(c, 409, 'refund_failed', `押金退款未成功：${r.error}`)
    }
  }

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE relay_deposits SET chain_broken_at = NULL, updated_at = ? WHERE id = ?').bind(t, dep.id),
    c.env.DB.prepare("UPDATE relay_alerts SET resolved_at = ? WHERE ref_id = ? AND resolved_at IS NULL").bind(t, dep.id),
  ])

  if (notifyUser) {
    const ldcAmt = (dep.amount_cents / 100).toFixed(2).replace(/\.?0+$/, '')
    const msg = `【断链申诉已通过：押金已退回并终止链条】你针对「${ticket.product_name}」提交的无法继续接力申诉已通过：押金 ${ldcAmt} LDC 已原路退回，该条接力链已手动终止，本次不扣除信用分。${adminNote ? `\n管理员说明：${adminNote}` : ''}`
    await c.env.DB.prepare('INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), by, ticket.user_id, msg.slice(0, 1000), t)
      .run()
      .catch(() => {})
    dispatchUserNotify(c.env.DB, ticket.user_id, '断链申诉已通过并退回押金', msg, waitUntilOf(c))
  }
  return c.json({ ok: true, deposit_id: dep.id })
})

admin.get('/deposits', async (c) => {
  const page = pageOf(c.req)
  const status = c.req.query('status') ?? 'all'
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.amount_cents, d.status, d.trade_no, d.claim_id, d.queued, d.relay_code_id IS NOT NULL AS relayed,
            d.refund_due_at, d.error, d.attempts, d.created_at, d.paid_at, d.refunded_at, d.closed_at,
            p.name AS product, u.username, u.avatar_url,
            (SELECT COUNT(*) FROM claims y WHERE y.code_id = d.relay_code_id) AS relay_claims
       FROM relay_deposits d JOIN products p ON p.key = d.product_key JOIN users u ON u.id = d.user_id
      WHERE d.status <> 'pending' AND (?1 = 'all' OR d.status = ?1)
      ORDER BY d.created_at DESC, d.id LIMIT ?2 OFFSET ?3`,
  )
    .bind(status, page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ deposits: rows, has_more, next_offset })
})

admin.post('/deposits/:id/refund', async (c) => {
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '还没设置 LDC 商户凭证')
  const r = await refundDeposit(c.env, c.req.param('id'), ['paid', 'used', 'refund_due', 'refund_failed'])
  if (!r.ok) return fail(c, 409, 'refund_failed', `退款没成功：${r.error}`)
  return c.json({ ok: true })
})

// 手动关闭异常 LDC 押金订单（如 LDC 提示“订单不存在或已完成”），关闭后系统不再继续尝试退款并自动消除相关告警
admin.post('/deposits/:id/close', async (c) => {
  const id = c.req.param('id')
  const t = now()
  const cur = await c.env.DB.prepare('SELECT id, status, error, closed_at FROM relay_deposits WHERE id = ?')
    .bind(id)
    .first<{ id: string; status: string; error: string | null; closed_at: number | null }>()
  if (!cur) return fail(c, 404, 'not_found', '没有这笔押金订单')
  if (cur.closed_at) return c.json({ ok: true })
  if (cur.status === 'refunded' || cur.status === 'forfeited') {
    return fail(c, 409, 'already_terminal', '这笔押金已是终态，无需关闭')
  }
  const note = cur.error ? `${cur.error}（管理员已关闭此订单，不再尝试）` : '管理员已关闭此订单，系统不再尝试'
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE relay_deposits SET closed_at = ?, error = ?, updated_at = ? WHERE id = ?').bind(t, note.slice(0, 300), t, id),
    c.env.DB.prepare("UPDATE relay_alerts SET resolved_at = ? WHERE ref_id = ? AND resolved_at IS NULL").bind(t, id),
  ])
  return c.json({ ok: true })
})

// 批量退押金能退的状态。pending 没付钱、refunding 正在退、refunded 已退，这三种不退。
const BULK_REFUNDABLE = ['paid', 'used', 'refund_due', 'refund_failed', 'forfeited'] as const

// 批量退押金前先看：每种状态各有多少笔、合计多少；页面上勾选后按这里给的 id 去退
admin.get('/deposits/refundable', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, status, amount_cents FROM relay_deposits
      WHERE status IN (SELECT value FROM json_each(?1)) AND closed_at IS NULL AND trade_no IS NOT NULL
      ORDER BY created_at`,
  )
    .bind(JSON.stringify(BULK_REFUNDABLE))
    .all<{ id: string; status: string; amount_cents: number }>()
  const refunding = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM relay_deposits WHERE status = 'refunding'",
  ).first<{ n: number; cents: number }>()
  return c.json({
    statuses: BULK_REFUNDABLE,
    deposits: results,
    refunding: { count: refunding?.n ?? 0, total_cents: refunding?.cents ?? 0 },
    ldc_configured: ldcConfigured(c.env),
  })
})

// 按 id 批量退。statuses 是这次勾选的状态：只有现在还处在这些状态的押金才退，
// 已经退过、正在退或状态变了的跳过（不会重复调 LDC）。一次最多 20 笔，页面分批调用。
admin.post('/deposits/bulk-refund', async (c) => {
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '还没设置 LDC 商户凭证')
  const body = await c.req.json<{ ids?: unknown; statuses?: unknown }>().catch(() => null)
  const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string'))] : []
  const statuses = Array.isArray(body?.statuses)
    ? BULK_REFUNDABLE.filter((s) => (body.statuses as unknown[]).includes(s))
    : []
  if (!ids.length || ids.length > 20) return fail(c, 400, 'bad_ids', '一次要退 1 到 20 笔')
  if (!statuses.length) return fail(c, 400, 'bad_statuses', '至少选一种押金状态')
  const results: { id: string; result: 'refunded' | 'failed' | 'skipped'; error?: string }[] = []
  // 一笔一笔退，别同时打太多请求给 LDC
  for (const id of ids) {
    const r = await refundDeposit(c.env, id, [...statuses])
    if (r.ok) results.push({ id, result: 'refunded' })
    else if ('skipped' in r && r.skipped) results.push({ id, result: 'skipped' })
    else results.push({ id, result: 'failed', error: r.error })
  }
  return c.json({ results })
})

// 补认付了钱、但回调没被认下的押金单（含信用押金）。dry_run = true 时只列出来，不改库。只查 LDC，不发起付款或退款。
admin.post('/deposits/reconcile', async (c) => {
  const body = await c.req.json<{ dry_run?: unknown; days?: unknown }>().catch(() => null)
  const days = intIn(body?.days ?? 7, 1, 30) ?? 7
  const r = await reconcilePendingPayments(c.env, { dryRun: body?.dry_run === true, days, limit: 500 })
  if (!body?.dry_run && r.settled) dropProductsCache(c)
  return c.json({
    ...r,
    users: new Set(r.found.map((f) => f.user_id)).size,
    paid_cents: r.found.reduce((n, f) => n + f.paid_cents, 0),
  })
})

admin.post('/deposits/run', async (c) => {
  return c.json(await runRefunds(c.env))
})

admin.post('/deposits/:id/forfeit', async (c) => {
  const r = await c.env.DB.prepare(
    "UPDATE relay_deposits SET status = 'forfeited', updated_at = ? WHERE id = ? AND status IN ('used', 'refund_failed')",
  )
    .bind(now(), c.req.param('id'))
    .run()
  if (!r.meta.changes) return fail(c, 409, 'not_forfeitable', '只有已用来领码、还没退的押金能没收')
  return c.json({ ok: true })
})

// ----- 接力排队：比例、排队设置、告警 -----

admin.get('/relay-queue', async (c) => {
  const db = c.env.DB
  const [settings, weights, { results: products }, { results: alerts }] = await Promise.all([
    getQueueSettings(db),
    queueWeights(db),
    db
      .prepare(
        `SELECT p.key, p.name, p.queue_slot,
                (SELECT COUNT(*) FROM relay_deposits q WHERE q.product_key = p.key AND q.queued = 1 AND q.status = 'paid') AS queue_count,
                (SELECT COUNT(*) FROM relay_queue_offers o WHERE o.product_key = p.key AND o.status = 'offered') AS offers,
                (SELECT COUNT(*) FROM relay_deposits d
                  WHERE d.product_key = p.key AND d.status = 'used' AND d.relay_code_id IS NULL AND d.chain_broken_at IS NOT NULL) AS broken
           FROM products p WHERE p.relay_required = 1 AND p.active = 1 ORDER BY p.name`,
      )
      .all<{ key: string; name: string; queue_slot: number; queue_count: number; offers: number; broken: number }>(),
    db
      .prepare(
        `SELECT a.id, a.kind, a.ref_id, a.product_key, p.name AS product, a.detail, a.created_at
           FROM relay_alerts a LEFT JOIN products p ON p.key = a.product_key
          WHERE a.resolved_at IS NULL ORDER BY a.created_at DESC LIMIT 200`,
      )
      .all(),
  ])
  // 最近 7 天系统自动处理掉的（比如链全断后自动退款），只是让管理员知道
  const { results: handled } = await db
    .prepare(
      `SELECT a.id, a.kind, a.product_key, p.name AS product, a.detail, a.created_at, a.resolved_at
         FROM relay_alerts a LEFT JOIN products p ON p.key = a.product_key
        WHERE a.resolved_at > ? AND a.kind = 'chains_dead' ORDER BY a.resolved_at DESC LIMIT 50`,
    )
    .bind(now() - 7 * DAY)
    .all()
  const rows = []
  for (const p of products) {
    const w = weights.get(p.key) ?? DEFAULT_QUEUE_WEIGHTS
    const chains = await relayChainCount(db, p.key)
    rows.push({ ...p, instant_weight: w.instant, queue_weight: w.queue, lanes: relayLanes(chains, w.instant, w.queue) })
  }
  const health = await db
    .prepare(
      `SELECT (SELECT value FROM settings WHERE key = 'ldc_notify_last_at') AS last_notify_at,
              (SELECT value FROM settings WHERE key = 'ldc_notify_last_reject_at') AS last_reject_at,
              (SELECT COUNT(*) FROM relay_deposits WHERE status = 'pending' AND created_at > ?) AS pending_1h`,
    )
    .bind(now() - 60 * 60 * 1000)
    .first<{ last_notify_at: string | null; last_reject_at: string | null; pending_1h: number }>()
  const payment = {
    last_notify_at: health?.last_notify_at ? Number(health.last_notify_at) : null,
    last_reject_at: health?.last_reject_at ? Number(health.last_reject_at) : null,
    pending_1h: health?.pending_1h ?? 0,
  }
  return c.json({ settings, products: rows, alerts, handled, payment })
})

admin.put('/relay-queue/settings', async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null)
  if (!body) return fail(c, 400, 'bad_body', '请求格式不对')
  const next = await getQueueSettings(c.env.DB)
  const names: Record<keyof QueueSettings, string> = {
    queue_offer_minutes: '排到后领取时限（分钟）',
    queue_redeem_extra_minutes: '排队兑换多给的时间（分钟）',
    relay_return_hours: '放回码的时限（小时）',
    dead_chain_refund_minutes: '链全断后自动退款的等待时间（分钟）',
    idle_deposit_refund_hours: '没用上的押金自动退（小时）',
  }
  for (const k of Object.keys(QUEUE_SETTING_DEFAULTS) as (keyof QueueSettings)[]) {
    if (body[k] === undefined) continue
    const [lo, hi] = QUEUE_SETTING_LIMITS[k]
    const n = intIn(body[k], lo, hi)
    if (n === null) return fail(c, 400, `bad_${k}`, `${names[k]}需要是 ${lo} 到 ${hi} 的整数`)
    next[k] = n
  }
  await c.env.DB.batch(
    Object.entries(next).map(([k, v]) =>
      c.env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).bind(k, String(v)),
    ),
  )
  return c.json({ settings: next })
})

// 设一个产品的「即时 : 排队」比例。排队填 0 = 这个产品不开排队。
admin.put('/relay-queue/products/:key', async (c) => {
  const key = c.req.param('key')
  const body = await c.req.json<{ instant_weight?: unknown; queue_weight?: unknown }>().catch(() => null)
  const i = intIn(body?.instant_weight, 1, 20)
  const q = intIn(body?.queue_weight, 0, 20)
  if (i === null || q === null) return fail(c, 400, 'bad_ratio', '比例要填整数：即时 1 到 20，排队 0 到 20（0 = 不开排队）')
  const p = await c.env.DB.prepare('SELECT key FROM products WHERE key = ?').bind(key).first()
  if (!p) return fail(c, 404, 'no_product', '没有这个产品')
  await c.env.DB.prepare(
    `INSERT INTO relay_queue_config (product_key, instant_weight, queue_weight, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(product_key) DO UPDATE SET instant_weight = excluded.instant_weight,
       queue_weight = excluded.queue_weight, updated_at = excluded.updated_at`,
  )
    .bind(key, i, q, now())
    .run()
  const lanes = await productLanes(c.env.DB, key)
  await serveQueue(c.env, key, waitUntilOf(c))
  dropProductsCache(c)
  return c.json({ instant_weight: i, queue_weight: q, lanes })
})

admin.post('/relay-queue/alerts/:id/resolve', async (c) => {
  const r = await c.env.DB.prepare('UPDATE relay_alerts SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL')
    .bind(now(), c.req.param('id'))
    .run()
  if (!r.meta.changes) return fail(c, 404, 'not_found', '这条告警不存在或已处理')
  return c.json({ ok: true })
})

// 立刻跑一遍断链兜底和排队发码（定时任务每 10 分钟也会跑）。
// at 只在本地测试（DEV_LOGIN=1）时生效，用来模拟过了一段时间。
admin.post('/relay-queue/run', async (c) => {
  const body = await c.req.json<{ at?: unknown }>().catch(() => null)
  const at = c.env.DEV_LOGIN === '1' && typeof body?.at === 'number' ? body.at : now()
  const r = await runRelayHousekeeping(c.env, at)
  const served = await serveAllQueues(c.env, at)
  dropProductsCache(c)
  return c.json({ ...r, offered: served })
})

admin.route('/trust', trustAdmin)

// 新手引导、贡献排行榜、感谢打赏（worker/community.ts）
mountCommunity(app, admin)
mountSearch(app, admin)
mountExtras(app, admin)
mountCluster(app, admin)
mountCarpool(app, admin)
mountCarpoolV2(app, admin)
mountFaq(app, admin)
mountAdminStats(admin)
// 个人 API 令牌和 /api/v1 文档（worker/api-tokens.ts）
mountApiTokens(app)
mountMappRoutes(app)

app.route('/admin', admin)
app.route('/trust', trustApp)
app.route('/dev/trust', trustDev)

app.notFound((c) => c.json({ error: 'not_found', message: '没有这个接口' }, 404))
app.onError((err, c) => {
  console.error(err)
  return c.json({ error: 'server_error', message: '服务器出错了，稍后再试' }, 500)
})

export default {
  // /api/v1/... 是对外的标准 API 地址，和 /api/... 是同一套接口
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(rewriteV1(req), env, ctx),
  // 每 10 分钟：发到期的 LDC 奖励；每天一次：清理过期会话
  async scheduled(e: ScheduledController, rawEnv: Env) {
    const env = await withCredentials(rawEnv)
    if (e.cron === '0 19 * * *') {
      await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()).run()
      await env.DB.prepare('DELETE FROM passkey_challenges WHERE expires_at < ?').bind(now()).run()
      await pruneTokenLogs(env.DB)
      await pruneColdData(env.DB)
      await refreshAdminOverviewDaily(env.DB)
      await runCarpoolExpiryReminders(env)
    }
    await backfillCodeHashes(env, 500)
    await destroyExpiredCodes(env)
    await env.DB.prepare("UPDATE paid_orders SET status = 'canceled', updated_at = ?1 WHERE status = 'pending_payment' AND expires_at < ?1").bind(now()).run().catch(() => {})
    await refreshClusterHealth(env)
    await runRelayHousekeeping(env)
    await serveAllQueues(env)
    await runPayouts(env)
    await runRefunds(env)
    await runTipForwards(env)
    await runTrustJobs(env)
    let dailyRan = e.cron === '0 19 * * *'
    await drainDeferredJobs(env.DB, async (job) => {
      if (job.kind === 'cron_housekeeping') {
        let payloadCron = ''
        try {
          payloadCron = (JSON.parse(job.payload || '{}') as { cron?: string }).cron ?? ''
        } catch {
          payloadCron = ''
        }
        if (payloadCron === '0 19 * * *' && !dailyRan) {
          dailyRan = true
          await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()).run()
          await env.DB.prepare('DELETE FROM passkey_challenges WHERE expires_at < ?').bind(now()).run()
          await pruneTokenLogs(env.DB)
          await pruneColdData(env.DB)
        }
      }
    }, 10)
    await reconcilePendingPayments(env)
    await deliverQueueTurnNotices(env)
  },
} satisfies ExportedHandler<Env>
