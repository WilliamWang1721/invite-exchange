// 站内搜索：像搜索引擎一样按关键词查站内数据。
// 索引在迁移 0016_search.sql 里（search_refs + FTS5 trigram 的 search_fts，各数据表上的触发器自动同步）。
// 主文件里只有一处接入：mountSearch(app, admin)。
//
// 谁能搜到什么：
//   没登录   上架的产品（设了「未登录不可查看」的只给名字和说明，不给库存）、上了排行榜的用户（只按用户名）
//   登录用户 上面这些（含需登录的产品）+ 自己的码、领取、申请、反馈、押金、奖励、打赏
//   管理员   全部：所有产品（含下架）、所有用户、码、领取、申请、反馈、押金、奖励、打赏
//
// 省资源：FTS5 索引（不做全表 LIKE），每页 20 条最多翻 10 页，关键词最长 64 字，
// 没登录的结果在源站内存里缓存 60 秒（前面的 Workers 也按网址缓存 60 秒），按人 / IP 限流。
import type { Context, Hono } from 'hono'
import { clientIp } from './client-ip'
import { CODE_UNEXPIRED } from './code-expiry'
import type { AppEnv } from './index'

type Ctx = Context<AppEnv>
type Viewer = { id: number; is_admin: boolean } | null

export const SEARCH_KINDS = ['product', 'user', 'code', 'claim', 'request', 'report', 'deposit', 'payout', 'tip'] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]
/** 登录用户能搜的「自己的记录」 */
const OWNER_KINDS: SearchKind[] = ['code', 'claim', 'request', 'report', 'deposit', 'payout', 'tip']

export const SEARCH_LIMITS = {
  queryChars: 64,
  terms: 5,
  pageSize: 20,
  maxPage: 10,
  /** 没登录的结果缓存多久 */
  guestCacheMs: 60_000,
  guestCacheEntries: 300,
  /** 每分钟最多搜几次：没登录（按 IP）、登录用户、管理员 */
  perMinute: { guest: 40, user: 60, admin: 150 },
}

const HL_START = '\u0002'
const HL_END = '\u0003'

function fail(c: Ctx, status: 400 | 401 | 403 | 404 | 429, error: string, message: string) {
  return c.json({ error, message }, status)
}

// ---------- 关键词 ----------

export function parseQuery(raw: string | undefined) {
  // oxlint-disable-next-line no-control-regex
  const q = (raw ?? '').normalize('NFKC').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, SEARCH_LIMITS.queryChars)
  const seen = new Set<string>()
  const terms: string[] = []
  for (const t of q.split(/\s+/)) {
    const k = t.toLowerCase()
    if (!t || seen.has(k)) continue
    seen.add(k)
    terms.push(t)
    if (terms.length >= SEARCH_LIMITS.terms) break
  }
  return { q, terms }
}

