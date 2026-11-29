// Exchange Trust 信用机制
//
// ===== 信用分怎么算（0 到 100 分）=====
//
//   信用分 = 社区信用 + 执行信用 + 信用押金加分 + 管理员调整，最后限制在 0 到 100
//
// 1. 社区信用：LinuxDO 信任等级 0/1/2/3/4 → 20/35/45/55/65 分。
//    新用户靠这一项就是「普通」，不会一上来就被限制。
//
// 2. 执行信用：看你在本站做得怎么样，最多 +25，最少 -60。
//    加分
//      - 分享的码被正常领走：每个码 +1，最多 +12
//      - 接力补码（只算要接力的产品；领到后放回自己的同产品码）：
//          6 小时内补上 +3，24 小时内 +2，48 小时内 +1，最多一共 +13
//    扣分
//      - 分享的码被管理员确认是假码：每个码 -15（不封顶）
//      - 分享的码被领取人自己退还（没经过管理员确认）：每次 -3，最多 -12，只算最近 90 天
//      - 接力补码超过 48 小时才补：每次 -3
//      - 领了接力码 48 小时还没补：每次 -8，而且补上之前信用等级最高只到「普通」，
//        信用押金也先不退（补上后自动退）
//    领到还不到 48 小时、还没补的不加不减。
//
// 3. 信用押金加分：正在生效的信用押金合计 ≥10 LDC +5，≥50 +10，≥200 +15，≥500 +20。
//    押金自愿交，不交不扣分；5 天一期，到期自动原路退回，退回后加分也就没了。
//
// 4. 管理员调整：-100 到 +100，带备注，在管理后台「信用」里改。
//
// ===== 信用等级 =====
//
//   受限（0-19）：不能分享、不能领取，贡献奖励全扣
//   观察（20-34）：每天能分享、能领的数量减半，贡献奖励减半
//   普通（35-59）：没有限制
//   良好（60-79）：接力押金减半
//   优秀（80-100）：免接力押金，可以对无效反馈给协管意见（最后由管理员决定）
//
// 管理后台可以关掉「信用等级生效」，关掉后只计算和展示，所有人按「普通」对待。
// 信用分缓存在 users.xt_score / xt_level，10 分钟内的直接用；自己打开「信用」页和管理员查看时会重新算。

import { Hono } from 'hono'
import type { Context } from 'hono'
import { createHash } from 'node:crypto'
import type { AppEnv, Env } from './index'
import { moneyCents } from './ldc'
import { pageOf, paged } from './paging'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
export const STAKE_PERIOD_MS = 5 * DAY
const CACHE_MS = 10 * 60 * 1000
const STAKE_MIN_CENTS = 100
const STAKE_MAX_CENTS = 1_000_000

export const COMMUNITY_POINTS = [20, 35, 45, 55, 65]
export const STAKE_TIERS = [
  { cents: 50_000, points: 20 },
  { cents: 20_000, points: 15 },
  { cents: 5_000, points: 10 },
  { cents: 1_000, points: 5 },
]
const SHARE_CAP = 12
const RELAY_CAP = 13
const FAKE_PENALTY = 15
const SELF_RETURN_PENALTY = 3
const SELF_RETURN_CAP = 12
const RELAY_LATE_PENALTY = 3
const RELAY_OVERDUE_PENALTY = 8
const EXEC_MIN = -60
const EXEC_MAX = 25

export type TrustEffects = {
  level: number
  name: string
  min: number
  can_share: boolean
  can_claim: boolean
  /** 每日分享/领取上限按这个百分比算 */
  limit_pct: number
  /** 贡献奖励按这个百分比发 */
  reward_pct: number
  /** 接力押金按这个百分比收（0 = 免押金） */
  deposit_pct: number
  can_moderate: boolean
}

export const TRUST_LEVELS: TrustEffects[] = [
  { level: 0, name: '受限', min: 0, can_share: false, can_claim: false, limit_pct: 0, reward_pct: 0, deposit_pct: 100, can_moderate: false },
  { level: 1, name: '观察', min: 20, can_share: true, can_claim: true, limit_pct: 50, reward_pct: 50, deposit_pct: 100, can_moderate: false },
  { level: 2, name: '普通', min: 35, can_share: true, can_claim: true, limit_pct: 100, reward_pct: 100, deposit_pct: 100, can_moderate: false },
  { level: 3, name: '良好', min: 60, can_share: true, can_claim: true, limit_pct: 100, reward_pct: 100, deposit_pct: 50, can_moderate: false },
  { level: 4, name: '优秀', min: 80, can_share: true, can_claim: true, limit_pct: 100, reward_pct: 100, deposit_pct: 0, can_moderate: true },
]
const NORMAL = TRUST_LEVELS[2]

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const levelOf = (score: number) => [...TRUST_LEVELS].reverse().find((l) => score >= l.min)!.level

