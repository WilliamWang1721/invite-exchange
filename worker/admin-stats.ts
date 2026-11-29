// DO Exchange 管理员全站数据统计总览（每日缓存 + 手动刷新 + 没收 LDC）与全渠道管理员消息中心
import type { Hono } from 'hono'
import type { AppEnv } from './index'

export const OVERVIEW_TTL_MS = 24 * 60 * 60 * 1000 // 24 小时
const MANUAL_COOLDOWN_MS = 15 * 1000 // 15 秒防连点冷却
const SNAPSHOT_KEY = 'overview'

export type AdminOverviewStats = {
  forfeited_ldc: {
    total_cents: number
    total_count: number
    relay_cents: number
    relay_count: number
    trust_cents: number
    trust_count: number
  }
  finance: {
    payouts_sent_cents: number
    payouts_sent_count: number
    payouts_pending_cents: number
    payouts_failed_count: number
    relay_held_cents: number
    relay_refunded_cents: number
    trust_active_cents: number
    trust_refunded_cents: number
    tips_paid_cents: number
    tips_paid_count: number
    paid_orders_cents: number
    paid_orders_completed: number
  }
  invite_pool: {
    products_total: number
    products_active: number
    product_requests_pending: number
    codes_total: number
    codes_available: number
    codes_claimed: number
    codes_withdrawn: number
    codes_with_expiry: number
    claims_total: number
    claims_7d: number
    claims_voided: number
    queue_waiting: number
    queue_offers_active: number
  }
  carpool: {
    products_total: number
    products_active: number
    requests_pending: number
    rides_total: number
    rides_open: number
    rides_departed: number
    members_total: number
    chain_blocks_total: number
  }
  users: {
    total: number
    new_7d: number
    tl2_plus: number
    passkeys_total: number
    api_tokens_active: number
  }
  support: {
    reports_total: number
    reports_open: number
    feedback_total: number
    feedback_open: number
    appeals_total: number
    appeals_open: number
    faqs_total: number
    faqs_site: number
    faqs_product: number
  }
}

export type AdminOverviewResponse = {
  cached: boolean
  computed_at: number
  next_refresh_at: number
  trigger_source: string
  data: AdminOverviewStats
}

async function safeFirst<T>(db: D1Database, sql: string, binds: unknown[] = []): Promise<T | null> {
  try {
    const stmt = db.prepare(sql)
    return await (binds.length ? stmt.bind(...binds) : stmt).first<T>()
  } catch {
    return null
  }
}