const chars = (s: string) => [...s].length
const likeEscape = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`

/**
 * 三个字以上的词走 FTS5 索引（trigram 要至少 3 个字）；一两个字的词用 LIKE 在已经命中的行里再筛，
 * 全是短词时才退回到扫索引表（索引表比原表小，也只扫可见范围内的）。
 */
function buildMatch(terms: string[]) {
  const long = terms.filter((t) => chars(t) >= 3)
  const short = terms.filter((t) => chars(t) < 3)
  const match = long.length ? long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ') : null
  return { match, short }
}

// ---------- 限流和缓存（进程内存：Node 单进程准确，Workers 按实例近似） ----------

const hits = new Map<string, { n: number; reset: number }>()

function allow(key: string, limit: number, t = Date.now()) {
  const h = hits.get(key)
  if (!h || h.reset <= t) {
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= t) hits.delete(k)
    hits.set(key, { n: 1, reset: t + 60_000 })
    return true
  }
  h.n++
  return h.n <= limit
}

function clientKey(c: Ctx) {
  const ip = clientIp((n) => c.req.header(n))
  return `ip:${ip || 'local'}`
}

const guestCache = new Map<string, { at: number; body: unknown }>()

function cacheGet(key: string) {
  const hit = guestCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > SEARCH_LIMITS.guestCacheMs) {
    guestCache.delete(key)
    return null
  }
  return hit.body
}

function cachePut(key: string, body: unknown) {
  if (guestCache.size >= SEARCH_LIMITS.guestCacheEntries) {
    const oldest = guestCache.keys().next().value
    if (oldest !== undefined) guestCache.delete(oldest)
  }
  guestCache.set(key, { at: Date.now(), body })
}

/** 测试用：清掉限流计数和缓存 */
export function resetSearchState() {
  hits.clear()
  guestCache.clear()
}

// ---------- 「未登录不可查看」的产品（另一个功能加的 products.login_required 列） ----------
// 和广场一样：没登录的人能看到这类产品的名字和说明，但不查、不给库存数据。
// 两个改动谁先上线都行：这列还没有时当作所有产品都公开；查到没有只记 60 秒，迁移跑完很快就会生效。

let loginColumn: { at: number; has: boolean } | null = null

async function hasLoginRequired(db: D1Database) {
  if (loginColumn && (loginColumn.has || Date.now() - loginColumn.at < 60_000)) return loginColumn.has
  let has = false
  try {
    await db.prepare('SELECT login_required FROM products LIMIT 0').all()
    has = true
  } catch {
    has = false
  }
  loginColumn = { at: Date.now(), has }
  return has
}

// ---------- 查询 ----------

type Hit = { id: number; kind: SearchKind; ref: string; owner_id: number | null; product_key: string | null; title: string; body: string }

async function findHits(db: D1Database, viewer: Viewer, terms: string[], kind: string, page: number) {
  const { match, short } = buildMatch(terms)
  const where: string[] = []
  const args: unknown[] = []
  const arg = (v: unknown) => {
    args.push(v)
    return `?${args.length}`
  }

  if (match) where.push(`search_fts MATCH ${arg(match)}`)
  for (const t of short) {
    const p = arg(likeEscape(t))
    where.push(`(search_fts.title LIKE ${p} ESCAPE '\\' OR search_fts.body LIKE ${p} ESCAPE '\\')`)
  }

  if (!viewer?.is_admin) {
    // 别人的用户记录只能按用户名搜到（不按 LinuxDO 编号、昵称），免得从排行榜反查身份
    const titleHasAll = terms.map((t) => `search_fts.title LIKE ${arg(likeEscape(t))} ESCAPE '\\'`).join(' AND ')
    const onBoard = `EXISTS (SELECT 1 FROM user_prefs up WHERE up.user_id = r.owner_id AND up.show_on_leaderboard = 1)`
    const me = viewer ? arg(viewer.id) : null
    const parts = [`r.scope = 'public'`, `(r.kind = 'user' AND ${onBoard} AND ${titleHasAll})`]
    if (me) parts.push(`(r.scope IN ('owner', 'user') AND r.owner_id = ${me})`)
    where.push(`(${parts.join(' OR ')})`)
  }

  if (kind === 'mine') {
    if (!viewer) return []
    where.push(`r.owner_id = ${arg(viewer.id)} AND r.kind <> 'user'`)
  } else if (kind !== 'all') {
    where.push(`r.kind = ${arg(kind)}`)
  }

  const size = SEARCH_LIMITS.pageSize
  const order = match
    ? `bm25(search_fts, 10.0, 1.0), r.id DESC`
    : `CASE r.kind WHEN 'product' THEN 0 WHEN 'user' THEN 1 ELSE 2 END, r.id DESC`
  const sql = `SELECT r.id, r.kind, r.ref, r.owner_id, r.product_key, search_fts.title AS title, search_fts.body AS body
                 FROM search_fts JOIN search_refs r ON r.id = search_fts.rowid
                WHERE ${where.join(' AND ')}
                ORDER BY ${order}
                LIMIT ${size + 1} OFFSET ${(page - 1) * size}`
  const { results } = await db
    .prepare(sql)
    .bind(...args)
    .all<Hit>()
  return results
}

// ---------- 摘要和高亮 ----------

/** 把命中的词用 \u0002 … \u0003 包起来（前端按这两个字符拆开加粗，不用 HTML） */
export function highlight(text: string, terms: string[]) {
  if (!text || !terms.length) return text
  const pattern = terms
    .slice()
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  return text.replace(new RegExp(pattern, 'giu'), (m) => `${HL_START}${m}${HL_END}`)
}

/** 截一段包含第一个命中词的文字，前后各留一些 */
export function snippet(text: string, terms: string[], width = 60) {
  const s = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  const lower = s.toLowerCase()
  let at = -1
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase())
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  if (s.length <= width) return highlight(s, terms)
  const start = Math.max(0, (at < 0 ? 0 : at) - Math.floor(width / 3))
  const end = Math.min(s.length, start + width)
  return `${start > 0 ? '…' : ''}${highlight(s.slice(start, end), terms)}${end < s.length ? '…' : ''}`
}

// ---------- 结果里显示的信息 ----------

const STATUS: Record<string, Record<string, string>> = {
  code: { available: '在池子里', claimed: '已领完', withdrawn: '已撤回' },
  request: { pending: '待审核', approved: '已通过', rejected: '已拒绝', canceled: '已撤回' },
  report: { open: '待处理', confirmed: '确认无效', dismissed: '已驳回' },
  deposit: {
    pending: '待付款', paid: '已付款', used: '已用于领码', refund_due: '待退款', refunding: '退款中',
    refunded: '已退款', refund_failed: '退款失败', forfeited: '已扣除',
  },
  payout: { pending: '待发放', held: '暂缓', sending: '发放中', sent: '已发放', failed: '发放失败', canceled: '已取消' },
  tip: { pending: '待付款', paid: '已付款', forwarding: '转交中', forwarded: '已转交', forward_failed: '转交失败' },
}

export const KIND_LABEL: Record<SearchKind, string> = {
  product: '产品', user: '用户', code: '邀请码', claim: '领取记录', request: '产品申请', report: '反馈',
  deposit: '接力押金', payout: 'LDC 奖励', tip: '打赏',
}

const ldc = (cents: number | null | undefined) => (cents == null ? '' : `${Number((cents / 100).toFixed(2))} LDC`)
const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ')

type Info = { title: string; meta: string; at: number | null }

/** 每种记录一次查询，把这一页要显示的名字、状态、时间补齐 */
async function describe(db: D1Database, viewer: Viewer, hits: Hit[]) {
  const admin = Boolean(viewer?.is_admin)
  const byKind = new Map<SearchKind, string[]>()
  for (const h of hits) byKind.set(h.kind, [...(byKind.get(h.kind) ?? []), h.ref])
  const info = new Map<string, Info>()
  const put = (kind: string, ref: string, v: Info) => info.set(`${kind}:${ref}`, v)
  const ids = (k: SearchKind) => JSON.stringify(byKind.get(k) ?? [])
  const IN = `IN (SELECT value FROM json_each(?1))`
  type Row = Record<string, string | number | null>
  const rows = async (k: SearchKind, sql: string) =>
    byKind.has(k) ? (await db.prepare(sql).bind(ids(k)).all<Row>()).results : []

  // 没登录时「未登录不可查看」的产品不查库存（CASE 不成立时子查询不会执行）
  const locked = !viewer && byKind.has('product') && (await hasLoginRequired(db)) ? 'p.login_required = 1' : '0'
  const jobs: Promise<void>[] = []
  jobs.push(
    rows(
      'product',
      `SELECT p.key, p.name, p.description, p.active, ${locked} AS locked,
              CASE WHEN ${locked} THEN NULL
                   ELSE (SELECT COUNT(*) FROM codes c WHERE c.product_key = p.key AND c.status = 'available' AND ${CODE_UNEXPIRED}) END AS available
         FROM products p WHERE p.key ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('product', String(r.key), {
          title: String(r.name),
          meta: join(r.active ? null : '已下架', r.locked ? '登录后查看库存' : `池子里 ${r.available} 个码`),
          at: null,
        })
    }),
  )
  jobs.push(
    rows(
      'user',
      `SELECT u.id, u.username, u.name, u.trust_level, u.linuxdo_id, u.created_at, u.xt_level
         FROM users u WHERE CAST(u.id AS TEXT) ${IN}`,
    ).then((rs) => {
      for (const r of rs) {
        const self = viewer?.id === r.id
        put('user', String(r.id), {
          title: String(r.username),
          meta:
            admin || self
              ? join(r.name ? String(r.name) : null, `信任等级 ${r.trust_level}`, admin ? `LinuxDO #${r.linuxdo_id}` : null)
              : '排行榜用户',
          at: admin ? Number(r.created_at) : null,
        })
      }
    }),
  )
  jobs.push(
    rows(
      'code',
      `SELECT c.id, c.status, c.created_at, p.name AS product, u.username AS sharer
         FROM codes c JOIN products p ON p.key = c.product_key JOIN users u ON u.id = c.sharer_id WHERE c.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('code', String(r.id), {
          title: `${r.product} 的邀请码`,
          meta: join(STATUS.code[String(r.status)] ?? String(r.status), admin && `分享者 ${r.sharer}`),
          at: Number(r.created_at),
        })
    }),
  )
  jobs.push(
    rows(
      'claim',
      `SELECT x.id, x.claimed_at, x.void_at, p.name AS product, u.username AS claimer, s.username AS sharer
         FROM claims x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.user_id
         JOIN users s ON s.id = x.sharer_id WHERE x.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('claim', String(r.id), {
          title: `领到的 ${r.product}`,
          meta: join(r.void_at ? '已作废' : '有效', admin && `领取人 ${r.claimer}`, admin && `分享者 ${r.sharer}`),
          at: Number(r.claimed_at),
        })
    }),
  )
  jobs.push(
    rows(
      'request',
      `SELECT q.id, q.name, q.status, q.created_at, u.username FROM product_requests q JOIN users u ON u.id = q.user_id WHERE q.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('request', String(r.id), {
          title: `申请上架 ${r.name}`,
          meta: join(STATUS.request[String(r.status)] ?? String(r.status), admin && `申请人 ${r.username}`),
          at: Number(r.created_at),
        })
    }),
  )
  jobs.push(
    rows(
      'report',
      `SELECT r.id, r.status, r.self_return, r.created_at, p.name AS product, u.username AS reporter
         FROM reports r JOIN products p ON p.key = r.product_key JOIN users u ON u.id = r.reporter_id WHERE r.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('report', String(r.id), {
          title: `${r.product} ${r.self_return ? '退回' : '码不能用的反馈'}`,
          meta: join(STATUS.report[String(r.status)] ?? String(r.status), admin && `反馈人 ${r.reporter}`),
          at: Number(r.created_at),
        })
    }),
  )
  jobs.push(
    rows(
      'deposit',
      `SELECT d.id, d.status, d.amount_cents, d.created_at, d.queued, p.name AS product, u.username
         FROM relay_deposits d JOIN products p ON p.key = d.product_key JOIN users u ON u.id = d.user_id WHERE d.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('deposit', String(r.id), {
          title: `${r.product} ${r.queued ? '排队押金' : '接力押金'}`,
          meta: join(ldc(Number(r.amount_cents)), STATUS.deposit[String(r.status)] ?? String(r.status), admin && `付款人 ${r.username}`),
          at: Number(r.created_at),
        })
    }),
  )
  jobs.push(
    rows(
      'payout',
      `SELECT o.id, o.kind, o.status, o.amount_cents, o.created_at, p.name AS product, u.username
         FROM payouts o JOIN products p ON p.key = o.product_key JOIN users u ON u.id = o.sharer_id WHERE o.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('payout', String(r.id), {
          title: `${r.product} ${r.kind === 'share' ? '分享奖励' : '领取奖励'}`,
          meta: join(ldc(Number(r.amount_cents)), STATUS.payout[String(r.status)] ?? String(r.status), admin && `收款人 ${r.username}`),
          at: Number(r.created_at),
        })
    }),
  )
  jobs.push(
    rows(
      'tip',
      `SELECT t.id, t.target, t.status, t.amount_cents, t.created_at, f.username AS from_name, o.username AS to_name
         FROM tips t JOIN users f ON f.id = t.from_user_id LEFT JOIN users o ON o.id = t.to_user_id WHERE t.id ${IN}`,
    ).then((rs) => {
      for (const r of rs)
        put('tip', String(r.id), {
          title: r.target === 'sharer' ? `打赏 ${r.to_name ?? '分享者'}` : '打赏服务商',
          meta: join(ldc(Number(r.amount_cents)), STATUS.tip[String(r.status)] ?? String(r.status), admin && `打赏人 ${r.from_name}`),
          at: Number(r.created_at),
        })
    }),
  )
  await Promise.all(jobs)
  return info
}

