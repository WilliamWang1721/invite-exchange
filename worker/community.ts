// 新手引导、贡献排行榜、感谢打赏。
// 单独放一个文件，主文件里只有三处接入：mountCommunity(app, admin)、/ldc/notify 里转给 handleTipNotify、定时任务里 runTipForwards。
import type { Context, Hono } from 'hono'
import { createHash } from 'node:crypto'
import type { AppEnv, Env } from './index'
import { ldcDistribute } from './ldc'
import { dispatchUserNotify } from './extras'
import { sendLinuxdoForumDm } from './mapp'
import { pageOf, paged } from './paging'

const now = () => Date.now()
const DAY = 24 * 60 * 60 * 1000
const cents = (n: number) => (n / 100).toFixed(2)

/** 打赏金额：最少 1 LDC，最多 10000 LDC（单位：分） */
export const TIP_MIN_CENTS = 100
export const TIP_MAX_CENTS = 1_000_000
/** 24 小时内最多开几张没付的打赏单 */
const TIP_PENDING_PER_DAY = 10
/** 转给贡献者失败后自动重试几次（之后等管理员手动重试）。第一次转交不算在内，所以最多一共调 1 + 5 次 */
const TIP_FORWARD_RETRIES = 5
/** 排行榜缓存（秒）；有人改展示设置时马上清掉 */
const BOARD_TTL_MS = 30_000
const BOARD_SIZE = 50

type Ctx = Context<AppEnv>

function fail(c: Ctx, status: 400 | 401 | 403 | 404 | 409 | 429, error: string, message: string) {
  return c.json({ error, message }, status)
}

function ldcConfigured(env: Env) {
  return Boolean(env.LDC_CLIENT_ID && env.LDC_CLIENT_SECRET)
}

const epayBase = (env: Env) => `${(env.LDC_BASE || 'https://credit.linux.do').replace(/\/+$/, '')}/epay`

// 和主文件里同一套易支付签名：去掉空值和 sign / sign_type，按键名排序拼成 k=v&k=v，末尾接密钥，取 MD5
function epaySign(params: Record<string, string>, secret: string) {
  const s = Object.keys(params)
    .filter((k) => params[k] !== '' && k !== 'sign' && k !== 'sign_type')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return createHash('md5').update(s + secret, 'utf8').digest('hex')
}

/** 用户填的 LDC 金额（可以带两位小数）转成分；不合法返回 null */
export function parseTipAmount(v: unknown): number | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null
  const [int, dec = ''] = s.split('.')
  return Number(int) * 100 + Number(dec.padEnd(2, '0'))
}

// ---------- 偏好（引导看过没、是否上排行榜） ----------

type Prefs = { onboarded: boolean; show_on_leaderboard: boolean; accept_tips: boolean; tip_url: string | null; ldc_receive_target: string | null }

export function validTipUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null
  try {
    const u = new URL(value.trim())
    if (u.origin !== 'https://credit.linux.do' || u.username || u.password || u.hash || u.pathname !== '/paying/online') return null
    const token = u.searchParams.get('token')
    if (!token || !/^[A-Za-z0-9_-]{1,200}$/.test(token) || [...u.searchParams].length !== 1) return null
    return u.toString()
  } catch {
    return null
  }
}

/** 只向领取者提供仍接受打赏的真实分享者的链接；不生成本站收款订单。 */
export async function contributorTipUrl(db: D1Database, userId: number, claimId: string): Promise<string | null> {
  const row = await db.prepare(
    `SELECT pr.tip_url FROM claims x
       JOIN users u ON u.id = x.sharer_id JOIN user_prefs pr ON pr.user_id = u.id
      WHERE x.id = ? AND x.user_id = ? AND x.void_at IS NULL
        AND x.sharer_id <> x.user_id AND u.linuxdo_id > 0 AND pr.accept_tips = 1`,
  ).bind(claimId, userId).first<{ tip_url: string | null }>()
  return validTipUrl(row?.tip_url)
}