export async function computeAdminOverview(db: D1Database, nowMs = Date.now()): Promise<AdminOverviewStats> {
  const weekAgo = nowMs - 7 * 24 * 60 * 60 * 1000

  const [
    relayDep,
    trustStake,
    payouts,
    tips,
    paidOrders,
    products,
    prodReqs,
    codes,
    claims,
    queueOffers,
    carpoolProds,
    carpoolReqs,
    carpoolRides,
    carpoolMembers,
    chainBlocks,
    users,
    passkeys,
    apiTokens,
    reports,
    tickets,
    faqs,
  ] = await Promise.all([
    safeFirst<{
      forfeited_cents: number | null
      forfeited_cnt: number | null
      held_cents: number | null
      refunded_cents: number | null
      queue_waiting: number | null
    }>(
      db,
      `SELECT
        SUM(CASE WHEN status = 'forfeited' THEN amount_cents ELSE 0 END) AS forfeited_cents,
        SUM(CASE WHEN status = 'forfeited' THEN 1 ELSE 0 END) AS forfeited_cnt,
        SUM(CASE WHEN status IN ('paid', 'used', 'refund_due', 'refunding') THEN amount_cents ELSE 0 END) AS held_cents,
        SUM(CASE WHEN status = 'refunded' THEN amount_cents ELSE 0 END) AS refunded_cents,
        SUM(CASE WHEN queued = 1 AND status = 'paid' THEN 1 ELSE 0 END) AS queue_waiting
       FROM relay_deposits`,
    ),
    safeFirst<{
      forfeited_cents: number | null
      forfeited_cnt: number | null
      active_cents: number | null
      refunded_cents: number | null
    }>(
      db,
      `SELECT
        SUM(CASE WHEN status = 'forfeited' THEN amount_cents ELSE 0 END) AS forfeited_cents,
        SUM(CASE WHEN status = 'forfeited' THEN 1 ELSE 0 END) AS forfeited_cnt,
        SUM(CASE WHEN status IN ('paid', 'refunding') THEN amount_cents ELSE 0 END) AS active_cents,
        SUM(CASE WHEN status = 'refunded' THEN amount_cents ELSE 0 END) AS refunded_cents
       FROM trust_stakes`,
    ),
    safeFirst<{
      sent_cents: number | null
      sent_cnt: number | null
      pending_cents: number | null
      failed_cnt: number | null
    }>(
      db,
      `SELECT
        SUM(CASE WHEN status = 'sent' THEN amount_cents ELSE 0 END) AS sent_cents,
        SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_cnt,
        SUM(CASE WHEN status IN ('pending', 'held', 'sending') THEN amount_cents ELSE 0 END) AS pending_cents,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt
       FROM payouts`,
    ),
    safeFirst<{ paid_cents: number | null; paid_cnt: number | null }>(
      db,
      `SELECT
        SUM(CASE WHEN status IN ('paid', 'forwarding', 'forwarded') THEN amount_cents ELSE 0 END) AS paid_cents,
        SUM(CASE WHEN status IN ('paid', 'forwarding', 'forwarded') THEN 1 ELSE 0 END) AS paid_cnt
       FROM tips`,
    ),
    safeFirst<{ completed_cents: number | null; completed_cnt: number | null }>(
      db,
      `SELECT
        SUM(CASE WHEN status = 'completed' THEN price_cents ELSE 0 END) AS completed_cents,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_cnt
       FROM paid_orders`,
    ),
    safeFirst<{ total: number | null; active: number | null }>(
      db,
      `SELECT COUNT(*) AS total, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active FROM products`,
    ),
    safeFirst<{ pending: number | null }>(
      db,
      `SELECT COUNT(*) AS pending FROM product_requests WHERE status = 'pending'`,
    ),
    safeFirst<{
      total: number | null
      available: number | null
      claimed: number | null
      withdrawn: number | null
      with_expiry: number | null
    }>(
      db,
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'available' AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS available,
        SUM(CASE WHEN status = 'claimed' THEN 1 ELSE 0 END) AS claimed,
        SUM(CASE WHEN status = 'withdrawn' THEN 1 ELSE 0 END) AS withdrawn,
        SUM(CASE WHEN expires_at IS NOT NULL THEN 1 ELSE 0 END) AS with_expiry
       FROM codes`,
      [nowMs],
    ),
    safeFirst<{ total: number | null; last_7d: number | null; voided: number | null }>(
      db,
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN claimed_at >= ? THEN 1 ELSE 0 END) AS last_7d,
        SUM(CASE WHEN void_at IS NOT NULL THEN 1 ELSE 0 END) AS voided
       FROM claims`,
      [weekAgo],
    ),
    safeFirst<{ active: number | null }>(
      db,
      `SELECT COUNT(*) AS active FROM relay_queue_offers WHERE status = 'offered' AND expires_at > ?`,
      [nowMs],
    ),
    safeFirst<{ total: number | null; active: number | null }>(
      db,
      `SELECT COUNT(*) AS total, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active FROM carpool_products`,
    ),
    safeFirst<{ pending: number | null }>(
      db,
      `SELECT COUNT(*) AS pending FROM carpool_product_requests WHERE status = 'pending'`,
    ),
    safeFirst<{ total: number | null; open: number | null; departed: number | null }>(
      db,
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN status IN ('departed', 'completed') THEN 1 ELSE 0 END) AS departed
       FROM carpool_rides`,
    ),
    safeFirst<{ total: number | null }>(db, `SELECT COUNT(*) AS total FROM carpool_members`),
    safeFirst<{ total: number | null }>(db, `SELECT COUNT(*) AS total FROM agreement_chain_blocks`),
    safeFirst<{ total: number | null; new_7d: number | null; tl2_plus: number | null }>(
      db,
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new_7d,
        SUM(CASE WHEN trust_level >= 2 THEN 1 ELSE 0 END) AS tl2_plus
       FROM users`,
      [weekAgo],
    ),
    safeFirst<{ total: number | null }>(db, `SELECT COUNT(*) AS total FROM passkeys`),
    safeFirst<{ active: number | null }>(db, `SELECT COUNT(*) AS active FROM api_tokens WHERE revoked_at IS NULL`),
    safeFirst<{ total: number | null; open: number | null }>(
      db,
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open FROM reports`,
    ),
    safeFirst<{
      feedback_total: number | null
      feedback_open: number | null
      appeals_total: number | null
      appeals_open: number | null
    }>(
      db,
      `SELECT
        SUM(CASE WHEN kind = 'feedback' THEN 1 ELSE 0 END) AS feedback_total,
        SUM(CASE WHEN kind = 'feedback' AND status = 'open' THEN 1 ELSE 0 END) AS feedback_open,
        SUM(CASE WHEN kind = 'appeal' THEN 1 ELSE 0 END) AS appeals_total,
        SUM(CASE WHEN kind = 'appeal' AND status = 'open' THEN 1 ELSE 0 END) AS appeals_open
       FROM tickets`,
    ),
    safeFirst<{ total: number | null; site: number | null; product: number | null }>(
      db,
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN product_key IS NULL THEN 1 ELSE 0 END) AS site,
        SUM(CASE WHEN product_key IS NOT NULL THEN 1 ELSE 0 END) AS product
       FROM product_faqs WHERE active = 1`,
    ),
  ])

  const cpForf = await safeFirst<{ cents: number | null; cnt: number | null }>(
    db,
    `SELECT SUM(amount_cents) AS cents, COUNT(*) AS cnt FROM carpool_ldc_orders WHERE status = 'forfeited' OR (kind = 'platform_penalty' AND status = 'paid')`,
  )
  const cpForfCents = Number(cpForf?.cents ?? 0)
  const cpForfCnt = Number(cpForf?.cnt ?? 0)
  const relayForfCents = Number(relayDep?.forfeited_cents ?? 0)
  const relayForfCnt = Number(relayDep?.forfeited_cnt ?? 0)
  const trustForfCents = Number(trustStake?.forfeited_cents ?? 0)
  const trustForfCnt = Number(trustStake?.forfeited_cnt ?? 0)

  return {
    forfeited_ldc: {
      total_cents: relayForfCents + trustForfCents + cpForfCents,
      total_count: relayForfCnt + trustForfCnt + cpForfCnt,
      relay_cents: relayForfCents,
      relay_count: relayForfCnt,
      trust_cents: trustForfCents,
      trust_count: trustForfCnt,
    },
    finance: {
      payouts_sent_cents: Number(payouts?.sent_cents ?? 0),
      payouts_sent_count: Number(payouts?.sent_cnt ?? 0),
      payouts_pending_cents: Number(payouts?.pending_cents ?? 0),
      payouts_failed_count: Number(payouts?.failed_cnt ?? 0),
      relay_held_cents: Number(relayDep?.held_cents ?? 0),
      relay_refunded_cents: Number(relayDep?.refunded_cents ?? 0),
      trust_active_cents: Number(trustStake?.active_cents ?? 0),
      trust_refunded_cents: Number(trustStake?.refunded_cents ?? 0),
      tips_paid_cents: Number(tips?.paid_cents ?? 0),
      tips_paid_count: Number(tips?.paid_cnt ?? 0),
      paid_orders_cents: Number(paidOrders?.completed_cents ?? 0),
      paid_orders_completed: Number(paidOrders?.completed_cnt ?? 0),
    },
    invite_pool: {
      products_total: Number(products?.total ?? 0),
      products_active: Number(products?.active ?? 0),
      product_requests_pending: Number(prodReqs?.pending ?? 0),
      codes_total: Number(codes?.total ?? 0),
      codes_available: Number(codes?.available ?? 0),
      codes_claimed: Number(codes?.claimed ?? 0),
      codes_withdrawn: Number(codes?.withdrawn ?? 0),
      codes_with_expiry: Number(codes?.with_expiry ?? 0),
      claims_total: Number(claims?.total ?? 0),
      claims_7d: Number(claims?.last_7d ?? 0),
      claims_voided: Number(claims?.voided ?? 0),
      queue_waiting: Number(relayDep?.queue_waiting ?? 0),
      queue_offers_active: Number(queueOffers?.active ?? 0),
    },
    carpool: {
      products_total: Number(carpoolProds?.total ?? 0),
      products_active: Number(carpoolProds?.active ?? 0),
      requests_pending: Number(carpoolReqs?.pending ?? 0),
      rides_total: Number(carpoolRides?.total ?? 0),
      rides_open: Number(carpoolRides?.open ?? 0),
      rides_departed: Number(carpoolRides?.departed ?? 0),
      members_total: Number(carpoolMembers?.total ?? 0),
      chain_blocks_total: Number(chainBlocks?.total ?? 0),
    },
    users: {
      total: Number(users?.total ?? 0),
      new_7d: Number(users?.new_7d ?? 0),
      tl2_plus: Number(users?.tl2_plus ?? 0),
      passkeys_total: Number(passkeys?.total ?? 0),
      api_tokens_active: Number(apiTokens?.active ?? 0),
    },
    support: {
      reports_total: Number(reports?.total ?? 0),
      reports_open: Number(reports?.open ?? 0),
      feedback_total: Number(tickets?.feedback_total ?? 0),
      feedback_open: Number(tickets?.feedback_open ?? 0),
      appeals_total: Number(tickets?.appeals_total ?? 0),
      appeals_open: Number(tickets?.appeals_open ?? 0),
      faqs_total: Number(faqs?.total ?? 0),
      faqs_site: Number(faqs?.site ?? 0),
      faqs_product: Number(faqs?.product ?? 0),
    },
  }
}