export type SearchResult = {
  kind: SearchKind
  ref: string
  /** 标题和摘要里 \u0002…\u0003 之间是命中的词 */
  title: string
  snippet: string | null
  meta: string
  at: number | null
  product_key: string | null
  /** 这条是不是我自己的记录 */
  mine: boolean
}

async function search(db: D1Database, viewer: Viewer, terms: string[], kind: string, page: number) {
  const hits = await findHits(db, viewer, terms, kind, page)
  const more = hits.length > SEARCH_LIMITS.pageSize
  const shown = hits.slice(0, SEARCH_LIMITS.pageSize)
  const info = await describe(db, viewer, shown)
  const results: SearchResult[] = []
  for (const h of shown) {
    const i = info.get(`${h.kind}:${h.ref}`)
    if (!i) continue // 原记录刚被删掉
    const mine = Boolean(viewer && h.owner_id === viewer.id)
    // 用户的昵称、LinuxDO 编号只给本人和管理员看；别的记录的内容（码、备注、单号）只有本人和管理员能搜到
    const showBody = h.kind !== 'user' || viewer?.is_admin || mine
    results.push({
      kind: h.kind,
      ref: h.ref,
      title: highlight(i.title, terms),
      snippet: showBody ? snippet(h.body, terms) || null : null,
      meta: i.meta,
      at: i.at,
      product_key: h.product_key,
      mine,
    })
  }
  return { results, has_more: more }
}