async function getPrefs(db: D1Database, userId: number): Promise<Prefs> {
  const row = await db
    .prepare('SELECT onboarded_at, show_on_leaderboard, accept_tips, tip_url, ldc_receive_target FROM user_prefs WHERE user_id = ?')
    .bind(userId)
    .first<{ onboarded_at: number | null; show_on_leaderboard: number; accept_tips: number; tip_url: string | null; ldc_receive_target: string | null }>()
  return { onboarded: Boolean(row?.onboarded_at), show_on_leaderboard: row?.show_on_leaderboard === 1,
    accept_tips: row?.accept_tips === 1, tip_url: row?.tip_url ?? null, ldc_receive_target: row?.ldc_receive_target ?? row?.tip_url ?? null }
}

// ---------- 排行榜 ----------

type BoardRange = 'all' | '30d'
type BoardEntry = { rank: number; username: string; avatar_url: string | null; contributions: number; codes: number }
let boardCache: Partial<Record<BoardRange, { at: number; entries: BoardEntry[] }>> = {}

/** 贡献 = 自己分享的码被别人领走的次数（作废的领取不算）。只算勾选了展示的真实 LinuxDO 账号。 */
async function loadBoard(db: D1Database, range: BoardRange): Promise<BoardEntry[]> {
  const hit = boardCache[range]
  if (hit && now() - hit.at < BOARD_TTL_MS) return hit.entries
  const since = range === '30d' ? now() - 30 * DAY : 0
  const { results } = await db
    .prepare(
      `SELECT u.username, u.avatar_url, COUNT(x.id) AS contributions, COUNT(DISTINCT x.code_id) AS codes
         FROM user_prefs pr
         JOIN users u ON u.id = pr.user_id
         JOIN claims x ON x.sharer_id = u.id AND x.void_at IS NULL AND x.claimed_at >= ?1
        WHERE pr.show_on_leaderboard = 1 AND u.linuxdo_id > 0
        GROUP BY u.id
        ORDER BY contributions DESC, MIN(x.claimed_at) ASC, u.id ASC
        LIMIT ?2`,
    )
    .bind(since, BOARD_SIZE)
    .all<Omit<BoardEntry, 'rank'>>()
  const entries = results.map((r, i) => ({ rank: i + 1, ...r }))
  boardCache[range] = { at: now(), entries }
  return entries
}

async function myBoardStats(db: D1Database, userId: number, range: BoardRange) {
  const since = range === '30d' ? now() - 30 * DAY : 0
  const mine = await db
    .prepare('SELECT COUNT(*) AS n FROM claims WHERE sharer_id = ? AND void_at IS NULL AND claimed_at >= ?')
    .bind(userId, since)
    .first<{ n: number }>()
  return mine?.n ?? 0
}

// ---------- 打赏 ----------

type TipRow = {
  id: string
  from_user_id: number
  target: 'sharer' | 'platform'
  to_user_id: number | null
  claim_id: string | null
  product_key: string | null
  amount_cents: number
  status: string
  attempts: number
}

type WaitUntil = ((p: Promise<unknown>) => void) | undefined