export async function getAdminOverview(
  db: D1Database,
  options: { force?: boolean; actorId?: number | null; triggerSource?: 'auto' | 'manual' | 'cron'; nowMs?: number } = {},
): Promise<AdminOverviewResponse & { cooldown_remaining_ms?: number }> {
  const nowMs = options.nowMs ?? Date.now()
  const existing = await safeFirst<{ payload_json: string; computed_at: number; trigger_source: string }>(
    db,
    'SELECT payload_json, computed_at, trigger_source FROM admin_stats_snapshots WHERE key = ?',
    [SNAPSHOT_KEY],
  )

  if (!options.force && existing && nowMs - existing.computed_at < OVERVIEW_TTL_MS) {
    try {
      const parsed = JSON.parse(existing.payload_json) as AdminOverviewStats
      return {
        cached: true,
        computed_at: existing.computed_at,
        next_refresh_at: existing.computed_at + OVERVIEW_TTL_MS,
        trigger_source: existing.trigger_source,
        data: parsed,
      }
    } catch {
      // 缓存损坏时降级重算
    }
  }

  if (
    options.force &&
    options.triggerSource === 'manual' &&
    existing &&
    nowMs - existing.computed_at < MANUAL_COOLDOWN_MS
  ) {
    const parsed = JSON.parse(existing.payload_json) as AdminOverviewStats
    return {
      cached: true,
      computed_at: existing.computed_at,
      next_refresh_at: existing.computed_at + OVERVIEW_TTL_MS,
      trigger_source: existing.trigger_source,
      cooldown_remaining_ms: MANUAL_COOLDOWN_MS - (nowMs - existing.computed_at),
      data: parsed,
    }
  }

  const data = await computeAdminOverview(db, nowMs)
  const triggerSource = options.triggerSource ?? 'auto'
  await db
    .prepare(
      `INSERT INTO admin_stats_snapshots (key, payload_json, computed_at, computed_by, trigger_source)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         payload_json = excluded.payload_json,
         computed_at = excluded.computed_at,
         computed_by = excluded.computed_by,
         trigger_source = excluded.trigger_source`,
    )
    .bind(SNAPSHOT_KEY, JSON.stringify(data), nowMs, options.actorId ?? null, triggerSource)
    .run()
    .catch(() => {})

  return {
    cached: false,
    computed_at: nowMs,
    next_refresh_at: nowMs + OVERVIEW_TTL_MS,
    trigger_source: triggerSource,
    data,
  }
}