export type TrustReport = {
  score: number
  level: number
  name: string
  breakdown: { community: number; shares: number; relays: number; fakes: number; cap: number; stake: number; adjust: number }
  details: {
    trust_level: number
    good_shares: number
    admin_fakes: number
    self_returns: number
    relays: { prompt: number; ok: number; slow: number; late: number; overdue: number; pending: number }
    stake_cents: number
    adjust_note: string | null
    /** 有超时没补的接力码时，等级最高到「普通」 */
    capped: boolean
  }
  computed_at: number
}

async function relayEnabled(db: D1Database) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'relay_enabled'").first<{ value: string }>()
  return r?.value === '1'
}

export async function trustEnforced(db: D1Database) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'trust_enforce'").first<{ value: string }>()
  return r ? r.value === '1' : true
}

// 算一个人的信用，并写回缓存
export async function computeTrust(db: D1Database, userId: number, t = Date.now()): Promise<TrustReport | null> {
  const u = await db
    .prepare('SELECT id, trust_level, xt_adjust, xt_note FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: number; trust_level: number; xt_adjust: number | null; xt_note: string | null }>()
  if (!u) return null
  const [shares, reports, relays, stake, relayOn] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM codes c
          WHERE c.sharer_id = ? AND c.invalid_at IS NULL
            AND EXISTS (SELECT 1 FROM claims x WHERE x.code_id = c.id AND x.void_at IS NULL)`,
      )
      .bind(userId)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT CASE WHEN r.status = 'confirmed' AND r.resolved_by IS NOT NULL THEN r.code_id END) AS admin_fakes,
                COALESCE(SUM(CASE WHEN r.self_return = 1 AND r.resolved_by IS NULL AND r.status <> 'dismissed'
                                   AND r.created_at > ?2 THEN 1 ELSE 0 END), 0) AS self_returns
           FROM reports r WHERE r.sharer_id = ?1`,
      )
      .bind(userId, t - 90 * DAY)
      .first<{ admin_fakes: number; self_returns: number }>(),
    db
      .prepare(
        `SELECT x.claimed_at,
                (SELECT MIN(c.created_at) FROM codes c
                  WHERE c.sharer_id = x.user_id AND c.product_key = x.product_key AND c.invalid_at IS NULL
                    AND (c.status <> 'withdrawn' OR EXISTS (SELECT 1 FROM claims y WHERE y.code_id = c.id))) AS put_at
           FROM claims x JOIN products p ON p.key = x.product_key
          WHERE x.user_id = ? AND x.void_at IS NULL AND p.relay_required = 1
          ORDER BY x.claimed_at DESC LIMIT 200`,
      )
      .bind(userId)
      .all<{ claimed_at: number; put_at: number | null }>(),
    db
      .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM trust_stakes WHERE user_id = ? AND status = 'paid'")
      .bind(userId)
      .first<{ cents: number }>(),
    relayEnabled(db),
  ])

  const community = COMMUNITY_POINTS[clamp(u.trust_level | 0, 0, 4)]
  const goodShares = Number(shares?.n ?? 0)
  const sharePts = Math.min(SHARE_CAP, goodShares)

  const r = { prompt: 0, ok: 0, slow: 0, late: 0, overdue: 0, pending: 0 }
  if (relayOn) {
    for (const x of relays.results) {
      if (x.put_at === null) {
        if (t - x.claimed_at > 48 * HOUR) r.overdue++
        else r.pending++
        continue
      }
      const delay = Math.max(0, x.put_at - x.claimed_at)
      if (delay <= 6 * HOUR) r.prompt++
      else if (delay <= 24 * HOUR) r.ok++
      else if (delay <= 48 * HOUR) r.slow++
      else r.late++
    }
  }
  const relayGain = Math.min(RELAY_CAP, r.prompt * 3 + r.ok * 2 + r.slow)
  const relayPts = relayGain - r.late * RELAY_LATE_PENALTY - r.overdue * RELAY_OVERDUE_PENALTY

  const adminFakes = Number(reports?.admin_fakes ?? 0)
  const selfReturns = Number(reports?.self_returns ?? 0)
  const fakePts = -(adminFakes * FAKE_PENALTY) - Math.min(SELF_RETURN_CAP, selfReturns * SELF_RETURN_PENALTY)

  // 执行信用整体限制在 -60 到 +25，超出部分单独列成「封顶」一项，展示时几项加起来正好等于总分
  const raw = sharePts + relayPts + fakePts
  const execution = clamp(raw, EXEC_MIN, EXEC_MAX)

  const stakeCents = Number(stake?.cents ?? 0)
  const stakePts = STAKE_TIERS.find((s) => stakeCents >= s.cents)?.points ?? 0
  const adjust = clamp(Number(u.xt_adjust ?? 0), -100, 100)

  const score = clamp(community + execution + stakePts + adjust, 0, 100)
  let level = levelOf(score)
  const capped = r.overdue > 0 && level > 2
  if (capped) level = 2

  await db.prepare('UPDATE users SET xt_score = ?, xt_level = ?, xt_at = ? WHERE id = ?').bind(score, level, t, userId).run()

  return {
    score,
    level,
    name: TRUST_LEVELS[level].name,
    breakdown: { community, shares: sharePts, relays: relayPts, fakes: fakePts, cap: execution - raw, stake: stakePts, adjust },
    details: {
      trust_level: u.trust_level,
      good_shares: goodShares,
      admin_fakes: adminFakes,
      self_returns: selfReturns,
      relays: r,
      stake_cents: stakeCents,
      adjust_note: u.xt_note,
      capped,
    },
    computed_at: t,
  }
}