/** /api/ldc/notify 收到 tip- 开头的单号时转到这里（签名、商户号、交易状态已在主文件里核对过） */
export async function handleTipNotify(c: Ctx, q: Record<string, string>, waitUntil: WaitUntil) {
  const tip = await c.env.DB.prepare('SELECT * FROM tips WHERE id = ?').bind(q.out_trade_no ?? '').first<TipRow>()
  if (!tip || q.money !== cents(tip.amount_cents)) {
    console.warn('ldc notify rejected:', tip ? 'money' : 'order', q.out_trade_no)
    return c.text('fail', 400)
  }
  const t = now()
  const r = await c.env.DB.prepare(
    "UPDATE tips SET status = 'paid', trade_no = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(q.trade_no ?? null, t, t, tip.id)
    .run()
  // 打赏给贡献者：马上转过去（失败的话定时任务会重试）
  if (r.meta.changes && tip.target === 'sharer') {
    const job = runTipForwards(c.env, 5, [tip.id])
    if (waitUntil) waitUntil(job)
    else await job
  }
  return c.text('success')
}

/** 把已付的「打赏贡献者」从站长商户转给分享者。每笔先原子地改成 forwarding 再调 LDC，不会重复转。 */
export async function runTipForwards(env: Env, limit = 25, only?: string[]) {
  const out = { forwarded: 0, failed: 0 }
  if (!ldcConfigured(env)) return out
  const t = now()
  // 上次转到一半中断的：放回 paid，用同一个单号重发。已经到账的会被 LDC 拒绝，ldcDistribute 查单确认后记为已转
  await env.DB.prepare("UPDATE tips SET status = 'paid', updated_at = ?1 WHERE status = 'forwarding' AND updated_at < ?2")
    .bind(t, t - 10 * 60 * 1000)
    .run()
  const { results } = await env.DB.prepare(
    `SELECT y.id, y.amount_cents, y.status, y.attempts, y.trade_no, y.from_user_id, y.refunded_at,
            u.linuxdo_id, u.username, f.username AS from_username, p.name AS product
       FROM tips y
       JOIN users u ON u.id = y.to_user_id
       JOIN users f ON f.id = y.from_user_id
       LEFT JOIN products p ON p.key = y.product_key
      WHERE y.target = 'sharer'
        AND y.refunded_at IS NULL
        AND y.closed_at IS NULL
        AND (y.status = 'paid'
             OR (y.status = 'forward_failed' AND y.attempts <= ?1 AND y.updated_at < ?2 - y.attempts * 1800000))
        AND (?4 IS NULL OR y.id IN (SELECT value FROM json_each(?4)))
      ORDER BY y.paid_at
      LIMIT ?3`,
  )
    .bind(only ? 1_000_000 : TIP_FORWARD_RETRIES, only ? t + 1e12 : t, limit, only ? JSON.stringify(only) : null)
    .all<{
      id: string
      amount_cents: number
      attempts: number
      trade_no: string | null
      from_user_id: number
      refunded_at: number | null
      linuxdo_id: number
      username: string
      from_username: string
      product: string | null
    }>()

  for (const job of results) {
    const lock = await env.DB.prepare(
      "UPDATE tips SET status = 'forwarding', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('paid', 'forward_failed')",
    )
      .bind(now(), job.id)
      .run()
    if (!lock.meta.changes) continue
    const r = await ldcDistribute(env, {
      user_id: job.linuxdo_id,
      username: job.username,
      amount_cents: job.amount_cents,
      // 付款单号是 tip-…，转交用 fwd-tip-…，两边不撞
      out_trade_no: `fwd-${job.id}`,
      remark: `${job.from_username} 打赏了你，感谢你分享的${job.product ? ` ${job.product} ` : ''}邀请码`,
    })
    const tradeNo = r.tradeNo
    const error = r.error ?? null
    const done = now()
    if (tradeNo) {
      out.forwarded++
      await env.DB.prepare(
        "UPDATE tips SET status = 'forwarded', forward_trade_no = ?, error = NULL, forwarded_at = ?, updated_at = ? WHERE id = ?",
      )
        .bind(tradeNo, done, done, job.id)
        .run()
    } else {
      out.failed++
      const totalAttempts = job.attempts + 1
      await env.DB.prepare("UPDATE tips SET status = 'forward_failed', error = ?, updated_at = ? WHERE id = ?")
        .bind(error, done, job.id)
        .run()
      // 重试满 5 次（首次 + 5 次重试 = 6 次）仍转交失败：自动原路退回给打赏者，并发送站内消息 + LinuxDO 论坛私信
      if (!only && totalAttempts > TIP_FORWARD_RETRIES && job.trade_no) {
        let refundErr: string | null = null
        try {
          const rRes = await fetch(`${epayBase(env)}/api.php`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            signal: AbortSignal.timeout(10_000),
            body: new URLSearchParams({
              act: 'refund',
              pid: env.LDC_CLIENT_ID!,
              key: env.LDC_CLIENT_SECRET!,
              trade_no: job.trade_no,
              money: cents(job.amount_cents),
            }),
          })
          const rData = (await rRes.json().catch(() => null)) as { code?: number | string; msg?: string } | null
          if (Number(rData?.code) !== 1) refundErr = (rData?.msg || `LDC 退款返回 ${rRes.status}`).slice(0, 300)
        } catch (e) {
          refundErr = `连不上 LDC 退款接口：${String(e).slice(0, 200)}`
        }
        if (!refundErr) {
          const notice = `【打赏转交失败已自动退款】\n你打赏给 ${job.username}（${job.product ?? '邀请码分享'}）的 ${cents(job.amount_cents)} LDC，经系统自动重试 ${TIP_FORWARD_RETRIES} 次后仍未能转交成功（原因：${error ?? '对方账户无法收款'}），系统已将该笔款项原路退回至你的 LINUX DO Credit 账户，请注意查收。`
          const firstAdmin = (env.ADMIN_USERNAMES ?? '').split(/[,\s]+/).map((x) => x.trim().toLowerCase()).find(Boolean)
          const sysAdmin = firstAdmin
            ? await env.DB.prepare('SELECT id FROM users WHERE lower(username) = ? LIMIT 1').bind(firstAdmin).first<{ id: number }>()
            : null
          const senderId = sysAdmin?.id ?? job.from_user_id
          await env.DB.batch([
            env.DB.prepare(
              "UPDATE tips SET refunded_at = ?, refund_error = NULL, error = ?, updated_at = ? WHERE id = ?",
            ).bind(done, `重试 ${TIP_FORWARD_RETRIES} 次均转交失败，已自动原路退款`, done, job.id),
            env.DB.prepare(
              'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
            ).bind(crypto.randomUUID(), senderId, job.from_user_id, notice.slice(0, 1000), done),
          ])
          dispatchUserNotify(env.DB, job.from_user_id, '打赏转交失败已自动退款', notice)
          await sendLinuxdoForumDm(
            env,
            { userId: job.from_user_id, username: job.from_username },
            '打赏转交失败已自动退款',
            notice,
            '打赏退款',
          ).catch(() => {})
        } else {
          await env.DB.prepare('UPDATE tips SET refund_error = ?, updated_at = ? WHERE id = ?')
            .bind(refundErr, done, job.id)
            .run()
        }
      }
    }
  }
  return out
}

