// 论坛私信通知：站内发生的事（排到了、押金、码被领、奖励、打赏、举报结果……）用 LINUX DO 私信告诉本人。
//
// 怎么发：管理员在后台用一个论坛账号（站长自己的或专门的通知号）授权一次「用户 API 密钥」，
// 服务器用它给用户发私信。每个用户一个私信会话：第一次新建，之后都回复在同一个会话里，
// 因为论坛对「每天新建私信」有上限（默认 20 个），回复没有这个上限。
//
// 事件从哪来：迁移 0025 的触发器在原有表变化时往 dm_events 记一笔（哪条代码路径改的都能记上），
// 这里只有「接力码快到放回期限」是按时间扫出来的。
//
// 什么时候发：定时任务（每 10 分钟）+ 任何请求之后顺手跑一次（最多 15 秒一次）。
//   - 排到你了 / 接力码快到期：马上发
//   - 其他：等几分钟攒一攒，同一个人的几件事合成一条私信；同一个人两条私信之间至少隔一段时间
//   - 全站每两条私信之间隔几秒（论坛发帖频率限制），论坛说太快了就整体暂停一会儿
//   - 每人每天有上限，超过的留到第二天；太旧的事（默认 2 天）不再发
//
// 用户在「我的 → 私信通知」里有总开关和分类开关，默认都开。
//
// 微应用的「排到时私信提醒我」（一次性许可，见 mapp.ts）还在：站点私信账号没连上、或者用户关了这一类时，用它兜底。
import type { Context, Hono } from 'hono'
import type { AppEnv, Env } from './index'

export type DmVars = {
  /** 论坛地址，默认 https://linux.do（不设时也会看 MAPP_FORUM_BASE） */
  FORUM_BASE?: string
  /** 发私信用的论坛「用户 API 密钥」。一般在后台「论坛私信」里点授权自动存进凭证，不用手填 */
  FORUM_PM_API_KEY?: string
  FORUM_PM_CLIENT_ID?: string
  /** 网站对外地址，私信里的链接用它 */
  PUBLIC_ORIGIN?: string
}
type DEnv = Env & DmVars & { MAPP_FORUM_BASE?: string; MAPP_AUDIENCE?: string }
type Ctx = Context<AppEnv>

const now = () => Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

// ---------- 通知类别 ----------

export const DM_CATEGORIES = [
  { key: 'queue', label: '排队轮到我、排到了没领', hint: '轮到你时马上发，30 分钟内要回来领' },
  { key: 'relay', label: '接力码放回提醒、断链', hint: '领了接力码快到放回期限时提醒' },
  { key: 'deposit', label: '押金到账、退回、退款失败', hint: '' },
  { key: 'claimed', label: '我分享的码被领走', hint: '短时间内被领多次会合成一条' },
  { key: 'thanks', label: '收到感谢和打赏', hint: '' },
  { key: 'reward', label: 'LDC 奖励到账', hint: '' },
  { key: 'report', label: '举报和处理结果', hint: '我的码被举报、我举报的有了结果' },
  { key: 'request', label: '产品申请审核结果', hint: '' },
  { key: 'trust', label: '信用押金', hint: '' },
  { key: 'admin', label: '管理员消息、反馈处理结果', hint: '' },
] as const
export type DmCategory = (typeof DM_CATEGORIES)[number]['key']
const CATEGORY_KEYS = DM_CATEGORIES.map((c) => c.key) as readonly string[]

const KIND_CATEGORY: Record<string, DmCategory> = {
  queue_turn: 'queue',
  queue_missed: 'queue',
  relay_return_due: 'relay',
  chain_broken: 'relay',
  deposit_paid: 'deposit',
  deposit_refunded: 'deposit',
  deposit_refund_failed: 'deposit',
  deposit_forfeited: 'deposit',
  deposit_notice: 'deposit',
  code_claimed: 'claimed',
  claim_thanked: 'thanks',
  tip_received: 'thanks',
  reward_sent: 'reward',
  code_reported: 'report',
  report_resolved: 'report',
  request_resolved: 'request',
  stake_paid: 'trust',
  stake_refunded: 'trust',
  stake_refund_failed: 'trust',
  stake_forfeited: 'trust',
  admin_message: 'admin',
  feedback_resolved: 'admin',
  appeal_resolved: 'admin',
}
/** 这几种马上发，不等合并 */
const URGENT = new Set(['queue_turn', 'relay_return_due', 'admin_message'])

// ---------- 频率（都可以在 settings 表里用 dm_ 开头的键覆盖，测试里设成 0） ----------

export const DM_LIMITS = {
  /** 普通通知攒多久再发（让同一时间的几件事合成一条） */
  batch_delay_ms: 3 * MIN,
  /** 同一个人两条普通私信至少隔多久（马上发的不受限） */
  user_gap_ms: 10 * MIN,
  /** 每人 24 小时最多几条（马上发的可以多到 hard 上限） */
  user_daily: 12,
  user_daily_hard: 20,
  /** 全站 24 小时最多新建几个私信会话（论坛默认每天 20 个，留点余量） */
  new_threads_daily: 18,
  /** 全站两条私信之间至少隔多久（论坛发帖频率限制默认 5 秒） */
  post_gap_ms: 6000,
  /** 一次最多发几条（定时任务） */
  per_run: 30,
  /** 多旧的事不再发 */
  stale_ms: 2 * DAY,
}
type Limits = typeof DM_LIMITS

async function limitsOf(db: D1Database): Promise<Limits> {
  const out = { ...DM_LIMITS }
  try {
    const { results } = await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'dm_%'").all<{ key: string; value: string }>()
    for (const r of results) {
      const k = r.key.slice(3) as keyof Limits
      const n = Number(r.value)
      if (k in out && Number.isFinite(n) && n >= 0) out[k] = n
    }
  } catch {
    // 没有 settings 表时用默认
  }
  return out
}

async function getSetting(db: D1Database, key: string) {
  return (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null
}
async function setSetting(db: D1Database, key: string, value: string) {
  await db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, value)
    .run()
}

// ---------- 用户设置 ----------

export type DmChannel = 'auto' | 'forum' | 'mapp'
export const DM_CHANNELS: DmChannel[] = ['auto', 'forum', 'mapp']
export type DmPrefs = { enabled: boolean; types: Record<DmCategory, boolean>; channel: DmChannel }

function defaultTypes() {
  return Object.fromEntries(CATEGORY_KEYS.map((k) => [k, true])) as Record<DmCategory, boolean>
}

export async function getDmPrefs(db: D1Database, userId: number): Promise<DmPrefs> {
  const row = await db
    .prepare('SELECT enabled, types, channel FROM dm_prefs WHERE user_id = ?')
    .bind(userId)
    .first<{ enabled: number; types: string; channel: string | null }>()
  const types = defaultTypes()
  if (row) {
    try {
      const o = JSON.parse(row.types) as Record<string, unknown>
      for (const k of CATEGORY_KEYS) if (typeof o[k] === 'boolean') types[k as DmCategory] = o[k] as boolean
    } catch {
      // 坏数据按默认
    }
  }
  const channel = DM_CHANNELS.includes(row?.channel as DmChannel) ? (row!.channel as DmChannel) : 'auto'
  return { enabled: row ? row.enabled === 1 : true, types, channel }
}

// ---------- 站点链接、论坛地址 ----------