// 缓存里的等级（10 分钟内有效，过期就重算）
export async function trustLevel(db: D1Database, userId: number) {
  const row = await db
    .prepare('SELECT xt_level, xt_at FROM users WHERE id = ?')
    .bind(userId)
    .first<{ xt_level: number | null; xt_at: number | null }>()
  if (row && row.xt_level !== null && row.xt_at !== null && Date.now() - row.xt_at < CACHE_MS) return row.xt_level
  const r = await computeTrust(db, userId)
  return r?.level ?? 2
}

// 这个人现在受到的信用限制/优待。信用等级不生效时一律按「普通」。
export async function trustEffects(db: D1Database, userId: number): Promise<TrustEffects & { enforced: boolean }> {
  const enforced = await trustEnforced(db)
  if (!enforced) return { ...NORMAL, enforced }
  const level = await trustLevel(db, userId)
  return { ...TRUST_LEVELS[clamp(level, 0, 4)], enforced }
}

export function restrictedMessage(e: TrustEffects, what: 'share' | 'claim') {
  return `你的 Exchange Trust 信用等级是「${e.name}」，暂时不能${what === 'share' ? '分享' : '领取'}。在「信用」页能看到原因和怎么恢复。`
}

// 按信用等级调整每日上限（至少 1）
export const scaledLimit = (limit: number, e: TrustEffects) => Math.max(1, Math.floor((limit * e.limit_pct) / 100))

// 按信用等级减免接力押金：良好减半，优秀免押金
// 减免后向上取整到整 LDC（押金本来是整数时），不让信用减免凭空造出 2.5 这种带小数的金额。
// 这里只决定「下单时」收多少：下单后的金额存在押金单上，之后付款核对、领码、退款都只认那张单上的数，信用变了也不影响。
export function withTrustDeposit<T extends { deposit: number | null }>(rules: T, e: TrustEffects): T {
  if (rules.deposit === null || e.deposit_pct >= 100) return rules
  if (e.deposit_pct <= 0) return { ...rules, deposit: null }
  const raw = (rules.deposit * e.deposit_pct) / 100
  const d = rules.deposit % 100 === 0 ? Math.ceil(raw / 100) * 100 : Math.round(raw)
  return { ...rules, deposit: d > 0 ? Math.min(d, rules.deposit) : null }
}

// 分享者的贡献奖励按信用等级发多少（百分比）
export async function rewardPctFor(db: D1Database, sharerId: number) {
  return (await trustEffects(db, sharerId)).reward_pct
}

// ---------- LDC（和接力押金同一个商户） ----------

const ldcConfigured = (env: Env) => Boolean(env.LDC_CLIENT_ID && env.LDC_CLIENT_SECRET)
const cents = (n: number) => (n / 100).toFixed(2)
const epayBase = (env: Env) => `${(env.LDC_BASE || 'https://credit.linux.do').replace(/\/+$/, '')}/epay`

function epaySign(params: Record<string, string>, secret: string) {
  const s = Object.keys(params)
    .filter((k) => params[k] !== '' && k !== 'sign' && k !== 'sign_type')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return createHash('md5').update(s + secret, 'utf8').digest('hex')
}