// ---------- 详情（管理员点开一条记录看全部字段） ----------

type Field = { label: string; value: string }

async function detail(db: D1Database, kind: SearchKind, ref: string): Promise<Field[] | null> {
  const one = (sql: string) => db.prepare(sql).bind(ref).first<Record<string, string | number | null>>()
  const time = (v: unknown) => (v == null ? '' : new Date(Number(v)).toISOString().replace('T', ' ').slice(0, 19) + ' UTC')
  const f = (label: string, v: unknown) => ({ label, value: v == null || v === '' ? '—' : String(v) })
  switch (kind) {
    case 'product': {
      const r = await one(`SELECT * FROM products WHERE key = ?1`)
      return r && [f('名字', r.name), f('标识', r.key), f('说明', r.description), f('上架', r.active ? '是' : '否'), f('模式', r.mode === 'multi' ? '多人码' : '一次性码'), f('创建时间', time(r.created_at))]
    }
    case 'user': {
      const r = await one(`SELECT * FROM users WHERE CAST(id AS TEXT) = ?1`)
      return r && [f('用户名', r.username), f('昵称', r.name), f('LinuxDO 编号', r.linuxdo_id), f('信任等级', r.trust_level), f('信用等级', r.xt_level), f('注册时间', time(r.created_at)), f('最近登录', time(r.last_login_at))]
    }
    case 'code': {
      const r = await one(`SELECT c.*, p.name AS product, u.username AS sharer, v.username AS claimer FROM codes c JOIN products p ON p.key = c.product_key JOIN users u ON u.id = c.sharer_id LEFT JOIN users v ON v.id = c.claimed_by WHERE c.id = ?1`)
      return r && [f('产品', r.product), f('码', r.code), f('备注', r.note), f('状态', STATUS.code[String(r.status)] ?? r.status), f('可用次数', r.max_uses), f('分享者', r.sharer), f('领取人', r.claimer), f('分享时间', time(r.created_at)), f('编号', r.id)]
    }
    case 'claim': {
      const r = await one(`SELECT x.*, p.name AS product, u.username AS claimer, s.username AS sharer FROM claims x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.user_id JOIN users s ON s.id = x.sharer_id WHERE x.id = ?1`)
      return r && [f('产品', r.product), f('码', r.code), f('领取人', r.claimer), f('分享者', r.sharer), f('领取时间', time(r.claimed_at)), f('作废时间', time(r.void_at)), f('编号', r.id)]
    }
    case 'request': {
      const r = await one(`SELECT q.*, u.username FROM product_requests q JOIN users u ON u.id = q.user_id WHERE q.id = ?1`)
      return r && [f('产品名', r.name), f('说明', r.description), f('申请人', r.username), f('状态', STATUS.request[String(r.status)] ?? r.status), f('管理员备注', r.admin_note), f('申请时间', time(r.created_at)), f('编号', r.id)]
    }
    case 'report': {
      const r = await one(`SELECT x.*, p.name AS product, u.username AS reporter, s.username AS sharer FROM reports x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.reporter_id JOIN users s ON s.id = x.sharer_id WHERE x.id = ?1`)
      return r && [f('产品', r.product), f('类型', r.self_return ? '退回' : '码不能用'), f('原因', r.reason), f('反馈人', r.reporter), f('分享者', r.sharer), f('状态', STATUS.report[String(r.status)] ?? r.status), f('时间', time(r.created_at)), f('编号', r.id)]
    }
    case 'deposit': {
      const r = await one(`SELECT d.*, p.name AS product, u.username FROM relay_deposits d JOIN products p ON p.key = d.product_key JOIN users u ON u.id = d.user_id WHERE d.id = ?1`)
      return r && [f('产品', r.product), f('付款人', r.username), f('金额', ldc(Number(r.amount_cents))), f('状态', STATUS.deposit[String(r.status)] ?? r.status), f('排队', r.queued ? '是' : '否'), f('LDC 单号', r.trade_no), f('出错', r.error), f('付款时间', time(r.paid_at)), f('退款时间', time(r.refunded_at)), f('编号', r.id)]
    }
    case 'payout': {
      const r = await one(`SELECT o.*, p.name AS product, u.username FROM payouts o JOIN products p ON p.key = o.product_key JOIN users u ON u.id = o.sharer_id WHERE o.id = ?1`)
      return r && [f('产品', r.product), f('收款人', r.username), f('类型', r.kind === 'share' ? '分享奖励' : '领取奖励'), f('金额', ldc(Number(r.amount_cents))), f('状态', STATUS.payout[String(r.status)] ?? r.status), f('LDC 单号', r.trade_no), f('出错', r.error), f('发放时间', time(r.sent_at)), f('编号', r.id)]
    }
    case 'tip': {
      const r = await one(`SELECT t.*, a.username AS from_name, b.username AS to_name FROM tips t JOIN users a ON a.id = t.from_user_id LEFT JOIN users b ON b.id = t.to_user_id WHERE t.id = ?1`)
      return r && [f('打赏人', r.from_name), f('给', r.target === 'sharer' ? r.to_name : '服务商'), f('金额', ldc(Number(r.amount_cents))), f('状态', STATUS.tip[String(r.status)] ?? r.status), f('付款单号', r.trade_no), f('转交单号', r.forward_trade_no), f('出错', r.error), f('时间', time(r.created_at)), f('编号', r.id)]
    }
  }
}