function forumBase(env: DEnv) {
  return (env.FORUM_BASE || env.MAPP_FORUM_BASE || 'https://linux.do').replace(/\/+$/, '')
}

async function siteOrigin(env: DEnv) {
  const o = env.PUBLIC_ORIGIN || env.MAPP_AUDIENCE || (await getSetting(env.DB, 'dm_site_origin'))
  return o ? o.replace(/\/+$/, '') : ''
}

export function dmReady(env: Env) {
  return Boolean((env as DEnv).FORUM_PM_API_KEY)
}

// ---------- 文字 ----------

/** 用户填的文字放进论坛 Markdown：不让它变成链接、图片、@提醒、标签或格式 */
export function mdEscape(s: string, max = 200) {
  const t = s.replace(/\s+/g, ' ').trim().slice(0, max)
  return t.replace(/([\\`*_[\]()<>#!|~>+-])/g, '\\$1').replace(/@/g, '@\u200b').replace(/:/g, ':\u200b')
}
const ldc = (cents: number) => String(Number((cents / 100).toFixed(2)))
const fmt = (at: number, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, ...opts }).format(at)
const clock = (at: number) => fmt(at, { hour: '2-digit', minute: '2-digit' })
const stamp = (at: number) => fmt(at, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const minutesLeft = (until: number, at: number) => Math.max(1, Math.ceil((until - at) / MIN))

type Ev = { id: number; user_id: number; kind: string; ref: string; body: string | null; created_at: number }
type Line = { text: string; urgent?: boolean; group?: string; cents?: number; product?: string }

async function relayReturnHours(db: D1Database) {
  const n = Number(await getSetting(db, 'relay_return_hours'))
  return Number.isFinite(n) && n > 0 ? n : 24
}

/** 把一件事变成一行字；事情已经过时（码被领走了、已经退了……）返回 null，不发 */
async function render(db: D1Database, e: Ev, at: number): Promise<Line | null> {
  const q = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).first<T>()
  const name = (s: string | null | undefined) => `「${mdEscape(s ?? '某产品', 40)}」`
  switch (e.kind) {
    case 'queue_turn': {
      const o = await q<{ status: string; expires_at: number; product: string }>(
        'SELECT o.status, o.expires_at, p.name AS product FROM relay_queue_offers o JOIN products p ON p.key = o.product_key WHERE o.id = ?',
        e.ref,
      )
      if (!o || o.status !== 'offered' || o.expires_at <= at) return null
      return {
        urgent: true,
        text: `**排到你了**：${name(o.product)}的码留给你了，请在 ${minutesLeft(o.expires_at, at)} 分钟内（${clock(o.expires_at)} 前）回网站「我的」点领取，超时会转给下一位。`,
      }
    }
    case 'queue_missed': {
      const o = await q<{ product: string; queued: number; dstatus: string }>(
        `SELECT p.name AS product, d.queued, d.status AS dstatus FROM relay_queue_offers o
           JOIN products p ON p.key = o.product_key JOIN relay_deposits d ON d.id = o.deposit_id WHERE o.id = ?`,
        e.ref,
      )
      if (!o) return null
      const after = o.dstatus === 'paid' && o.queued ? '你已排回队尾，下次轮到还会通知你。' : '已移出队列，押金还在，可以现领或自己退回。'
      return { text: `排到你的${name(o.product)}超时没领，码转给了下一位。${after}` }
    }
    case 'relay_return_due': {
      const d = await q<{ status: string; relay_code_id: string | null; chain_broken_at: number | null; updated_at: number; product: string }>(
        'SELECT d.status, d.relay_code_id, d.chain_broken_at, d.updated_at, p.name AS product FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.id = ?',
        e.ref,
      )
      if (!d || d.status !== 'used' || d.relay_code_id || d.chain_broken_at) return null
      const due = d.updated_at + (await relayReturnHours(db)) * HOUR
      if (due <= at) return null
      return {
        urgent: true,
        text: `**接力码快到期**：你领了${name(d.product)}的接力码，还没放回自己的码。请在 ${stamp(due)} 前到网站分享一个自己的码，否则这条接力链算断开。`,
      }
    }
    case 'chain_broken': {
      const d = await q<{ chain_broken_at: number | null; product: string }>(
        'SELECT d.chain_broken_at, p.name AS product FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.id = ?',
        e.ref,
      )
      if (!d?.chain_broken_at) return null
      return { text: `你领了${name(d.product)}的接力码后超时没放回自己的码，这条接力链算断了，押金暂不退。之后放回自己的码，链会自动恢复。` }
    }
    case 'deposit_paid': {
      const d = await q<{ amount_cents: number; queued: number; product: string }>(
        'SELECT d.amount_cents, d.queued, p.name AS product FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.id = ?',
        e.ref,
      )
      if (!d) return null
      return { text: `${name(d.product)}押金 ${ldc(d.amount_cents)} LDC 已到账${d.queued ? '，已经排上队了，轮到你会再通知你' : '，可以去领码了'}。` }
    }
    case 'deposit_refunded': {
      const d = await q<{ amount_cents: number; product: string; reason: string | null }>(
        `SELECT d.amount_cents, p.name AS product,
                (SELECT n.kind FROM relay_notices n WHERE n.deposit_id = d.id AND n.kind IN ('chains_dead', 'idle') ORDER BY n.created_at DESC LIMIT 1) AS reason
           FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.id = ?`,
        e.ref,
      )
      if (!d) return null
      const why = d.reason === 'chains_dead' ? '（接力链全断了，自动退回）' : d.reason === 'idle' ? '（押金一直没用上，自动退回）' : ''
      return { text: `${name(d.product)}押金 ${ldc(d.amount_cents)} LDC 已原路退回你的 LDC 账户${why}。` }
    }
    case 'deposit_refund_failed': {
      const d = await q<{ status: string; amount_cents: number; product: string }>(
        'SELECT d.status, d.amount_cents, p.name AS product FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.id = ?',
        e.ref,
      )
      if (!d || d.status === 'refunded') return null
      return { text: `${name(d.product)}押金 ${ldc(d.amount_cents)} LDC 退回没成功，系统会自动重试；一直不成功请在网站反馈。` }
    }
    case 'deposit_forfeited': {
      const d = await q<{ amount_cents: number; product: string }>(
        'SELECT d.amount_cents, p.name AS product FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.id = ?',
        e.ref,
      )
      if (!d) return null
      return { text: `${name(d.product)}押金 ${ldc(d.amount_cents)} LDC 被管理员没收了。有疑问请在网站反馈。` }
    }
    case 'deposit_notice': {
      const n = await q<{ kind: string; amount_cents: number; product: string; dstatus: string }>(
        `SELECT n.kind, n.amount_cents, p.name AS product, d.status AS dstatus FROM relay_notices n
           JOIN products p ON p.key = n.product_key JOIN relay_deposits d ON d.id = n.deposit_id WHERE n.id = ?`,
        e.ref,
      )
      if (!n) return null
      if (n.kind === 'paid_mismatch') return { text: `${name(n.product)}押金付款的金额和订单对不上，暂时没记上。管理员会核对处理，不用重复付款。` }
      // 自动退款：已经退好了的由「已退回」那一行说，这里不重复
      if (n.dstatus === 'refunded') return null
      if (n.kind === 'chains_dead') return { text: `${name(n.product)}的接力链全断了，押金 ${ldc(n.amount_cents)} LDC 会自动退回给你。` }
      if (n.kind === 'idle') return { text: `${name(n.product)}的押金一直没用上，系统正在自动退回 ${ldc(n.amount_cents)} LDC。` }
      return null
    }
    case 'code_claimed': {
      const x = await q<{ product: string; void_at: number | null }>(
        'SELECT p.name AS product, x.void_at FROM claims x JOIN products p ON p.key = x.product_key WHERE x.id = ?',
        e.ref,
      )
      if (!x || x.void_at) return null
      return { group: 'claimed', product: x.product, text: '' }
    }
    case 'claim_thanked': {
      const x = await q<{ product: string; username: string }>(
        'SELECT p.name AS product, u.username FROM claims x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.user_id WHERE x.id = ?',
        e.ref,
      )
      if (!x) return null
      return { text: `${mdEscape(x.username, 40)} 感谢了你分享的${name(x.product)}码。` }
    }
    case 'tip_received': {
      const y = await q<{ amount_cents: number; username: string; product: string | null }>(
        `SELECT y.amount_cents, f.username, p.name AS product FROM tips y JOIN users f ON f.id = y.from_user_id
           LEFT JOIN products p ON p.key = y.product_key WHERE y.id = ?`,
        e.ref,
      )
      if (!y) return null
      return { text: `${mdEscape(y.username, 40)} 打赏了你 ${ldc(y.amount_cents)} LDC${y.product ? `（${name(y.product)}）` : ''}，已转到你的 LDC 账户。` }
    }
    case 'reward_sent': {
      const p = await q<{ amount_cents: number }>('SELECT amount_cents FROM payouts WHERE id = ?', e.ref)
      if (!p) return null
      return { group: 'reward', cents: p.amount_cents, text: '' }
    }
    case 'code_reported': {
      const r = await q<{ status: string; product: string }>(
        'SELECT r.status, p.name AS product FROM reports r JOIN products p ON p.key = r.product_key WHERE r.id = ?',
        e.ref,
      )
      if (!r || r.status !== 'open') return null
      return { text: `你分享的${name(r.product)}码被人举报无效，管理员核对期间相关奖励暂停发放。码其实能用的话不用处理。` }
    }
    case 'report_resolved': {
      const r = await q<{ status: string; reporter_id: number; product: string }>(
        'SELECT r.status, r.reporter_id, p.name AS product FROM reports r JOIN products p ON p.key = r.product_key WHERE r.id = ?',
        e.ref,
      )
      if (!r || r.status === 'open') return null
      if (r.reporter_id === e.user_id) {
        return { text: r.status === 'confirmed' ? `你举报的${name(r.product)}码已确认无效，谢谢反馈。` : `你举报的${name(r.product)}码经核对没有问题，举报未成立。` }
      }
      return { text: r.status === 'confirmed' ? `你分享的${name(r.product)}码被确认无效，已经下架。` : `你分享的${name(r.product)}码举报不成立，奖励恢复发放。` }
    }
    case 'request_resolved': {
      const r = await q<{ status: string; name: string; admin_note: string | null }>('SELECT status, name, admin_note FROM product_requests WHERE id = ?', e.ref)
      if (!r || (r.status !== 'approved' && r.status !== 'rejected')) return null
      if (r.status === 'approved') return { text: `你申请的产品${name(r.name)}已通过，可以去分享码了。` }
      return { text: `你申请的产品${name(r.name)}没有通过${r.admin_note ? `：${mdEscape(r.admin_note, 120)}` : '。'}` }
    }
    case 'stake_paid':
    case 'stake_refunded':
    case 'stake_refund_failed':
    case 'stake_forfeited': {
      const s = await q<{ status: string; amount_cents: number }>('SELECT status, amount_cents FROM trust_stakes WHERE id = ?', e.ref)
      if (!s) return null
      const a = `信用押金 ${ldc(s.amount_cents)} LDC`
      if (e.kind === 'stake_paid') return { text: `${a} 已到账。` }
      if (e.kind === 'stake_refunded') return { text: `${a} 已原路退回你的 LDC 账户。` }
      if (e.kind === 'stake_refund_failed') return s.status === 'refunded' ? null : { text: `${a} 退回没成功，系统会自动重试。` }
      return { text: `${a} 被管理员没收了。有疑问请在网站反馈。` }
    }
    case 'feedback_resolved': {
      const f = await q<{ title: string }>('SELECT title FROM site_feedback WHERE id = ?', e.ref)
      if (!f) return null
      return { text: `你提交的反馈「${mdEscape(f.title, 60)}」已处理，谢谢。` }
    }
    case 'appeal_resolved': {
      const a = await q<{ status: string; resolution: string | null; refunded: number }>('SELECT status, resolution, refunded FROM appeals WHERE id = ?', e.ref)
      if (!a) return null
      const head = a.status === 'approved' ? (a.refunded ? '你的申诉已通过，押金已原路退回' : '你的申诉已通过') : '你的申诉没有通过'
      return { text: `${head}。${a.resolution ? `管理员说明：${mdEscape(a.resolution, 300)}` : ''}` }
    }
    case 'admin_message':
      return e.body ? { urgent: true, text: `**管理员消息**：${e.body.slice(0, 2000)}` } : null
    default:
      return null
  }
}

/** 一个人的几件事 → 一条私信正文 */
function compose(username: string, lines: Line[], site: string, at: number) {
  const out: string[] = []
  const claimed = new Map<string, number>()
  let rewardCents = 0
  let rewardCount = 0
  for (const l of lines) {
    if (l.group === 'claimed') claimed.set(l.product ?? '', (claimed.get(l.product ?? '') ?? 0) + 1)
    else if (l.group === 'reward') {
      rewardCents += l.cents ?? 0
      rewardCount++
    } else out.push(l.text)
  }
  if (claimed.size) {
    const total = [...claimed.values()].reduce((a, b) => a + b, 0)
    const parts = [...claimed].map(([p, n]) => `「${mdEscape(p || '某产品', 40)}」${n > 1 ? ` ×${n}` : ''}`)
    out.push(total === 1 ? `你分享的${parts[0]}码被人领走了。` : `你分享的码被领走了 ${total} 次：${parts.join('、')}。`)
  }
  if (rewardCount) out.push(`LDC 奖励 ${ldc(rewardCents)} LDC 已发到你的账户${rewardCount > 1 ? `（${rewardCount} 笔）` : ''}。`)
  // 紧急的放最前面
  out.sort((a, b) => Number(b.startsWith('**')) - Number(a.startsWith('**')))
  const body = out.length === 1 ? out[0] : out.map((t) => `- ${t}`).join('\n')
  const link = site ? `[打开邀请码交换站](${site}/#mine)\n\n` : ''
  const off = site ? `[我的 → 私信通知](${site}/#mine)` : '网站「我的 → 私信通知」'
  return `${mdEscape(username, 40)}，你好：\n\n${body}\n\n${link}<small>不想收某类通知，可以在 ${off} 里关掉。· ${stamp(at)}</small>`
}

// ---------- 论坛接口 ----------

type ForumResult =
  | { ok: true; topicId: number }
  | { ok: false; status: number; error: string; retryAfter?: number; errorType?: string }

async function forumFetch(env: DEnv, path: string, init: RequestInit = {}): Promise<{ status: number; data: Record<string, unknown> | null; headers: Headers }> {
  const headers: Record<string, string> = {
    'User-Api-Key': env.FORUM_PM_API_KEY ?? '',
    accept: 'application/json',
    'user-agent': 'invite-exchange-notify/1.0',
    ...(env.FORUM_PM_CLIENT_ID ? { 'User-Api-Client-Id': env.FORUM_PM_CLIENT_ID } : {}),
    ...(init.body ? { 'content-type': 'application/json' } : {}),
  }
  try {
    const res = await fetch(`${forumBase(env)}${path}`, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
    const text = await res.text()
    let data: Record<string, unknown> | null = null
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : null
    } catch {
      data = null
    }
    return { status: res.status, data, headers: res.headers }
  } catch {
    return { status: 0, data: null, headers: new Headers() }
  }
}

async function forumPost(env: DEnv, body: Record<string, unknown>): Promise<ForumResult> {
  const r = await forumFetch(env, '/posts.json', { method: 'POST', body: JSON.stringify(body) })
  const topicId = Number(r.data?.topic_id)
  if (r.status >= 200 && r.status < 300 && Number.isSafeInteger(topicId) && topicId > 0) return { ok: true, topicId }
  const errors = Array.isArray(r.data?.errors) ? (r.data!.errors as unknown[]).map(String).join('；') : ''
  const extras = r.data?.extras as { wait_seconds?: unknown } | undefined
  const wait = Number(extras?.wait_seconds ?? r.headers.get('retry-after'))
  return {
    ok: false,
    status: r.status,
    error: (errors || (typeof r.data?.error === 'string' ? r.data.error : '') || `HTTP ${r.status || '连不上'}`).slice(0, 300),
    retryAfter: Number.isFinite(wait) && wait > 0 ? wait : undefined,
    errorType: typeof r.data?.error_type === 'string' ? r.data.error_type : undefined,
  }
}

/** 密钥能不能用、是哪个论坛账号 */
export async function forumWhoami(env: Env) {
  const r = await forumFetch(env as DEnv, '/session/current.json')
  const u = r.data?.current_user as { username?: unknown; id?: unknown; trust_level?: unknown } | undefined
  if (r.status === 200 && typeof u?.username === 'string') return { ok: true as const, username: u.username, trust_level: Number(u.trust_level ?? 0) }
  return { ok: false as const, status: r.status, error: r.status === 0 ? '连不上论坛' : r.status === 403 || r.status === 404 ? '密钥无效或已被撤销' : `论坛返回 ${r.status}` }
}

// ---------- 发送 ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let lastPostAt = 0

async function takeLock(db: D1Database, at: number, leaseMs: number) {
  await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('dm_lock_until', '0')").run()
  const r = await db
    .prepare("UPDATE settings SET value = ? WHERE key = 'dm_lock_until' AND CAST(value AS INTEGER) < ?")
    .bind(String(at + leaseMs), at)
    .run()
  return r.meta.changes === 1
}

/** 按时间扫出来的事：领了接力码、离放回期限不到 3 小时（或过了一半时间）还没放回 */
async function scanTimed(db: D1Database, at: number) {
  const hours = await relayReturnHours(db)
  const full = hours * HOUR
  const warn = Math.max(full - 3 * HOUR, full / 2)
  await db
    .prepare(
      `INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
       SELECT user_id, 'relay_return_due', id, ?1 FROM relay_deposits
        WHERE status = 'used' AND relay_code_id IS NULL AND chain_broken_at IS NULL
          AND updated_at <= ?1 - ?2 AND updated_at > ?1 - ?3`,
    )
    .bind(at, warn, full)
    .run()
}

// ---------- 微应用通知（一次性许可） ----------
//
// 用户在微应用里点「加一次微应用通知」，平台给一张一次性许可（30 天内有效、只能发一条私信、模板固定）。
// 模板写在 mapp/manifest.json：notice 是通用模板（标题 + 正文），queueTurn 是「排到了」专用模板（由 worker/mapp.ts 发）。

type Permit = { id: string; token: string; delivery_url: string }

async function anyNoticePermit(db: D1Database, at: number) {
  try {
    const r = await db
      .prepare("SELECT 1 AS x FROM mapp_notify_permits WHERE template = 'notice' AND used_at IS NULL AND token IS NOT NULL AND expires_at > ? LIMIT 1")
      .bind(at)
      .first()
    return Boolean(r)
  } catch {
    return false // 还没跑迁移 0026
  }
}

async function hasPermit(db: D1Database, userId: number, template: string, at: number) {
  try {
    const r = await db
      .prepare('SELECT 1 AS x FROM mapp_notify_permits WHERE user_id = ? AND template = ? AND used_at IS NULL AND token IS NOT NULL AND expires_at > ? LIMIT 1')
      .bind(userId, template, at)
      .first()
    return Boolean(r)
  } catch {
    return false
  }
}

/** 占住这个人最早到期的一张通用许可（防止两次发送同时用同一张） */
async function claimPermit(db: D1Database, userId: number, at: number): Promise<Permit | null> {
  for (let i = 0; i < 3; i++) {
    const p = await db
      .prepare(
        `SELECT id, token, delivery_url FROM mapp_notify_permits
          WHERE user_id = ? AND template = 'notice' AND used_at IS NULL AND token IS NOT NULL AND expires_at > ?
          ORDER BY expires_at LIMIT 1`,
      )
      .bind(userId, at)
      .first<Permit>()
    if (!p) return null
    const r = await db.prepare('UPDATE mapp_notify_permits SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(at, p.id).run()
    if (r.meta.changes === 1) return p
  }
  return null
}

/** 去掉论坛格式（转义、加粗、零宽空格），微应用通知只认纯文本 */
export function plainText(s: string) {
  return s.replace(/\u200b/g, '').replace(/\*\*/g, '').replace(/\\([\\`*_[\]()<>#!|~+-])/g, '$1')
}

/** 微应用通用模板的两个变量：标题、正文（纯文本；平台会自动加应用名、打开链接和关闭通知提示） */
export function mappParams(lines: Line[], _prefs?: unknown) {
  const texts: string[] = []
  const claimed = new Map<string, number>()
  let rewardCents = 0
  let rewardCount = 0
  for (const l of lines) {
    if (l.group === 'claimed') claimed.set(l.product ?? '', (claimed.get(l.product ?? '') ?? 0) + 1)
    else if (l.group === 'reward') {
      rewardCents += l.cents ?? 0
      rewardCount++
    } else texts.push(plainText(l.text))
  }
  if (claimed.size) {
    const total = [...claimed.values()].reduce((a, b) => a + b, 0)
    const parts = [...claimed].map(([p, n]) => `「${(p || '某产品').slice(0, 40)}」${n > 1 ? ` ×${n}` : ''}`)
    texts.push(total === 1 ? `你分享的${parts[0]}码被人领走了。` : `你分享的码被领走了 ${total} 次：${parts.join('、')}。`)
  }
  if (rewardCount) texts.push(`LDC 奖励 ${ldc(rewardCents)} LDC 已发到你的账户${rewardCount > 1 ? `（${rewardCount} 笔）` : ''}。`)
  const urgent = lines.find((l) => l.urgent)
  const title = urgent ? plainText(urgent.text).split(/[：:]/)[0].slice(0, 20) : texts.length === 1 ? '新通知' : `${texts.length} 条新通知`
  // 不用换行（平台的变量可能不收控制字符），多条用（1）（2）分开；太长截断，详情在网站上
  let text = texts.length === 1 ? texts[0] : texts.map((t, i) => `（${i + 1}）${t}`).join(' ')
  if (text.length > 300) text = `${text.slice(0, 285)}……更多请打开网站查看`
  return { title, text }
}

async function mappDeliver(p: Permit, params: { title: string; text: string }) {
  try {
    const res = await fetch(p.delivery_url, {
      method: 'POST',
      headers: { authorization: `Bearer ${p.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ params, query: { view: 'mine' } }),
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
    return res.status
  } catch {
    return 0
  }
}

export type DispatchResult = { sent: number; skipped: number; waiting: number; reason?: string }

/**
 * 把待发的通知发出去。定时任务和请求之后都会调；同一时间只有一个在跑（数据库里的租约锁）。
 * opts.maxSends：这次最多发几条；opts.userId：只处理这个人（管理员测试用，跳过合并等待）
 */
export async function runDmDispatch(rawEnv: Env, opts: { at?: number; maxSends?: number; userId?: number } = {}): Promise<DispatchResult> {
  const env = rawEnv as DEnv
  const db = env.DB
  const at = opts.at ?? now()
  const out: DispatchResult = { sent: 0, skipped: 0, waiting: 0 }
  let lim: Limits
  try {
    lim = await limitsOf(db)
    await scanTimed(db, at)
    const stale = await db
      .prepare("UPDATE dm_events SET status = 'skipped', note = 'stale', done_at = ?1 WHERE status = 'pending' AND created_at < ?2")
      .bind(at, at - lim.stale_ms)
      .run()
    out.skipped += stale.meta.changes ?? 0
  } catch {
    return { ...out, reason: 'not_migrated' } // 还没跑迁移 0025
  }
  // 两条渠道：站点通知号（论坛账号发私信）和微应用通知（用户在微应用里同意过的一次性许可）
  const forumKey = dmReady(env)
  const backoff = Number(await getSetting(db, 'dm_backoff_until')) || 0
  let forumOn = forumKey && backoff <= at
  const mappOn = await anyNoticePermit(db, at)
  if (!forumOn && !mappOn) return { ...out, reason: forumKey ? 'backoff' : 'not_connected' }
  const maxSends = opts.maxSends ?? lim.per_run
  // 管理员点发送的那一条：别的发送正在跑时稍等几秒，不让它白白排到下一轮
  let locked = await takeLock(db, at, maxSends * lim.post_gap_ms + 2 * MIN)
  for (let i = 0; !locked && opts.userId && i < 10; i++) {
    await sleep(300)
    locked = await takeLock(db, now(), maxSends * lim.post_gap_ms + 2 * MIN)
  }
  if (!locked) return { ...out, reason: 'busy' }

  try {
    const { results: users } = await db
      .prepare(
        `SELECT user_id, MIN(created_at) AS first_at,
                MAX(CASE WHEN kind IN ('queue_turn', 'relay_return_due', 'admin_message') THEN 1 ELSE 0 END) AS urgent
           FROM dm_events WHERE status = 'pending' AND (?1 IS NULL OR user_id = ?1)
          GROUP BY user_id ORDER BY urgent DESC, first_at LIMIT 200`,
      )
      .bind(opts.userId ?? null)
      .all<{ user_id: number; first_at: number; urgent: number }>()
    const site = await siteOrigin(env)

    for (const u of users) {
      if (out.sent >= maxSends) {
        out.waiting++
        continue
      }
      const done = (ids: number[], status: 'sent' | 'skipped' | 'failed', note: string | null, channel: string | null = null) =>
        ids.length
          ? db
              .prepare(
                `UPDATE dm_events SET status = ?1, note = ?2, channel = ?3, done_at = ?4
                  WHERE status = 'pending' AND id IN (SELECT value FROM json_each(?5))`,
              )
              .bind(status, note, channel, at, JSON.stringify(ids))
              .run()
          : Promise.resolve(null)

      const { results: events } = await db
        .prepare("SELECT id, user_id, kind, ref, body, created_at FROM dm_events WHERE status = 'pending' AND user_id = ? ORDER BY created_at, id LIMIT 50")
        .bind(u.user_id)
        .all<Ev>()
      const prefs = await getDmPrefs(db, u.user_id)
      const off = events.filter((e) => e.kind !== 'admin_message' && (!prefs.enabled || !prefs.types[KIND_CATEGORY[e.kind] ?? 'admin']))
      await done(off.map((e) => e.id), 'skipped', 'off')
      out.skipped += off.length
      const todo = events.filter((e) => !off.includes(e))
      if (!todo.length) continue

      const user = await db.prepare('SELECT username, linuxdo_id FROM users WHERE id = ?').bind(u.user_id).first<{ username: string; linuxdo_id: number }>()
      if (!user || user.linuxdo_id <= 0) {
        await done(todo.map((e) => e.id), 'skipped', 'no_forum_account')
        out.skipped += todo.length
        continue
      }
      const thread = await db.prepare('SELECT * FROM dm_threads WHERE user_id = ?').bind(u.user_id).first<{
        topic_id: number | null
        last_sent_at: number | null
        blocked_until: number | null
      }>()
      // 论坛不收这个人的私信（关了私信、屏蔽了通知号）：通知号这条路先停一天，微应用那条照常
      const forumBlocked = Boolean(thread?.blocked_until && thread.blocked_until > at && !opts.userId)

      // 渲染；过时的直接跳过
      const items: { e: Ev; l: Line }[] = []
      const outdated: number[] = []
      for (const e of todo) {
        const l = await render(db, e, at).catch(() => null)
        if (l) items.push({ e, l: URGENT.has(e.kind) ? { ...l, urgent: true } : l })
        else outdated.push(e.id)
      }
      await done(outdated, 'skipped', 'outdated')
      out.skipped += outdated.length
      if (!items.length) continue

      // 要不要现在发
      const urgent = items.some((x) => x.l.urgent)
      const firstAt = Math.min(...items.map((x) => x.e.created_at))
      const { n: sent24 } = (await db
        .prepare('SELECT COUNT(*) AS n FROM dm_sends WHERE user_id = ? AND at > ?')
        .bind(u.user_id, at - DAY)
        .first<{ n: number }>())!
      if (!opts.userId) {
        const batchReady = at - firstAt >= lim.batch_delay_ms && at - (thread?.last_sent_at ?? 0) >= lim.user_gap_ms
        if (!urgent && !batchReady) {
          out.waiting++
          continue
        }
        if (sent24 >= (urgent ? lim.user_daily_hard : lim.user_daily)) {
          out.waiting++
          continue
        }
      }

      // 选渠道：auto 先通知号、发不了用微应用；mapp 先微应用、没许可了用通知号；forum 只用通知号
      const order: ('forum' | 'mapp')[] = prefs.channel === 'forum' ? ['forum'] : prefs.channel === 'mapp' ? ['mapp', 'forum'] : ['forum', 'mapp']
      let channel: 'forum' | 'mapp' | null = null
      let permit: Permit | null = null
      let mappItems = items
      for (const ch of order) {
        if (ch === 'forum' && forumOn && !forumBlocked) {
          channel = 'forum'
          break
        }
        if (ch === 'mapp' && mappOn) {
          // 「排到了」有专门的模板许可时留给它（worker/mapp.ts 发），这里不抢
          if (await hasPermit(db, u.user_id, 'queueTurn', at)) mappItems = items.filter((x) => x.e.kind !== 'queue_turn')
          if (!mappItems.length) continue
          permit = await claimPermit(db, u.user_id, at)
          if (permit) {
            channel = 'mapp'
            break
          }
        }
      }
      if (!channel) {
        out.waiting++
        continue
      }

      if (channel === 'mapp') {
        const use = mappItems.map((x) => x.e.id)
        const status = await mappDeliver(permit!, mappParams(mappItems.map((x) => x.l), prefs))
        if (status >= 200 && status < 300) {
          await db.batch([
            db
              .prepare(
                `INSERT INTO dm_threads (user_id, topic_id, created_at, last_sent_at) VALUES (?1, NULL, ?2, ?2)
                 ON CONFLICT(user_id) DO UPDATE SET last_sent_at = excluded.last_sent_at`,
              )
              .bind(u.user_id, at),
            db.prepare("INSERT INTO dm_sends (user_id, at, new_thread, events, channel) VALUES (?, ?, 0, ?, 'mapp')").bind(u.user_id, at, use.length),
            db
              .prepare(
                `UPDATE dm_events SET status = 'sent', channel = 'mapp', done_at = ?1, note = NULL
                  WHERE status = 'pending' AND id IN (SELECT value FROM json_each(?2))`,
              )
              .bind(at, JSON.stringify(use)),
            db.prepare('UPDATE mapp_notify_permits SET token = NULL, last_status = ? WHERE id = ?').bind(status, permit!.id),
          ])
          out.sent++
        } else if (status === 400) {
          // 内容不合模板（没入队，许可还能用）：许可放回去，这批事件不再用微应用重试，免得一张张许可白白耗掉
          await db.prepare('UPDATE mapp_notify_permits SET used_at = NULL, last_status = ? WHERE id = ?').bind(status, permit!.id).run()
          await done(use, 'failed', 'mapp_invalid_arguments')
        } else if (status >= 400 && status < 500 && status !== 429) {
          // 许可失效（过期、用户关了这个应用的通知）：作废，事件留着下次用别的许可或通知号发
          await db.prepare('UPDATE mapp_notify_permits SET token = NULL, last_status = ? WHERE id = ?').bind(status, permit!.id).run()
          out.waiting++
        } else {
          // 平台暂时不可用：许可放回去，下次用同一个 token 重试
          await db.prepare('UPDATE mapp_notify_permits SET used_at = NULL, last_status = ? WHERE id = ?').bind(status, permit!.id).run()
          out.waiting++
        }
        continue
      }

      const lines = items.map((x) => x.l)
      const use = items.map((x) => x.e.id)
      let topicId = thread?.topic_id ?? null
      if (!topicId) {
        const { n: newThreads } = (await db
          .prepare("SELECT COUNT(*) AS n FROM dm_sends WHERE new_thread = 1 AND channel = 'forum' AND at > ?")
          .bind(at - DAY)
          .first<{ n: number }>())!
        if (newThreads >= lim.new_threads_daily) {
          out.waiting++
          continue
        }
      }

      // 全站发帖间隔
      const gap = lastPostAt + lim.post_gap_ms - now()
      if (gap > 0) await sleep(gap)
      const raw = compose(user.username, lines, site, at)
      let r!: ForumResult
      let newThread = false
      if (topicId) {
        r = await forumPost(env, { topic_id: topicId, raw })
        lastPostAt = now()
        // 会话没了（被删、被归档成不能回复）：新建一个
        if (!r.ok && [403, 404, 422].includes(r.status) && r.errorType !== 'invalid_access') {
          topicId = null
          if (lim.post_gap_ms) await sleep(lim.post_gap_ms)
        }
      }
      if (!topicId) {
        newThread = true
        r = await forumPost(env, { title: '邀请码交换站通知', raw, archetype: 'private_message', target_recipients: user.username })
        lastPostAt = now()
      }
      if (r.ok) {
        await db.batch([
          db
            .prepare(
              `INSERT INTO dm_threads (user_id, topic_id, created_at, last_sent_at, blocked_until, last_error) VALUES (?1, ?2, ?3, ?3, NULL, NULL)
               ON CONFLICT(user_id) DO UPDATE SET topic_id = excluded.topic_id, last_sent_at = excluded.last_sent_at, blocked_until = NULL, last_error = NULL`,
            )
            .bind(u.user_id, r.topicId, at),
          db.prepare("INSERT INTO dm_sends (user_id, at, new_thread, events, channel) VALUES (?, ?, ?, ?, 'forum')").bind(u.user_id, at, newThread ? 1 : 0, use.length),
          db
            .prepare(
              `UPDATE dm_events SET status = 'sent', channel = 'forum', done_at = ?1, note = NULL
                WHERE status = 'pending' AND id IN (SELECT value FROM json_each(?2))`,
            )
            .bind(at, JSON.stringify(use)),
        ])
        await setSetting(db, 'dm_last_error', '')
        out.sent++
        continue
      }
      // 失败
      if (r.status === 429) {
        await setSetting(db, 'dm_backoff_until', String(at + Math.min(r.retryAfter ?? 60, 3600) * 1000))
        await setSetting(db, 'dm_last_error', `论坛说发得太快了（${r.error}），暂停一会儿`)
        forumOn = false // 通知号这条路暂停，后面的人还可以走微应用
        out.waiting++
        continue
      }
      if (r.status === 0 || r.status >= 500 || r.status === 401 || r.errorType === 'invalid_access' || r.errorType === 'not_logged_in') {
        // 论坛连不上、或者密钥失效：整体暂停，不算这个人的错
        const bad = r.status !== 0 && r.status < 500
        await setSetting(db, 'dm_backoff_until', String(at + (bad ? 30 : 2) * MIN))
        await setSetting(db, 'dm_last_error', bad ? `论坛拒绝了发私信的账号（${r.error}），请到后台重新授权` : `论坛暂时连不上（${r.error}）`)
        forumOn = false
        out.waiting++
        continue
      }
      // 这个人收不了（关了私信、屏蔽了发信账号、用户名变了……）：通知号这条路停一天；事件留着，有微应用许可的下一轮走微应用
      await db
        .prepare(
          `INSERT INTO dm_threads (user_id, topic_id, blocked_until, last_error) VALUES (?1, NULL, ?2, ?3)
           ON CONFLICT(user_id) DO UPDATE SET topic_id = NULL, blocked_until = excluded.blocked_until, last_error = excluded.last_error`,
        )
        .bind(u.user_id, at + DAY, r.error)
        .run()
      if (await hasPermit(db, u.user_id, 'notice', at)) out.waiting++
      else await done(use, 'failed', r.error.slice(0, 200))
    }
  } finally {
    await db.prepare("UPDATE settings SET value = '0' WHERE key = 'dm_lock_until'").run()
  }
  return out
}

// ---------- 授权：用论坛账号生成「用户 API 密钥」 ----------
//
// 论坛的流程：我们生成一对 RSA 密钥，带着公钥打开 <论坛>/user-api-key/new，管理员用要发私信的论坛账号登录并同意，
// 论坛把密钥用公钥加密后显示出来（不带 auth_redirect 时直接显示在页面上），管理员复制回来，我们用私钥解开。
// 论坛用的是 RSA PKCS#1 v1.5 加密，WebCrypto 不支持这种解密，所以下面用 BigInt 自己算（只在授权时算一次）。

const b64urlToBig = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='))
  let hex = ''
  for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, '0')
  return BigInt(`0x${hex || '0'}`)
}
function modPow(base: bigint, exp: bigint, mod: bigint) {
  let r = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return r
}

type RsaJwk = { n: string; d: string; p: string; q: string; dp: string; dq: string; qi: string }

/** RSA PKCS#1 v1.5 解密（用 CRT 加速） */
export function rsaPkcs1Decrypt(jwk: RsaJwk, cipher: Uint8Array) {
  const n = b64urlToBig(jwk.n)
  const k = Math.ceil(n.toString(16).length / 2)
  if (cipher.length !== k) throw new Error('密文长度不对')
  let c = 0n
  for (const byte of cipher) c = (c << 8n) | BigInt(byte)
  const [p, q, dp, dq, qi] = [jwk.p, jwk.q, jwk.dp, jwk.dq, jwk.qi].map(b64urlToBig)
  const m1 = modPow(c, dp, p)
  const m2 = modPow(c, dq, q)
  const h = (qi * ((m1 - m2 + p) % p)) % p
  const m = m2 + h * q
  const hex = m.toString(16).padStart(k * 2, '0')
  const em = new Uint8Array(k)
  for (let i = 0; i < k; i++) em[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  if (em[0] !== 0 || em[1] !== 2) throw new Error('解不开（不是用这次的公钥加密的）')
  let i = 2
  while (i < k && em[i] !== 0) i++
  if (i < 10 || i >= k) throw new Error('解不开（填充不对）')
  return em.slice(i + 1)
}

function pem(der: ArrayBuffer) {
  const b = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN PUBLIC KEY-----\n${b.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----`
}

const CONNECT_TTL = 30 * MIN

async function startConnect(c: Ctx) {
  const env = c.env as DEnv
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt'],
  )) as CryptoKeyPair
  const spki = (await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey
  const nonce = crypto.randomUUID()
  const clientId = `invite-exchange-${crypto.randomUUID()}`
  await setSetting(
    env.DB,
    'dm_connect',
    JSON.stringify({ nonce, client_id: clientId, at: now(), key: { n: jwk.n, d: jwk.d, p: jwk.p, q: jwk.q, dp: jwk.dp, dq: jwk.dq, qi: jwk.qi } }),
  )
  // 记下网站地址，定时任务里拼私信链接用（没设 PUBLIC_ORIGIN 时）
  await setSetting(env.DB, 'dm_site_origin', new URL(c.req.url).origin)
  const u = new URL(`${forumBase(env)}/user-api-key/new`)
  u.searchParams.set('application_name', '邀请码交换站通知')
  u.searchParams.set('client_id', clientId)
  u.searchParams.set('scopes', 'write')
  u.searchParams.set('public_key', pem(spki))
  u.searchParams.set('nonce', nonce)
  return { url: u.toString(), expires_at: now() + CONNECT_TTL }
}

async function finishConnect(c: Ctx, payload: string) {
  const env = c.env as DEnv
  const raw = await getSetting(env.DB, 'dm_connect')
  const pending = raw ? (JSON.parse(raw) as { nonce: string; client_id: string; at: number; key: RsaJwk }) : null
  if (!pending || now() - pending.at > CONNECT_TTL) return { error: 'no_pending', message: '授权链接过期了，请重新点「生成授权链接」' }
  let data: { key?: unknown; nonce?: unknown }
  try {
    const cleaned = payload.replace(/\s+/g, '')
    const bin = atob(cleaned)
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0))
    data = JSON.parse(new TextDecoder().decode(rsaPkcs1Decrypt(pending.key, bytes)))
  } catch (e) {
    return { error: 'bad_payload', message: `解不开这段内容：${(e as Error).message}。请确认复制的是论坛授权后显示的整段文字` }
  }
  if (data.nonce !== pending.nonce || typeof data.key !== 'string' || !/^[A-Za-z0-9_-]{16,200}$/.test(data.key)) {
    return { error: 'bad_payload', message: '内容对不上这次授权，请重新生成授权链接' }
  }
  const who = await forumWhoami({ ...env, FORUM_PM_API_KEY: data.key, FORUM_PM_CLIENT_ID: pending.client_id } as Env)
  const t = now()
  const user = c.get('user')!
  await env.DB.batch(
    [
      ['FORUM_PM_API_KEY', data.key],
      ['FORUM_PM_CLIENT_ID', pending.client_id],
    ].map(([k, v]) =>
      env.DB.prepare(
        `INSERT INTO credentials (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      ).bind(k, v, t, user.id),
    ),
  )
  await env.DB.prepare("DELETE FROM settings WHERE key IN ('dm_connect', 'dm_backoff_until', 'dm_last_error')").run()
  if (who.ok) await setSetting(env.DB, 'dm_bot_username', who.username)
  return { ok: true, bot: who.ok ? who.username : null, check: who.ok ? null : who.error }
}

// ---------- 接口 ----------

type Hooks = { resetCredentials: () => void; waitUntil: (c: Ctx, p: Promise<unknown>) => void }

let lastKick = 0
const KICK_EVERY = 15_000

/** 要在路由之前挂（在合并凭证的中间件之后）：任何请求之后顺手发一下，最多 15 秒一次。排到了这种事不能等 10 分钟一次的定时任务 */
export function mountDmKick(app: Hono<AppEnv>, hooks: Pick<Hooks, 'waitUntil'>) {
  app.use('*', async (c, next) => {
    await next()
    const t = now()
    if (t - lastKick < KICK_EVERY) return
    lastKick = t
    hooks.waitUntil(c, runDmDispatch(c.env, { maxSends: 5 }).then((r) => (r.sent ? console.log('dm sent', r.sent) : null)).catch(() => null))
  })
}

export function mountDm(app: Hono<AppEnv>, admin: Hono<AppEnv>, hooks: Hooks) {
  // 我的私信通知设置
  app.get('/my/dm', async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required', message: '请先登录' }, 401)
    const prefs = await getDmPrefs(c.env.DB, user.id)
    const thread = await c.env.DB.prepare('SELECT topic_id, last_sent_at, blocked_until, last_error FROM dm_threads WHERE user_id = ?')
      .bind(user.id)
      .first<{ topic_id: number | null; last_sent_at: number | null; blocked_until: number | null; last_error: string | null }>()
    const bot = dmReady(c.env) ? await getSetting(c.env.DB, 'dm_bot_username') : null
    const t = now()
    const permits = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n, MAX(expires_at) AS until FROM mapp_notify_permits
        WHERE user_id = ? AND template = 'notice' AND used_at IS NULL AND token IS NOT NULL AND expires_at > ?`,
    )
      .bind(user.id, t)
      .first<{ n: number; until: number | null }>()
      .catch(() => null)
    const forumReady = dmReady(c.env) && user.linuxdo_id > 0
    const mappPermits = permits?.n ?? 0
    return c.json({
      ...prefs,
      categories: DM_CATEGORIES,
      ready: forumReady || mappPermits > 0,
      forum_ready: forumReady,
      mapp_permits: mappPermits,
      mapp_until: permits?.until ?? null,
      bot,
      forum: forumBase(c.env as DEnv),
      topic_url: thread?.topic_id ? `${forumBase(c.env as DEnv)}/t/${thread.topic_id}` : null,
      last_sent_at: thread?.last_sent_at ?? null,
      problem: thread?.blocked_until && thread.blocked_until > now() ? `上次论坛没收下（${thread.last_error ?? '原因不明'}），一天后再试。请确认你在论坛允许接收私信、没有屏蔽 ${bot ?? '发信账号'}` : null,
    })
  })

  app.post('/my/dm', async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required', message: '请先登录' }, 401)
    const b = await c.req.json<{ enabled?: unknown; types?: unknown; channel?: unknown }>().catch(() => null)
    if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json({ error: 'bad_request', message: '请求格式不对' }, 400)
    const cur = await getDmPrefs(c.env.DB, user.id)
    const enabled = typeof b.enabled === 'boolean' ? b.enabled : cur.enabled
    const channel = DM_CHANNELS.includes(b.channel as DmChannel) ? (b.channel as DmChannel) : cur.channel
    const types = { ...cur.types }
    if (b.types && typeof b.types === 'object') {
      for (const [k, v] of Object.entries(b.types as Record<string, unknown>)) {
        if (CATEGORY_KEYS.includes(k) && typeof v === 'boolean') types[k as DmCategory] = v
      }
    }
    const changed = Object.fromEntries(Object.entries(types).filter(([, v]) => v !== true))
    await c.env.DB.prepare(
      `INSERT INTO dm_prefs (user_id, enabled, types, channel, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, types = excluded.types, channel = excluded.channel, updated_at = excluded.updated_at`,
    )
      .bind(user.id, enabled ? 1 : 0, JSON.stringify(changed), channel, now())
      .run()
    // 被拒收停着的：用户改了设置说明在处理，马上可以再试
    await c.env.DB.prepare('UPDATE dm_threads SET blocked_until = NULL WHERE user_id = ?').bind(user.id).run()
    return c.json({ enabled, types, channel })
  })

  // ---------- 后台 ----------

  admin.get('/dm', async (c) => {
    const db = c.env.DB
    const t = now()
    const n = async (sql: string, ...a: unknown[]) => ((await db.prepare(sql).bind(...a).first<{ n: number }>())?.n ?? 0)
    const lim = await limitsOf(db)
    return c.json({
      connected: dmReady(c.env),
      bot: dmReady(c.env) ? await getSetting(db, 'dm_bot_username') : null,
      forum: forumBase(c.env as DEnv),
      site: await siteOrigin(c.env as DEnv),
      backoff_until: Number(await getSetting(db, 'dm_backoff_until')) || null,
      last_error: (await getSetting(db, 'dm_last_error')) || null,
      pending: await n("SELECT COUNT(*) AS n FROM dm_events WHERE status = 'pending'"),
      sent_24h: await n('SELECT COUNT(*) AS n FROM dm_sends WHERE at > ?', t - DAY),
      new_threads_24h: await n("SELECT COUNT(*) AS n FROM dm_sends WHERE new_thread = 1 AND channel = 'forum' AND at > ?", t - DAY),
      failed_24h: await n("SELECT COUNT(*) AS n FROM dm_events WHERE status = 'failed' AND done_at > ?", t - DAY),
      opted_out: await n('SELECT COUNT(*) AS n FROM dm_prefs WHERE enabled = 0'),
      mapp_sent_24h: await n("SELECT COUNT(*) AS n FROM dm_sends WHERE channel = 'mapp' AND at > ?", t - DAY),
      mapp_users: await n(
        "SELECT COUNT(DISTINCT user_id) AS n FROM mapp_notify_permits WHERE template = 'notice' AND used_at IS NULL AND token IS NOT NULL AND expires_at > ?",
        t,
      ),
      limits: lim,
    })
  })

  admin.post('/dm/connect', async (c) => c.json(await startConnect(c)))

  admin.post('/dm/connect/finish', async (c) => {
    const b = await c.req.json<{ payload?: unknown }>().catch(() => null)
    const payload = typeof b?.payload === 'string' ? b.payload.trim() : ''
    if (!payload || payload.length > 4000) return c.json({ error: 'bad_payload', message: '请粘贴论坛授权后显示的那段文字' }, 400)
    const r = await finishConnect(c, payload)
    hooks.resetCredentials()
    if ('error' in r) return c.json(r, 400)
    return c.json(r)
  })

  admin.delete('/dm/connect', async (c) => {
    if (dmReady(c.env)) {
      // 顺手在论坛撤销这个密钥（失败也没关系，本地删掉就不会再用）
      await forumFetch(c.env as DEnv, '/user-api-key/revoke', { method: 'POST', body: '{}' }).catch(() => null)
    }
    await c.env.DB.prepare("DELETE FROM credentials WHERE key IN ('FORUM_PM_API_KEY', 'FORUM_PM_CLIENT_ID')").run()
    await c.env.DB.prepare("DELETE FROM settings WHERE key IN ('dm_bot_username', 'dm_backoff_until', 'dm_last_error')").run()
    hooks.resetCredentials()
    return c.json({ ok: true })
  })

  // 检查密钥还能不能用
  admin.post('/dm/check', async (c) => {
    if (!dmReady(c.env)) return c.json({ error: 'not_connected', message: '还没连上发私信的论坛账号' }, 409)
    const who = await forumWhoami(c.env)
    if (who.ok) await setSetting(c.env.DB, 'dm_bot_username', who.username)
    return c.json(who)
  })

  // 给某个用户（默认自己）发一条管理员消息，马上发
  admin.post('/dm/message', async (c) => {
    const b = await c.req.json<{ username?: unknown; text?: unknown }>().catch(() => null)
    const text = typeof b?.text === 'string' ? b.text.trim() : ''
    if (text.length < 2 || text.length > 2000) return c.json({ error: 'bad_text', message: '消息要 2–2000 个字' }, 400)
    const me = c.get('user')!
    const name = typeof b?.username === 'string' ? b.username.trim().replace(/^@/, '') : ''
    const target = name
      ? await c.env.DB.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE').bind(name).first<{ id: number; username: string }>()
      : { id: me.id, username: me.username }
    if (!target) return c.json({ error: 'no_user', message: '本站没有这个用户（要登录过本站才行）' }, 404)
    if (!dmReady(c.env) && !(await hasPermit(c.env.DB, target.id, 'notice', now()))) {
      return c.json({ error: 'not_connected', message: '还没连上通知号，这个人也没有微应用通知次数' }, 409)
    }
    await c.env.DB.prepare('INSERT INTO dm_events (user_id, kind, ref, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(target.id, 'admin_message', crypto.randomUUID(), text, now())
      .run()
    const r = await runDmDispatch(c.env, { userId: target.id, maxSends: 1 })
    const err = r.sent ? null : (await getSetting(c.env.DB, 'dm_last_error')) || null
    return c.json({ ok: r.sent > 0, to: target.username, queued: r.sent === 0, reason: r.reason ?? null, error: err })
  })

  admin.post('/dm/run', async (c) => c.json(await runDmDispatch(c.env)))
}

/** 每天清理：30 天前的事件和发送记录 */
export async function pruneDm(db: D1Database, at = now()) {
  try {
    await db.prepare("DELETE FROM dm_events WHERE status <> 'pending' AND created_at < ?").bind(at - 30 * DAY).run()
    await db.prepare('DELETE FROM dm_sends WHERE at < ?').bind(at - 30 * DAY).run()
  } catch {
    // 还没跑迁移
  }
}