type StakeRow = {
  id: string
  user_id: number
  amount_cents: number
  status: string
  trade_no: string | null
  release_at: number | null
}

// 退一笔信用押金。先改成 refunding 再调 LDC，状态不对就不调，不会重复退。
export async function refundStake(env: Env, id: string, from: string[]) {
  const t = Date.now()
  const lock = await env.DB.prepare(
    `UPDATE trust_stakes SET status = 'refunding', attempts = attempts + 1, updated_at = ?1
      WHERE id = ?2 AND status IN (SELECT value FROM json_each(?3)) AND trade_no IS NOT NULL`,
  )
    .bind(t, id, JSON.stringify(from))
    .run()
  if (!lock.meta.changes) return { ok: false as const, skipped: true as const, error: '这笔信用押金现在不能退' }
  const s = await env.DB.prepare('SELECT * FROM trust_stakes WHERE id = ?').bind(id).first<StakeRow>()
  let error: string | null = null
  try {
    const res = await fetch(`${epayBase(env)}/api.php`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        act: 'refund',
        pid: env.LDC_CLIENT_ID!,
        key: env.LDC_CLIENT_SECRET!,
        trade_no: s!.trade_no!,
        money: cents(s!.amount_cents),
      }),
    })
    const data = (await res.json().catch(() => null)) as { code?: number | string; msg?: string } | null
    if (Number(data?.code) !== 1) error = (data?.msg || `LDC 返回 ${res.status}`).slice(0, 300)
  } catch (e) {
    error = `连不上 LDC：${String(e).slice(0, 200)}`
  }
  const done = Date.now()
  if (error) {
    await env.DB.prepare("UPDATE trust_stakes SET status = 'refund_failed', error = ?, updated_at = ? WHERE id = ?")
      .bind(error, done, id)
      .run()
  } else {
    await env.DB.prepare(
      "UPDATE trust_stakes SET status = 'refunded', error = NULL, refunded_at = ?, updated_at = ? WHERE id = ?",
    )
      .bind(done, done, id)
      .run()
  }
  // 押金没了，加分也跟着变
  await env.DB.prepare('UPDATE users SET xt_at = NULL WHERE id = ?').bind(s!.user_id).run()
  return error ? { ok: false as const, error } : { ok: true as const }
}

const HOLD_MESSAGE = '有领了 48 小时还没补的接力码，补上后自动退回'

// 定时任务：到期的信用押金自动退回；顺便重算一批过期的信用缓存
export async function runTrustJobs(env: Env, limit = 25) {
  const out = { refunded: 0, failed: 0, held: 0, recomputed: 0 }
  const t = Date.now()
  if (ldcConfigured(env)) {
    const { results } = await env.DB.prepare(
      "SELECT id, user_id FROM trust_stakes WHERE status = 'paid' AND closed_at IS NULL AND release_at <= ? ORDER BY release_at LIMIT ?",
    )
      .bind(t, limit)
      .all<{ id: string; user_id: number }>()
    for (const s of results) {
      const rep = await computeTrust(env.DB, s.user_id, t)
      if (rep && rep.details.relays.overdue > 0) {
        out.held++
        await env.DB.prepare('UPDATE trust_stakes SET error = ?, updated_at = ? WHERE id = ? AND status = ?')
          .bind(HOLD_MESSAGE, t, s.id, 'paid')
          .run()
        continue
      }
      const r = await refundStake(env, s.id, ['paid'])
      if (r.ok) out.refunded++
      else if (!('skipped' in r)) out.failed++
    }
  }
  const { results: stale } = await env.DB.prepare(
    'SELECT id FROM users WHERE xt_at IS NULL OR xt_at < ? ORDER BY last_login_at DESC LIMIT 50',
  )
    .bind(t - 60 * 60 * 1000)
    .all<{ id: number }>()
  for (const u of stale) {
    await computeTrust(env.DB, u.id, t)
    out.recomputed++
  }
  return out
}

// LDC 付款回调里 out_trade_no 以 stk- 开头的走这里（签名、商户号、交易状态已经在调用方验过）
export async function handleStakeNotify(c: Context<AppEnv>, q: Record<string, string>) {
  const s = await c.env.DB.prepare('SELECT id, amount_cents FROM trust_stakes WHERE id = ?')
    .bind(q.out_trade_no ?? '')
    .first<{ id: string; amount_cents: number }>()
  // 金额按数值比（"10" 和 "10.00" 是同一笔），以下单时存的为准
  if (!s || moneyCents(q.money) !== s.amount_cents) {
    console.warn('ldc notify rejected: stake', q.out_trade_no)
    return c.text('fail', 400)
  }
  await settleStake(c.env, s.id, q.trade_no || null)
  return c.text('success')
}