export async function refreshAdminOverviewDaily(db: D1Database): Promise<void> {
  await getAdminOverview(db, { force: true, triggerSource: 'cron' }).catch(() => {})
}

// ---------- 管理员全渠道消息中心 ----------

export type OutboundChannel =
  | 'report_feedback'
  | 'appeal'
  | 'admin_dm'
  | 'order_event'
  | 'relay_notice'
  | 'system_notice'

function classifyUserMessageChannel(msgType: string | null | undefined, content: string): OutboundChannel {
  if (msgType === 'order_event') return 'order_event'
  if (msgType === 'system_notice') return 'system_notice'
  if (/申诉|二次分享|断链/.test(content)) return 'appeal'
  if (/反馈|问题报告|不可用|放回号池|产品申请|退还/.test(content)) return 'report_feedback'
  return 'admin_dm'
}

const RELAY_KIND_LABEL: Record<string, string> = {
  dead_chain: '产品接力链全断，自动退还未使用押金',
  idle_deposit: '押金长时间未使用，自动退还',
  queue_expired: '排队留码超时退回',
}

export function mountAdminStats(admin: Hono<AppEnv>) {
  // 1. 每日缓存的全站管理员数据总览
  admin.get('/stats/overview', async (c) => {
    const u = c.get('user')
    const res = await getAdminOverview(c.env.DB, { force: false, actorId: u?.id ?? null, triggerSource: 'auto' })
    return c.json(res)
  })

  admin.post('/stats/overview/refresh', async (c) => {
    const u = c.get('user')
    const res = await getAdminOverview(c.env.DB, { force: true, actorId: u?.id ?? null, triggerSource: 'manual' })
    return c.json(res)
  })

  // 2. 管理员全渠道消息中心（汇总 user_messages + relay_notices，支持查看对方已读/未读状态与回复）
  admin.get('/messages/center', async (c) => {
    const readStatus = (c.req.query('read_status') ?? 'all').trim() // all | unread | read | replied
    const channelFilter = (c.req.query('channel') ?? 'all').trim()
    const q = (c.req.query('q') ?? '').trim().toLowerCase()
    const limit = Math.min(200, Math.max(10, Number(c.req.query('limit') ?? 60) || 60))
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0)

    const [umRes, rnRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT m.id, m.content, m.created_at, m.read_at, m.reply_content, m.replied_at, m.reply_handled_at,
                m.msg_type,
                su.username AS sender_username, su.avatar_url AS sender_avatar,
                ru.username AS recipient_username, ru.avatar_url AS recipient_avatar
         FROM user_messages m
         LEFT JOIN users su ON su.id = m.sender_id
         JOIN users ru ON ru.id = m.recipient_id
         ORDER BY m.created_at DESC
         LIMIT 500`,
      )
        .all<{
          id: string
          content: string
          created_at: number
          read_at: number | null
          reply_content: string | null
          replied_at: number | null
          reply_handled_at: number | null
          msg_type: string | null
          sender_username: string | null
          sender_avatar: string | null
          recipient_username: string
          recipient_avatar: string | null
        }>()
        .catch(() => ({ results: [] })),
      c.env.DB.prepare(
        `SELECT n.id, n.kind, n.product_key, n.amount_cents, n.created_at, n.read_at,
                u.username AS recipient_username, u.avatar_url AS recipient_avatar,
                p.name AS product_name
         FROM relay_notices n
         JOIN users u ON u.id = n.user_id
         LEFT JOIN products p ON p.key = n.product_key
         ORDER BY n.created_at DESC
         LIMIT 300`,
      )
        .all<{
          id: string
          kind: string
          product_key: string
          amount_cents: number
          created_at: number
          read_at: number | null
          recipient_username: string
          recipient_avatar: string | null
          product_name: string | null
        }>()
        .catch(() => ({ results: [] })),
    ])

    const allItems = [
      ...(umRes.results ?? []).map((m) => ({
        id: m.id,
        source_table: 'user_messages' as const,
        channel: classifyUserMessageChannel(m.msg_type, m.content),
        can_reply: true,
        sender_username: m.sender_username ?? '系统',
        recipient_username: m.recipient_username,
        recipient_avatar: m.recipient_avatar,
        content: m.content,
        created_at: m.created_at,
        read_at: m.read_at,
        reply_content: m.reply_content,
        replied_at: m.replied_at,
        reply_handled_at: m.reply_handled_at,
      })),
      ...(rnRes.results ?? []).map((n) => ({
        id: `relay-${n.id}`,
        source_table: 'relay_notices' as const,
        channel: 'relay_notice' as OutboundChannel,
        can_reply: false,
        sender_username: '系统（接力通知）',
        recipient_username: n.recipient_username,
        recipient_avatar: n.recipient_avatar,
        content: `[${n.product_name || n.product_key}] ${RELAY_KIND_LABEL[n.kind] ?? n.kind}（${(n.amount_cents / 100).toFixed(2)} LDC）`,
        created_at: n.created_at,
        read_at: n.read_at,
        reply_content: null,
        replied_at: null,
        reply_handled_at: null,
      })),
    ].sort((a, b) => b.created_at - a.created_at)

    const totalAll = allItems.length
    const readAll = allItems.filter((x) => x.read_at !== null).length
    const unreadAll = totalAll - readAll
    const repliedAll = allItems.filter((x) => Boolean(x.reply_content)).length
    const pendingReplies = allItems.filter((x) => Boolean(x.reply_content) && !x.reply_handled_at).length

    const filtered = allItems.filter((item) => {
      if (readStatus === 'unread' && item.read_at !== null) return false
      if (readStatus === 'read' && item.read_at === null) return false
      if (readStatus === 'replied' && !item.reply_content) return false
      if (channelFilter !== 'all' && item.channel !== channelFilter) return false
      if (q) {
        const hay = `${item.recipient_username} ${item.sender_username} ${item.content} ${item.reply_content ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const page = filtered.slice(offset, offset + limit)
    return c.json({
      summary: {
        total: totalAll,
        read: readAll,
        unread: unreadAll,
        read_rate: totalAll > 0 ? Math.round((readAll / totalAll) * 1000) / 10 : 0,
        replied: repliedAll,
        pending_replies: pendingReplies,
      },
      total_filtered: filtered.length,
      has_more: offset + limit < filtered.length,
      messages: page,
    })
  })

  // 3. 管理员 LDC 流水明细（供问题看板核对押金、奖励、打赏、没收与直购收支）
  admin.get('/ldc/ledger', async (c) => {
    const u = c.get('user')!
    const scope = (c.req.query('scope') ?? 'merchant').trim() // merchant | mine
    const category = (c.req.query('category') ?? 'all').trim()
    const q = (c.req.query('q') ?? '').trim().toLowerCase()
    const limit = Math.min(200, Math.max(10, Number(c.req.query('limit') ?? 60) || 60))

    const [payoutRes, relayRes, stakeRes, tipRes, paidRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT p.id, p.kind, p.amount_cents, p.status, p.trade_no, COALESCE(p.sent_at, p.updated_at, p.created_at) AS ts,
                p.sharer_id AS uid, u.username, pr.name AS product_name
         FROM payouts p
         JOIN users u ON u.id = p.sharer_id
         LEFT JOIN products pr ON pr.key = p.product_key
         ORDER BY ts DESC LIMIT 150`,
      )
        .all<{ id: string; kind: string; amount_cents: number; status: string; trade_no: string | null; ts: number; uid: number; username: string; product_name: string | null }>()
        .catch(() => ({ results: [] })),
      c.env.DB.prepare(
        `SELECT d.id, d.amount_cents, d.status, d.trade_no, COALESCE(d.refunded_at, d.paid_at, d.updated_at, d.created_at) AS ts,
                d.user_id AS uid, u.username, pr.name AS product_name
         FROM relay_deposits d
         JOIN users u ON u.id = d.user_id
         LEFT JOIN products pr ON pr.key = d.product_key
         WHERE d.status <> 'pending'
         ORDER BY ts DESC LIMIT 150`,
      )
        .all<{ id: string; amount_cents: number; status: string; trade_no: string | null; ts: number; uid: number; username: string; product_name: string | null }>()
        .catch(() => ({ results: [] })),
      c.env.DB.prepare(
        `SELECT s.id, s.amount_cents, s.status, s.trade_no, COALESCE(s.refunded_at, s.paid_at, s.updated_at, s.created_at) AS ts,
                s.user_id AS uid, u.username
         FROM trust_stakes s
         JOIN users u ON u.id = s.user_id
         WHERE s.status <> 'pending'
         ORDER BY ts DESC LIMIT 150`,
      )
        .all<{ id: string; amount_cents: number; status: string; trade_no: string | null; ts: number; uid: number; username: string }>()
        .catch(() => ({ results: [] })),
      c.env.DB.prepare(
        `SELECT t.id, t.target, t.amount_cents, t.status, COALESCE(t.forward_trade_no, t.trade_no) AS trade_no,
                COALESCE(t.forwarded_at, t.paid_at, t.updated_at, t.created_at) AS ts,
                t.from_user_id AS uid, t.to_user_id, fu.username AS from_username, tu.username AS to_username, pr.name AS product_name
         FROM tips t
         JOIN users fu ON fu.id = t.from_user_id
         LEFT JOIN users tu ON tu.id = t.to_user_id
         LEFT JOIN products pr ON pr.key = t.product_key
         WHERE t.status <> 'pending'
         ORDER BY ts DESC LIMIT 100`,
      )
        .all<{ id: string; target: string; amount_cents: number; status: string; trade_no: string | null; ts: number; uid: number; to_user_id: number | null; from_username: string; to_username: string | null; product_name: string | null }>()
        .catch(() => ({ results: [] })),
      c.env.DB.prepare(
        `SELECT o.id, o.price_cents AS amount_cents, o.status, COALESCE(o.completed_at, o.paid_at, o.updated_at, o.created_at) AS ts,
                o.buyer_id AS uid, o.sharer_id, bu.username AS buyer_username, su.username AS sharer_username, pr.name AS product_name
         FROM paid_orders o
         JOIN users bu ON bu.id = o.buyer_id
         JOIN users su ON su.id = o.sharer_id
         LEFT JOIN products pr ON pr.key = o.product_key
         WHERE o.status IN ('buyer_paid', 'completed', 'disputed')
         ORDER BY ts DESC LIMIT 100`,
      )
        .all<{ id: string; amount_cents: number; status: string; ts: number; uid: number; sharer_id: number; buyer_username: string; sharer_username: string; product_name: string | null }>()
        .catch(() => ({ results: [] })),
    ])

    type RawEntry = {
      id: string
      time: number
      category: 'payout' | 'relay_deposit' | 'trust_stake' | 'tip' | 'paid_order'
      direction: 'in' | 'out' | 'forfeit' | 'pending'
      amount_cents: number
      status: string
      username: string
      product_name: string | null
      trade_no: string | null
      note: string
      involvesMine: boolean
    }

    const entries: RawEntry[] = [
      ...(payoutRes.results ?? []).map((p) => ({
        id: `payout-${p.id}`,
        time: p.ts,
        category: 'payout' as const,
        direction: p.status === 'sent' ? ('out' as const) : ('pending' as const),
        amount_cents: p.amount_cents,
        status: p.status,
        username: p.username,
        product_name: p.product_name,
        trade_no: p.trade_no,
        note: p.kind === 'share' ? '分享激励发放' : '领取激励发放',
        involvesMine: p.uid === u.id,
      })),
      ...(relayRes.results ?? []).map((d) => ({
        id: `relay-${d.id}`,
        time: d.ts,
        category: 'relay_deposit' as const,
        direction:
          d.status === 'forfeited'
            ? ('forfeit' as const)
            : d.status === 'refunded'
              ? ('out' as const)
              : d.status === 'paid' || d.status === 'used'
                ? ('in' as const)
                : ('pending' as const),
        amount_cents: d.amount_cents,
        status: d.status,
        username: d.username,
        product_name: d.product_name,
        trade_no: d.trade_no,
        note: d.status === 'forfeited' ? '接力押金已没收' : d.status === 'refunded' ? '接力押金已退回' : '接力押金入账/托管',
        involvesMine: d.uid === u.id,
      })),
      ...(stakeRes.results ?? []).map((s) => ({
        id: `stake-${s.id}`,
        time: s.ts,
        category: 'trust_stake' as const,
        direction:
          s.status === 'forfeited'
            ? ('forfeit' as const)
            : s.status === 'refunded'
              ? ('out' as const)
              : s.status === 'paid'
                ? ('in' as const)
                : ('pending' as const),
        amount_cents: s.amount_cents,
        status: s.status,
        username: s.username,
        product_name: null,
        trade_no: s.trade_no,
        note: s.status === 'forfeited' ? '信用押金已没收' : s.status === 'refunded' ? '信用押金已退回' : '信用押金质押生效',
        involvesMine: s.uid === u.id,
      })),
      ...(tipRes.results ?? []).map((t) => ({
        id: `tip-${t.id}`,
        time: t.ts,
        category: 'tip' as const,
        direction: t.status === 'forwarded' ? ('out' as const) : ('in' as const),
        amount_cents: t.amount_cents,
        status: t.status,
        username: t.from_username,
        product_name: t.product_name,
        trade_no: t.trade_no,
        note: t.target === 'platform' ? '感谢打赏服务商' : `打赏分享者 ${t.to_username ?? ''}`.trim(),
        involvesMine: t.uid === u.id || t.to_user_id === u.id,
      })),
      ...(paidRes.results ?? []).map((o) => ({
        id: `paid-${o.id}`,
        time: o.ts,
        category: 'paid_order' as const,
        direction: o.status === 'completed' ? ('in' as const) : ('pending' as const),
        amount_cents: o.amount_cents,
        status: o.status,
        username: o.buyer_username,
        product_name: o.product_name,
        trade_no: o.id,
        note: `付费直购（分享者：${o.sharer_username}）`,
        involvesMine: o.uid === u.id || o.sharer_id === u.id,
      })),
    ].sort((a, b) => b.time - a.time)

    const scoped = scope === 'mine' ? entries.filter((e) => e.involvesMine) : entries
    const summary = {
      in_cents: scoped.filter((e) => e.direction === 'in').reduce((s, e) => s + e.amount_cents, 0),
      out_cents: scoped.filter((e) => e.direction === 'out').reduce((s, e) => s + e.amount_cents, 0),
      forfeited_cents: scoped.filter((e) => e.direction === 'forfeit').reduce((s, e) => s + e.amount_cents, 0),
      pending_cents: scoped.filter((e) => e.direction === 'pending').reduce((s, e) => s + e.amount_cents, 0),
      total_count: scoped.length,
    }

    const filtered = scoped.filter((e) => {
      if (category !== 'all' && e.category !== category) return false
      if (q) {
        const hay = `${e.username} ${e.product_name ?? ''} ${e.trade_no ?? ''} ${e.note} ${e.status}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    return c.json({
      summary,
      entries: filtered.slice(0, limit).map(({ involvesMine: _, ...rest }) => rest),
    })
  })
}