// ---------- 接口 ----------

export function mountCommunity(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // 我的偏好：引导看过没、是否在排行榜展示
  app.get('/my/prefs', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    return c.json(await getPrefs(c.env.DB, user.id))
  })

  app.post('/my/prefs', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const b = await c.req.json<{ onboarded?: unknown; show_on_leaderboard?: unknown; accept_tips?: unknown; tip_url?: unknown; ldc_receive_target?: unknown }>().catch(() => null)
    if (!b) return fail(c, 400, 'bad_body', '请求格式不对')
    const onboarded = b.onboarded === true
    const show = typeof b.show_on_leaderboard === 'boolean' ? (b.show_on_leaderboard ? 1 : 0) : null
    if (b.accept_tips !== undefined && typeof b.accept_tips !== 'boolean') return fail(c, 400, 'bad_tipping', '接受打赏开关必须是布尔值')
    const accept = typeof b.accept_tips === 'boolean' ? Number(b.accept_tips) : null
    const tipUrl = b.tip_url === undefined ? undefined : validTipUrl(b.tip_url)
    if (b.tip_url !== undefined && !tipUrl) return fail(c, 400, 'bad_tip_url', '请填写 LDC 在线收款链接：https://credit.linux.do/paying/online?token=…')
    if (accept === 1 || tipUrl !== undefined) {
      if (user.linuxdo_id <= 0) return fail(c, 409, 'not_ldc_user', '只有 LinuxDO 账号可以接受 LDC 打赏')
      const prefs = await getPrefs(c.env.DB, user.id)
      if (accept === 1 && !(tipUrl ?? prefs.tip_url)) return fail(c, 400, 'tip_url_required', '开启接受打赏前，请先填写自己的 LDC 收款链接')
    }
    const ldcReceiveTarget =
      b.ldc_receive_target === undefined
        ? null
        : typeof b.ldc_receive_target === 'string'
          ? b.ldc_receive_target.trim().slice(0, 300)
          : ''
    const t = now()
    await c.env.DB.prepare(
      `INSERT INTO user_prefs (user_id, onboarded_at, show_on_leaderboard, updated_at, accept_tips, tip_url, ldc_receive_target)
       VALUES (?1, CASE WHEN ?2 THEN ?4 END, COALESCE(?3, 0), ?4, COALESCE(?5, 0), ?6, ?7)
       ON CONFLICT(user_id) DO UPDATE SET
         onboarded_at = CASE WHEN ?2 THEN COALESCE(onboarded_at, ?4) ELSE onboarded_at END,
         show_on_leaderboard = COALESCE(?3, show_on_leaderboard),
         accept_tips = COALESCE(?5, accept_tips),
         tip_url = COALESCE(?6, tip_url),
         ldc_receive_target = CASE WHEN ?8 = 1 THEN ?7 ELSE COALESCE(?7, ldc_receive_target) END,
         updated_at = ?4`,
    )
      .bind(
        user.id,
        onboarded ? 1 : 0,
        show,
        t,
        accept,
        tipUrl ?? null,
        ldcReceiveTarget ?? tipUrl ?? null,
        b.ldc_receive_target !== undefined ? 1 : 0,
      )
      .run()
    // 不想展示了要马上生效
    if (show !== null) boardCache = {}
    return c.json(await getPrefs(c.env.DB, user.id))
  })

  // 贡献排行榜：只展示勾选了「允许展示」的用户
  app.get('/leaderboard', async (c) => {
    const range: BoardRange = c.req.query('range') === '30d' ? '30d' : 'all'
    const entries = await loadBoard(c.env.DB, range)
    const user = c.get('user')
    let me = null
    if (user) {
      const prefs = await getPrefs(c.env.DB, user.id)
      const contributions = await myBoardStats(c.env.DB, user.id, range)
      me = {
        show_on_leaderboard: prefs.show_on_leaderboard,
        contributions,
        rank: entries.find((e) => e.username === user.username)?.rank ?? null,
      }
    }
    return c.json({ range, entries, me })
  })

  // 贡献者直接用自己的链接；服务商建本站商户订单，付完 LDC 回调 /api/ldc/notify。
  app.post('/tips', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const b = await c.req.json<{ target?: unknown; claim_id?: unknown; amount?: unknown }>().catch(() => null)
    const target = b?.target === 'sharer' ? 'sharer' : b?.target === 'platform' ? 'platform' : null
    if (!target) return fail(c, 400, 'bad_target', '要选打赏给贡献者还是服务商')
    const db = c.env.DB
    if (target === 'sharer') {
      const claimId = typeof b?.claim_id === 'string' ? b.claim_id : ''
      const cl = await db
        .prepare(
          `SELECT x.sharer_id, x.void_at, u.linuxdo_id
             FROM claims x JOIN users u ON u.id = x.sharer_id
            WHERE x.id = ? AND x.user_id = ?`,
        )
        .bind(claimId, user.id)
        .first<{ sharer_id: number; void_at: number | null; linuxdo_id: number }>()
      if (!cl) return fail(c, 404, 'no_claim', '只能打赏你领到的码的分享者')
      if (cl.void_at) return fail(c, 409, 'claim_void', '这次领取已作废，不能打赏分享者')
      if (cl.sharer_id === user.id) return fail(c, 409, 'self', '不能打赏自己')
      if (cl.linuxdo_id <= 0) return fail(c, 409, 'not_ldc_user', '这位分享者不是 LinuxDO 账号，收不了 LDC')
      const url = await contributorTipUrl(db, user.id, claimId)
      if (!url) return fail(c, 409, 'tips_disabled', '这位贡献者尚未开启接受打赏')
      return c.json({ url, id: `direct-tip-${claimId}`, direct: true })
    }

    const amount = parseTipAmount(b?.amount)
    if (amount === null) return fail(c, 400, 'bad_amount', '金额要是数字，最多两位小数')
    if (amount < TIP_MIN_CENTS) return fail(c, 400, 'too_small', `打赏不能少于 ${cents(TIP_MIN_CENTS)} LDC`)
    if (amount > TIP_MAX_CENTS) return fail(c, 400, 'too_large', `单次打赏最多 ${cents(TIP_MAX_CENTS)} LDC`)
    if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '站点还没接上 LINUX DO Credit，暂时不能打赏')

    const t = now()
    const recent = await db
      .prepare("SELECT COUNT(*) AS n FROM tips WHERE from_user_id = ? AND status = 'pending' AND created_at > ?")
      .bind(user.id, t - DAY)
      .first<{ n: number }>()
    if ((recent?.n ?? 0) >= TIP_PENDING_PER_DAY) {
      return fail(c, 429, 'too_many_orders', '24 小时内开了太多没付的打赏单，晚点再试')
    }
    const id = `tip-${crypto.randomUUID()}`
    await db
      .prepare(
        `INSERT INTO tips (id, from_user_id, target, to_user_id, claim_id, product_key, amount_cents, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(id, user.id, target, null, null, null, amount, t, t)
      .run()
    const origin = new URL(c.req.url).origin
    const params: Record<string, string> = {
      pid: c.env.LDC_CLIENT_ID!,
      type: 'epay',
      name: '感谢打赏：DO Exchange',
      money: cents(amount),
      out_trade_no: id,
      notify_url: `${origin}/api/ldc/notify`,
      return_url: `${origin}/?tip=${encodeURIComponent(id)}`,
      sign_type: 'MD5',
    }
    params.sign = epaySign(params, c.env.LDC_CLIENT_SECRET!)
    return c.json({ url: `${epayBase(c.env)}/pay/submit.php?${new URLSearchParams(params)}`, id, amount_cents: amount })
  })

  // 付完跳回来时查一下这笔打赏的状态（只能查自己的）
  app.get('/tips/:id', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const tip = await c.env.DB.prepare(
      `SELECT y.id, y.target, y.amount_cents, y.status, u.username AS to_username
         FROM tips y LEFT JOIN users u ON u.id = y.to_user_id
        WHERE y.id = ? AND y.from_user_id = ?`,
    )
      .bind(c.req.param('id'), user.id)
      .first()
    if (!tip) return fail(c, 404, 'no_tip', '没有这笔打赏')
    return c.json({ tip })
  })

  // 管理员：打赏统计、最近的打赏、重试转交
  admin.get('/tips', async (c) => {
    const page = pageOf(c.req)
    // 统计只在第一页算，翻页时不重复算
    const summary = page.offset > 0 ? undefined : await c.env.DB.prepare(
      `SELECT
         (SELECT COALESCE(SUM(amount_cents), 0) FROM tips WHERE target = 'platform' AND status = 'paid') AS platform_cents,
         (SELECT COUNT(*) FROM tips WHERE target = 'platform' AND status = 'paid') AS platform_count,
         (SELECT COALESCE(SUM(amount_cents), 0) FROM tips WHERE target = 'sharer' AND status = 'forwarded') AS forwarded_cents,
         (SELECT COUNT(*) FROM tips WHERE target = 'sharer' AND status = 'forwarded') AS forwarded_count,
         (SELECT COALESCE(SUM(amount_cents), 0) FROM tips
           WHERE target = 'sharer' AND closed_at IS NULL AND status IN ('paid', 'forwarding', 'forward_failed')) AS owed_cents,
         (SELECT COUNT(*) FROM tips WHERE target = 'sharer' AND closed_at IS NULL AND status = 'forward_failed') AS failed_count`,
    ).first()
    const { results: tips } = await c.env.DB.prepare(
      `SELECT y.id, y.target, y.amount_cents, y.status, y.error, y.attempts, y.created_at, y.paid_at, y.forwarded_at, y.forward_trade_no, y.closed_at,
              f.username AS from_username, f.avatar_url AS from_avatar, u.username AS to_username, u.avatar_url AS to_avatar,
              p.name AS product
         FROM tips y
         JOIN users f ON f.id = y.from_user_id
         LEFT JOIN users u ON u.id = y.to_user_id
         LEFT JOIN products p ON p.key = y.product_key
        WHERE y.status <> 'pending'
        ORDER BY CASE WHEN y.status = 'forward_failed' AND y.closed_at IS NULL THEN 0 ELSE 1 END, COALESCE(y.paid_at, y.created_at) DESC, y.id
        LIMIT ?1 OFFSET ?2`,
    )
      .bind(page.limit + 1, page.offset)
      .all()
    const { rows, has_more, next_offset } = paged(tips, page)
    return c.json({ summary, tips: rows, has_more, next_offset, configured: ldcConfigured(c.env) })
  })

  admin.post('/tips/:id/retry', async (c) => {
    const id = c.req.param('id')
    const tip = await c.env.DB.prepare('SELECT status, target, closed_at FROM tips WHERE id = ?').bind(id).first<{ status: string; target: string; closed_at: number | null }>()
    if (!tip) return fail(c, 404, 'no_tip', '没有这笔打赏')
    if (tip.closed_at) return fail(c, 409, 'closed', '这笔打赏订单已被手动关闭')
    if (tip.target !== 'sharer' || !['paid', 'forward_failed'].includes(tip.status)) {
      return fail(c, 409, 'not_retryable', '只有付好了还没转出去、或转交失败的打赏能重试')
    }
    if (!ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '站点还没接上 LINUX DO Credit')
    const r = await runTipForwards(c.env, 1, [id])
    const after = await c.env.DB.prepare('SELECT status, error FROM tips WHERE id = ?').bind(id).first<{ status: string; error: string | null }>()
    return c.json({ ...r, status: after?.status, error: after?.error ?? null })
  })

  admin.post('/tips/:id/close', async (c) => {
    const id = c.req.param('id')
    const tip = await c.env.DB.prepare('SELECT id, status, error, closed_at FROM tips WHERE id = ?').bind(id).first<{ id: string; status: string; error: string | null; closed_at: number | null }>()
    if (!tip) return fail(c, 404, 'no_tip', '没有这笔打赏')
    if (tip.closed_at) return c.json({ ok: true })
    if (tip.status === 'forwarded') return fail(c, 409, 'already_terminal', '这笔打赏已完成转交，无需关闭')
    const t = now()
    const note = tip.error ? `${tip.error}（管理员已关闭此订单，不再尝试）` : '管理员已关闭此订单，系统不再尝试'
    await c.env.DB.prepare('UPDATE tips SET closed_at = ?, error = ?, updated_at = ? WHERE id = ?').bind(t, note.slice(0, 300), t, id).run()
    return c.json({ ok: true })
  })

}