// 信用押金付款成功：记为已付，5 天后到期（金额已经由调用方核对过）
export async function settleStake(env: Env, id: string, tradeNo: string | null) {
  const s = await env.DB.prepare('SELECT user_id FROM trust_stakes WHERE id = ?').bind(id).first<{ user_id: number }>()
  if (!s) return false
  const t = Date.now()
  const [r] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE trust_stakes SET status = 'paid', trade_no = ?, paid_at = ?, release_at = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`,
    ).bind(tradeNo, t, t + STAKE_PERIOD_MS, t, id),
    env.DB.prepare('UPDATE users SET xt_at = NULL WHERE id = ?').bind(s.user_id),
  ])
  return (r?.meta.changes ?? 0) > 0
}

// ---------- 用户接口 /api/trust ----------

const fail = (c: Context<AppEnv>, status: 400 | 401 | 403 | 404 | 409 | 429, error: string, message: string) =>
  c.json({ error, message }, status)

const intIn = (v: unknown, min: number, max: number) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null
}

function levelsForClient() {
  return TRUST_LEVELS.map((l) => ({ ...l, max: TRUST_LEVELS[l.level + 1]?.min ? TRUST_LEVELS[l.level + 1].min - 1 : 100 }))
}

const STAKE_COLUMNS = 'id, amount_cents, status, error, created_at, paid_at, release_at, refunded_at'

export const trustApp = new Hono<AppEnv>()

trustApp.get('/me', async (c) => {
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const db = c.env.DB
  const [report, enforced, stakes] = await Promise.all([
    computeTrust(db, user.id),
    trustEnforced(db),
    db
      .prepare(`SELECT ${STAKE_COLUMNS} FROM trust_stakes WHERE user_id = ? AND status <> 'pending' ORDER BY created_at DESC LIMIT 50`)
      .bind(user.id)
      .all(),
  ])
  const effects = enforced ? TRUST_LEVELS[report!.level] : NORMAL
  return c.json({
    trust: report,
    effects,
    enforced,
    levels: levelsForClient(),
    stake_tiers: [...STAKE_TIERS].reverse(),
    stake_period_days: STAKE_PERIOD_MS / DAY,
    stakes: stakes.results,
    ldc_configured: ldcConfigured(c.env),
  })
})

// 交信用押金：生成 LINUX DO Credit 付款链接，付完 LDC 回调 /api/ldc/notify
trustApp.post('/stakes', async (c) => {
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  if (user.linuxdo_id < 0) return fail(c, 403, 'test_account', '测试账号不能交信用押金')
  const body = await c.req.json<{ amount_cents?: unknown }>().catch(() => null)
  const amount = intIn(body?.amount_cents, STAKE_MIN_CENTS, STAKE_MAX_CENTS)
  if (amount === null) return fail(c, 400, 'bad_amount', '信用押金需要 1 到 10000 LDC，最多两位小数')
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '站点还没接上 LINUX DO Credit，暂时交不了押金')
  const db = c.env.DB
  const t = Date.now()
  const [active, recent] = await Promise.all([
    db
      .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM trust_stakes WHERE user_id = ? AND status = 'paid'")
      .bind(user.id)
      .first<{ cents: number }>(),
    db
      .prepare("SELECT COUNT(*) AS n FROM trust_stakes WHERE user_id = ? AND status = 'pending' AND created_at > ?")
      .bind(user.id, t - DAY)
      .first<{ n: number }>(),
  ])
  if ((active?.cents ?? 0) + amount > STAKE_MAX_CENTS) {
    return fail(c, 409, 'stake_limit', '正在生效的信用押金合计最多 10000 LDC')
  }
  if ((recent?.n ?? 0) >= 10) return fail(c, 429, 'too_many_orders', '24 小时内开了太多没付的押金单，晚点再试')
  const id = `stk-${crypto.randomUUID()}`
  await db
    .prepare(
      `INSERT INTO trust_stakes (id, user_id, amount_cents, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(id, user.id, amount, t, t)
    .run()
  const origin = new URL(c.req.url).origin
  const params: Record<string, string> = {
    pid: c.env.LDC_CLIENT_ID!,
    type: 'epay',
    name: 'Exchange Trust 信用押金（5 天后自动退回）',
    money: cents(amount),
    out_trade_no: id,
    notify_url: `${origin}/api/ldc/notify`,
    return_url: `${origin}/#trust`,
    sign_type: 'MD5',
  }
  params.sign = epaySign(params, c.env.LDC_CLIENT_SECRET!)
  return c.json({ url: `${epayBase(c.env)}/pay/submit.php?${new URLSearchParams(params)}`, id, amount_cents: amount })
})