// ---------- 接口 ----------

export function mountSearch(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // GET /api/search?q=关键词&kind=all|product|user|mine|code|…&page=1
  app.get('/search', async (c) => {
    const user = c.get('user')
    const viewer: Viewer = user ? { id: user.id, is_admin: user.is_admin } : null
    const { q, terms } = parseQuery(c.req.query('q'))
    if (!terms.length) return fail(c, 400, 'empty_query', '请输入要搜的关键词')

    const kindQ = c.req.query('kind') ?? 'all'
    const allowed = new Set<string>(['all', 'product', 'user'])
    if (viewer) allowed.add('mine')
    if (viewer?.is_admin) for (const k of SEARCH_KINDS) allowed.add(k)
    else if (viewer) for (const k of OWNER_KINDS) allowed.add(k)
    if (!allowed.has(kindQ)) return fail(c, viewer ? 403 : 401, 'kind_not_allowed', viewer ? '没有权限搜这类数据' : '登录后才能搜这类数据')
    const page = Math.min(SEARCH_LIMITS.maxPage, Math.max(1, Math.floor(Number(c.req.query('page')) || 1)))

    const limit = viewer?.is_admin ? SEARCH_LIMITS.perMinute.admin : viewer ? SEARCH_LIMITS.perMinute.user : SEARCH_LIMITS.perMinute.guest
    if (!allow(viewer ? `u:${viewer.id}` : clientKey(c), limit)) return fail(c, 429, 'too_many_searches', '搜得太快了，过一分钟再试')

    const cacheKey = viewer ? null : JSON.stringify([terms.map((t) => t.toLowerCase()), kindQ, page])
    if (cacheKey) {
      const hit = cacheGet(cacheKey)
      if (hit) {
        c.header('cache-control', 'public, max-age=60')
        return c.json(hit)
      }
    }
    const t0 = Date.now()
    const { results, has_more } = await search(c.env.DB, viewer, terms, kindQ, page)
    const body = { q, kind: kindQ, page, page_size: SEARCH_LIMITS.pageSize, has_more, results, took_ms: Date.now() - t0 }
    if (cacheKey) {
      cachePut(cacheKey, body)
      c.header('cache-control', 'public, max-age=60')
    } else {
      c.header('cache-control', 'private, no-store')
    }
    return c.json(body)
  })

  // GET /api/admin/search/:kind/:ref：管理员点开一条结果看全部字段
  admin.get('/search/:kind/:ref', async (c) => {
    const kind = c.req.param('kind') as SearchKind
    if (!SEARCH_KINDS.includes(kind)) return fail(c, 404, 'no_kind', '没有这类记录')
    const fields = await detail(c.env.DB, kind, c.req.param('ref'))
    if (!fields) return fail(c, 404, 'not_found', '这条记录不存在或已删除')
    return c.json({ kind, ref: c.req.param('ref'), label: KIND_LABEL[kind], fields })
  })
}