// 协管：信用「优秀」的人看待处理的无效反馈（不显示码和用户名，跟自己有关的不显示）
trustApp.get('/reviews', async (c) => {
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const e = await trustEffects(c.env.DB, user.id)
  if (!e.can_moderate) return fail(c, 403, 'not_moderator', '信用等级达到「优秀」才能参与协管')
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.reason, r.self_return, r.created_at, p.name AS product, p.mode,
            (SELECT COUNT(*) FROM claims y WHERE y.code_id = r.code_id) AS used,
            (SELECT COUNT(*) FROM reports z WHERE z.code_id = r.code_id) AS reports_on_code,
            (SELECT COUNT(*) FROM trust_reviews v WHERE v.report_id = r.id AND v.opinion = 'fake') AS fake_votes,
            (SELECT COUNT(*) FROM trust_reviews v WHERE v.report_id = r.id AND v.opinion = 'ok') AS ok_votes,
            m.opinion AS my_opinion
       FROM reports r
       JOIN products p ON p.key = r.product_key
       LEFT JOIN trust_reviews m ON m.report_id = r.id AND m.user_id = ?1
      WHERE r.status = 'open' AND r.reporter_id <> ?1 AND r.sharer_id <> ?1
      ORDER BY r.created_at LIMIT 100`,
  )
    .bind(user.id)
    .all()
  return c.json({ reports: results })
})

trustApp.post('/reviews/:id', async (c) => {
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const e = await trustEffects(c.env.DB, user.id)
  if (!e.can_moderate) return fail(c, 403, 'not_moderator', '信用等级达到「优秀」才能参与协管')
  const body = await c.req.json<{ opinion?: unknown; note?: unknown }>().catch(() => null)
  const opinion = body?.opinion === 'fake' || body?.opinion === 'ok' ? body.opinion : null
  if (!opinion) return fail(c, 400, 'bad_opinion', '只能选「像假码」或「码没问题」')
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 200) || null : null
  const r = await c.env.DB.prepare(
    "SELECT reporter_id, sharer_id FROM reports WHERE id = ? AND status = 'open'",
  )
    .bind(c.req.param('id'))
    .first<{ reporter_id: number; sharer_id: number }>()
  if (!r) return fail(c, 404, 'not_found', '这条反馈不存在或已处理')
  if (r.reporter_id === user.id || r.sharer_id === user.id) return fail(c, 403, 'involved', '跟自己有关的反馈不能给意见')
  await c.env.DB.prepare(
    `INSERT INTO trust_reviews (report_id, user_id, opinion, note, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(report_id, user_id) DO UPDATE SET opinion = excluded.opinion, note = excluded.note, created_at = excluded.created_at`,
  )
    .bind(c.req.param('id'), user.id, opinion, note, Date.now())
    .run()
  return c.json({ ok: true })
})

// ---------- 管理接口 /api/admin/trust ----------

export const trustAdmin = new Hono<AppEnv>()

trustAdmin.use('*', async (c, next) => {
  const u = c.get('user')
  if (!u) return fail(c, 401, 'login_required', '请先登录')
  if (!u.is_admin) return fail(c, 403, 'not_admin', '只有管理员能用')
  await next()
})

trustAdmin.get('/settings', async (c) => {
  return c.json({ enforce: await trustEnforced(c.env.DB), levels: levelsForClient(), ldc_configured: ldcConfigured(c.env) })
})

trustAdmin.put('/settings', async (c) => {
  const body = await c.req.json<{ enforce?: unknown }>().catch(() => null)
  if (typeof body?.enforce !== 'boolean') return fail(c, 400, 'bad_body', '请求格式不对')
  await c.env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('trust_enforce', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(body.enforce ? '1' : '0')
    .run()
  return c.json({ enforce: body.enforce })
})

// 用户列表（用缓存的分数；没算过的显示空，点开会重算）
trustAdmin.get('/users', async (c) => {
  const page = pageOf(c.req)
  const q = (c.req.query('q') ?? '').trim()
  const like = q ? `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%` : ''
  const sort = c.req.query('sort') === 'high' ? 'DESC' : 'ASC'
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.username, u.avatar_url, u.trust_level, u.xt_score, u.xt_level, u.xt_at, u.xt_adjust, u.xt_note,
            (SELECT COALESCE(SUM(amount_cents), 0) FROM trust_stakes s WHERE s.user_id = u.id AND s.status = 'paid') AS stake_cents
       FROM users u
      WHERE ?1 = '' OR u.username LIKE ?1 ESCAPE '\\'
      ORDER BY u.xt_score IS NULL, u.xt_score ${sort}, u.last_login_at DESC, u.id
      LIMIT ?2 OFFSET ?3`,
  )
    .bind(like, page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ users: rows, has_more, next_offset })
})

trustAdmin.get('/users/:id', async (c) => {
  const report = await computeTrust(c.env.DB, Number(c.req.param('id')))
  if (!report) return fail(c, 404, 'not_found', '没有这个用户')
  const { results: stakes } = await c.env.DB.prepare(
    `SELECT ${STAKE_COLUMNS} FROM trust_stakes WHERE user_id = ? AND status <> 'pending' ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(Number(c.req.param('id')))
    .all()
  return c.json({ trust: report, stakes })
})

// 手动加减分：-100 到 +100，带备注；0 = 取消调整
trustAdmin.put('/users/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json<{ adjust?: unknown; note?: unknown }>().catch(() => null)
  const adjust = intIn(body?.adjust, -100, 100)
  if (adjust === null) return fail(c, 400, 'bad_adjust', '调整分数需要 -100 到 100 的整数')
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 200) || null : null
  const r = await c.env.DB.prepare(
    'UPDATE users SET xt_adjust = ?, xt_note = ?, xt_adjusted_at = ?, xt_adjusted_by = ? WHERE id = ?',
  )
    .bind(adjust, note, Date.now(), c.get('user')!.id, id)
    .run()
  if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这个用户')
  return c.json({ trust: await computeTrust(c.env.DB, id) })
})

// 全部重算（用户多时分批：每次最多 300 个，返回还剩多少）
trustAdmin.post('/recompute', async (c) => {
  const t = Date.now()
  const { results } = await c.env.DB.prepare(
    'SELECT id FROM users WHERE xt_at IS NULL OR xt_at < ? ORDER BY id LIMIT 300',
  )
    .bind(t - 1000)
    .all<{ id: number }>()
  for (const u of results) await computeTrust(c.env.DB, u.id, t)
  const left = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE xt_at IS NULL OR xt_at < ?')
    .bind(t - 1000)
    .first<{ n: number }>()
  return c.json({ recomputed: results.length, left: left?.n ?? 0 })
})

trustAdmin.get('/stakes', async (c) => {
  const page = pageOf(c.req)
  const status = c.req.query('status') ?? 'all'
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.user_id, s.amount_cents, s.status, s.trade_no, s.error, s.attempts, s.created_at, s.paid_at,
            s.release_at, s.refunded_at, s.closed_at, u.username, u.avatar_url
       FROM trust_stakes s JOIN users u ON u.id = s.user_id
      WHERE s.status <> 'pending' AND (?1 = 'all' OR s.status = ?1)
      ORDER BY s.created_at DESC, s.id LIMIT ?2 OFFSET ?3`,
  )
    .bind(status, page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ stakes: rows, has_more, next_offset })
})

// 提前退回 / 退款失败后重试
trustAdmin.post('/stakes/:id/refund', async (c) => {
  if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '还没设置 LDC 商户凭证')
  const r = await refundStake(c.env, c.req.param('id'), ['paid', 'refund_failed'])
  if (!r.ok) return fail(c, 409, 'refund_failed', `退款没成功：${r.error}`)
  return c.json({ ok: true })
})

// 手动关闭异常 LDC 信用押金订单（如 LDC 提示“订单不存在或已完成”），关闭后系统不再尝试
trustAdmin.post('/stakes/:id/close', async (c) => {
  const id = c.req.param('id')
  const s = await c.env.DB.prepare('SELECT id, user_id, status, error, closed_at FROM trust_stakes WHERE id = ?')
    .bind(id)
    .first<{ id: string; user_id: number; status: string; error: string | null; closed_at: number | null }>()
  if (!s) return fail(c, 404, 'not_found', '没有这笔信用押金')
  if (s.closed_at) return c.json({ ok: true })
  if (s.status === 'refunded' || s.status === 'forfeited') {
    return fail(c, 409, 'already_terminal', '这笔信用押金已是终态，无需关闭')
  }
  const t = Date.now()
  const note = s.error ? `${s.error}（管理员已关闭此订单，不再尝试）` : '管理员已关闭此订单，系统不再尝试'
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE trust_stakes SET closed_at = ?, error = ?, updated_at = ? WHERE id = ?').bind(t, note.slice(0, 300), t, id),
    c.env.DB.prepare('UPDATE users SET xt_at = NULL WHERE id = ?').bind(s.user_id),
  ])
  return c.json({ ok: true })
})

trustAdmin.post('/stakes/:id/forfeit', async (c) => {
  const s = await c.env.DB.prepare('SELECT user_id FROM trust_stakes WHERE id = ?')
    .bind(c.req.param('id'))
    .first<{ user_id: number }>()
  const r = await c.env.DB.prepare(
    "UPDATE trust_stakes SET status = 'forfeited', updated_at = ? WHERE id = ? AND status IN ('paid', 'refund_failed')",
  )
    .bind(Date.now(), c.req.param('id'))
    .run()
  if (!r.meta.changes || !s) return fail(c, 409, 'not_forfeitable', '只有生效中或退款失败的信用押金能没收')
  await c.env.DB.prepare('UPDATE users SET xt_at = NULL WHERE id = ?').bind(s.user_id).run()
  return c.json({ ok: true })
})

// 立刻处理到期的信用押金（定时任务每 10 分钟也会跑）
trustAdmin.post('/run', async (c) => c.json(await runTrustJobs(c.env)))

// 协管意见：待处理的反馈里有人给过意见的
trustAdmin.get('/reviews', async (c) => {
  const page = pageOf(c.req)
  const { results } = await c.env.DB.prepare(
    `SELECT v.report_id, v.opinion, v.note, v.created_at, u.username, u.avatar_url,
            p.name AS product, r.reason, r.status AS report_status
       FROM trust_reviews v
       JOIN reports r ON r.id = v.report_id
       JOIN products p ON p.key = r.product_key
       JOIN users u ON u.id = v.user_id
      ORDER BY r.status = 'open' DESC, v.created_at DESC, v.report_id, v.user_id
      LIMIT ?1 OFFSET ?2`,
  )
    .bind(page.limit + 1, page.offset)
    .all()
  const { rows, has_more, next_offset } = paged(results, page)
  return c.json({ reviews: rows, has_more, next_offset })
})

// ---------- 只在本地测试用（DEV_LOGIN=1）：把信用押金的到期时间提前，模拟 5 天过去 ----------

export const trustDev = new Hono<AppEnv>()

trustDev.post('/age-stakes', async (c) => {
  if (c.env.DEV_LOGIN !== '1') return c.notFound()
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const r = await c.env.DB.prepare(
    "UPDATE trust_stakes SET release_at = ?, paid_at = paid_at - ? WHERE user_id = ? AND status = 'paid'",
  )
    .bind(Date.now() - 1000, STAKE_PERIOD_MS, user.id)
    .run()
  return c.json({ aged: r.meta.changes })
})

// 把我还没付的押金单（接力押金、信用押金）的下单时间往前挪 10 分钟，测补认漏单
trustDev.post('/age-orders', async (c) => {
  if (c.env.DEV_LOGIN !== '1') return c.notFound()
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const ms = 10 * 60 * 1000
  const [a, b] = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE relay_deposits SET created_at = created_at - ? WHERE user_id = ? AND status = 'pending'").bind(ms, user.id),
    c.env.DB.prepare("UPDATE trust_stakes SET created_at = created_at - ? WHERE user_id = ? AND status = 'pending'").bind(ms, user.id),
  ])
  return c.json({ aged: (a?.meta.changes ?? 0) + (b?.meta.changes ?? 0) })
})

// 把我领的接力码的领取时间往前挪 hours 小时，测补码时效
trustDev.post('/age-claims', async (c) => {
  if (c.env.DEV_LOGIN !== '1') return c.notFound()
  const user = c.get('user')
  if (!user) return fail(c, 401, 'login_required', '请先登录')
  const body = await c.req.json<{ hours?: number }>().catch(() => null)
  const ms = Math.max(0, Number(body?.hours ?? 0)) * HOUR
  const r = await c.env.DB.prepare('UPDATE claims SET claimed_at = claimed_at - ? WHERE user_id = ?').bind(ms, user.id).run()
  await c.env.DB.prepare('UPDATE users SET xt_at = NULL WHERE id = ?').bind(user.id).run()
  return c.json({ aged: r.meta.changes })
})
