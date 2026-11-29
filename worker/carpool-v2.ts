// DO Exchange 拼车机制 v2：协议重签锁、退车双重违约金、踢占坑、取消车次、交付验收、周期完结续车、双向评价、LDC 实收订单与站内私信/到期提醒
import { createHash } from 'node:crypto'
import type { Context, Hono } from 'hono'
import type { AppEnv, Env } from './index'
import { dispatchUserNotify } from './extras'
import { appendAgreementBlock, encryptSensitiveText, GENESIS_PREV_HASH, sha256Hex, verifyAgreementChain, type ChainBlockRow } from './agreement-chain'
import { ldcOrderPaid } from './ldc'

function hmacSecretOf(env: Env): string {
  return env.LINUXDO_CLIENT_SECRET || env.LDC_CLIENT_SECRET || ''
}

function ldcConfigured(env: Env) {
  return Boolean(env.LDC_CLIENT_ID && env.LDC_CLIENT_SECRET)
}

function epayBase(env: Env) {
  return `${(env.LDC_BASE || 'https://credit.linux.do').replace(/\/+$/, '')}/epay`
}

function epaySign(params: Record<string, string>, secret: string) {
  const qs = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return createHash('md5').update(`${qs}${secret}`).digest('hex')
}

async function sendSiteNotice(
  db: D1Database,
  senderId: number,
  recipientId: number,
  title: string,
  content: string,
  msgType: 'system_notice' | 'admin_dm' | 'order_event' = 'system_notice',
) {
  if (senderId === recipientId) return
  const ts = Date.now()
  await db
    .prepare(
      `INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), senderId, recipientId, content, ts, msgType)
    .run()
    .catch(() => {})
  dispatchUserNotify(db, recipientId, title, content)
}

export async function getUserCarpoolReviewSummary(db: D1Database, userId: number) {
  const [agg, recent] = await Promise.all([
    db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          AVG(rating) AS avg_rating,
          SUM(CASE WHEN rating >= 4 THEN 1 ELSE 0 END) AS positive,
          SUM(CASE WHEN role = 'rider_to_driver' THEN 1 ELSE 0 END) AS as_driver_count,
          AVG(CASE WHEN role = 'rider_to_driver' THEN rating END) AS as_driver_avg,
          SUM(CASE WHEN role = 'driver_to_rider' THEN 1 ELSE 0 END) AS as_rider_count,
          AVG(CASE WHEN role = 'driver_to_rider' THEN rating END) AS as_rider_avg
         FROM carpool_reviews WHERE target_user_id = ?`,
      )
      .bind(userId)
      .first<{
        total: number | null
        avg_rating: number | null
        positive: number | null
        as_driver_count: number | null
        as_driver_avg: number | null
        as_rider_count: number | null
        as_rider_avg: number | null
      }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT r.id, r.ride_id, r.role, r.rating, r.tags, r.comment, r.created_at,
                u.username AS reviewer_username, u.avatar_url AS reviewer_avatar,
                rd.title AS ride_title
         FROM carpool_reviews r
         JOIN users u ON u.id = r.reviewer_id
         LEFT JOIN carpool_rides rd ON rd.id = r.ride_id
         WHERE r.target_user_id = ?
         ORDER BY r.created_at DESC
         LIMIT 15`,
      )
      .bind(userId)
      .all<{
        id: string
        ride_id: string
        role: 'rider_to_driver' | 'driver_to_rider'
        rating: number
        tags: string
        comment: string
        created_at: number
        reviewer_username: string
        reviewer_avatar: string | null
        ride_title: string | null
      }>()
      .catch(() => ({ results: [] })),
  ])

  const total = Number(agg?.total ?? 0)
  const positive = Number(agg?.positive ?? 0)
  return {
    total,
    avg_rating: total > 0 && agg?.avg_rating ? Math.round(Number(agg.avg_rating) * 10) / 10 : null,
    positive_rate: total > 0 ? Math.round((positive / total) * 100) : null,
    as_driver_count: Number(agg?.as_driver_count ?? 0),
    as_driver_avg: agg?.as_driver_avg ? Math.round(Number(agg.as_driver_avg) * 10) / 10 : null,
    as_rider_count: Number(agg?.as_rider_count ?? 0),
    as_rider_avg: agg?.as_rider_avg ? Math.round(Number(agg.as_rider_avg) * 10) / 10 : null,
    reviews: (recent.results ?? []).map((x) => {
      let tags: string[] = []
      try {
        tags = JSON.parse(x.tags || '[]') as string[]
      } catch {
        tags = []
      }
      return { ...x, tags }
    }),
  }
}

/** 处理 /api/ldc/notify 传来的 cp- 前缀拼车 LDC 订单回调（手续费 / 保证金 / 平台退车违约金） */
export async function handleCarpoolLdcNotify(c: Context<AppEnv>, q: Record<string, string>) {
  const orderId = q.out_trade_no ?? ''
  const order = await c.env.DB.prepare('SELECT * FROM carpool_ldc_orders WHERE id = ?')
    .bind(orderId)
    .first<{
      id: string
      kind: 'driver_fee' | 'rider_fee' | 'driver_bond' | 'platform_penalty'
      user_id: number
      ride_id: string
      product_id: string
      amount_cents: number
      status: string
      meta_json: string
    }>()
  if (!order) return c.text('fail', 404)
  const paidCents = Math.round(Number(q.money ?? '0') * 100)
  if (paidCents !== order.amount_cents) return c.text('fail', 400)

  const ts = Date.now()
  if (order.status === 'pending') {
    await c.env.DB.prepare(
      `UPDATE carpool_ldc_orders SET status = 'paid', trade_no = ?, paid_at = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(q.trade_no ?? null, ts, ts, orderId)
      .run()

    if (order.kind === 'driver_bond') {
      await c.env.DB.prepare(
        `UPDATE carpool_rides SET driver_bond_status = 'paid', updated_at = ? WHERE id = ?`,
      )
        .bind(ts, order.ride_id)
        .run()
    }
  }
  return c.text('success')
}

/** 每日定时任务：扫描距离订阅结束周期（period_end）≤ 3 天的已发车拼车，向车主和成员发送站内到期提醒 */
export async function runCarpoolExpiryReminders(env: Env, nowMs = Date.now()): Promise<number> {
  const rides = (
    await env.DB.prepare(
      `SELECT r.id, r.title, r.driver_id, r.period_end, p.name AS product_name
       FROM carpool_rides r
       JOIN carpool_products p ON p.id = r.product_id
       WHERE r.status = 'departed' AND r.period_end <> '' AND r.expiry_reminded_at IS NULL
       LIMIT 100`,
    )
      .all<{ id: string; title: string; driver_id: number; period_end: string; product_name: string }>()
      .catch(() => ({ results: [] }))
  ).results ?? []

  let sent = 0
  const THREE_DAYS = 3 * 24 * 60 * 60 * 1000
  for (const r of rides) {
    const endMs = Date.parse(r.period_end)
    if (!Number.isFinite(endMs)) continue
    if (endMs - nowMs > THREE_DAYS) continue

    const members = (
      await env.DB.prepare(
        `SELECT user_id FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(r.id)
        .all<{ user_id: number }>()
    ).results ?? []

    const text = `[DO Exchange 拼车到期提醒] 您参与的「${r.title}」（${r.product_name}）将于 ${r.period_end} 到期，请提前确认续车或平稳下车，并在周期结束后完成双方互评。`
    await sendSiteNotice(env.DB, r.driver_id, r.driver_id, '拼车周期即将到期', text, 'system_notice')
    // 自己发给自己时 sendSiteNotice 会跳过，单独写入给车主
    await env.DB.prepare(
      `INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type) VALUES (?, ?, ?, ?, ?, 'system_notice')`,
    )
      .bind(crypto.randomUUID(), r.driver_id, r.driver_id, text, nowMs)
      .run()
      .catch(() => {})
    dispatchUserNotify(env.DB, r.driver_id, '拼车周期即将到期', text)

    for (const m of members) {
      await sendSiteNotice(env.DB, r.driver_id, m.user_id, '拼车周期即将到期', text, 'system_notice')
    }

    await env.DB.prepare('UPDATE carpool_rides SET expiry_reminded_at = ?, updated_at = ? WHERE id = ?')
      .bind(nowMs, nowMs, r.id)
      .run()
    sent++
  }
  return sent
}

export function mountCarpoolV2(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // ---------- 1. 成员重新同意修订后的协议 Diff（协议防偷梁换柱锁） ----------
  app.post('/carpool/rides/:id/reconsent', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')

    const [ride, member] = await Promise.all([
      c.env.DB.prepare('SELECT id, product_id, agreement_text, agreement_version FROM carpool_rides WHERE id = ?')
        .bind(id)
        .first<{ id: string; product_id: string; agreement_text: string; agreement_version: number }>(),
      c.env.DB.prepare(
        `SELECT id, needs_reconsent FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(id, u.id)
        .first<{ id: string; needs_reconsent: number }>(),
    ])
    if (!ride || !member) return c.json({ error: 'not_found', message: '未找到你的上车记录' }, 404)

    const ts = Date.now()
    const newHash = await sha256Hex(ride.agreement_text)
    await c.env.DB.prepare(
      `UPDATE carpool_members SET needs_reconsent = 0, agreed_at = ?, agreed_agreement_hash = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(ts, newHash, ts, member.id)
      .run()

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'member_reconsented',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          user_id: u.id,
          username: u.username,
          agreement_version: ride.agreement_version,
          agreed_agreement_hash: newHash,
        },
      },
      hmacSecretOf(c.env),
    )

    return c.json({ ok: true, chain_block: block })
  })

  // ---------- 2. 成员退车（需支付平台违约金 + 与车主协商违约金） ----------
  app.post('/carpool/rides/:id/leave', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req
      .json<{ driver_penalty_cents?: number; penalty_note?: string; platform_order_id?: string; agreed_penalty?: boolean }>()
      .catch(() => null)

    if (!body?.agreed_penalty) {
      return c.json({ error: 'penalty_confirm_required', message: '退车前请确认已知悉并同意承担平台违约金与车主协商违约金' }, 400)
    }

    const [ride, member] = await Promise.all([
      c.env.DB.prepare(
        `SELECT r.id, r.product_id, r.driver_id, r.title, r.status, p.platform_penalty_cents
         FROM carpool_rides r JOIN carpool_products p ON p.id = r.product_id WHERE r.id = ?`,
      )
        .bind(id)
        .first<{ id: string; product_id: string; driver_id: number; title: string; status: string; platform_penalty_cents: number }>(),
      c.env.DB.prepare(
        `SELECT id, seat_no, status FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(id, u.id)
        .first<{ id: string; seat_no: number; status: string }>(),
    ])
    if (!ride || !member) return c.json({ error: 'not_found', message: '未找到你的上车记录' }, 404)
    if (ride.status !== 'open') {
      return c.json({ error: 'already_departed', message: '本车已发车封链，无法直接退车，请联系车主协商或发起反馈' }, 409)
    }

    const platformPenaltyCents = Math.max(0, Number(ride.platform_penalty_cents ?? 500))
    const driverPenaltyCents = Math.max(0, Math.round(Number(body.driver_penalty_cents ?? 0)))
    const penaltyNote = (body.penalty_note ?? '').trim().slice(0, 200)
    const ts = Date.now()

    // 若平台违约金 > 0 且站点接入了 LDC，先校验是否已付清平台违约金
    if (platformPenaltyCents > 0) {
      const paidOrder = await c.env.DB.prepare(
        `SELECT id FROM carpool_ldc_orders
         WHERE ride_id = ? AND user_id = ? AND kind = 'platform_penalty' AND status = 'paid'
         LIMIT 1`,
      )
        .bind(id, u.id)
        .first<{ id: string }>()

      if (!paidOrder) {
        const orderId = `cp-${crypto.randomUUID()}`
        if (ldcConfigured(c.env)) {
          await c.env.DB.prepare(
            `INSERT INTO carpool_ldc_orders (id, kind, user_id, ride_id, product_id, amount_cents, status, meta_json, created_at, updated_at)
             VALUES (?, 'platform_penalty', ?, ?, ?, ?, 'pending', ?, ?, ?)`,
          )
            .bind(
              orderId,
              u.id,
              id,
              ride.product_id,
              platformPenaltyCents,
              JSON.stringify({ driver_penalty_cents: driverPenaltyCents, penalty_note: penaltyNote }),
              ts,
              ts,
            )
            .run()

          const origin = new URL(c.req.url).origin
          const params: Record<string, string> = {
            pid: c.env.LDC_CLIENT_ID!,
            type: 'epay',
            out_trade_no: orderId,
            notify_url: `${origin}/api/ldc/notify`,
            return_url: `${origin}/#carpool`,
            name: `DO Exchange 拼车退车平台违约金：${ride.title}`,
            money: (platformPenaltyCents / 100).toFixed(2),
          }
          params.sign = epaySign(params, c.env.LDC_CLIENT_SECRET!)
          return c.json({
            payment_required: true,
            order_id: orderId,
            platform_penalty_cents: platformPenaltyCents,
            pay_url: `${epayBase(c.env)}/pay/submit.php?${new URLSearchParams(params)}`,
            message: `请先向平台支付 ${(platformPenaltyCents / 100).toFixed(2)} LDC 违约金，付完后即可完成退车`,
          })
        } else {
          // 本地/未配置 LDC 商户时直接记账为已缴违约金，确保流程可完整运转
          await c.env.DB.prepare(
            `INSERT INTO carpool_ldc_orders (id, kind, user_id, ride_id, product_id, amount_cents, status, meta_json, created_at, paid_at, updated_at)
             VALUES (?, 'platform_penalty', ?, ?, ?, ?, 'paid', ?, ?, ?, ?)`,
          )
            .bind(
              orderId,
              u.id,
              id,
              ride.product_id,
              platformPenaltyCents,
              JSON.stringify({ driver_penalty_cents: driverPenaltyCents, penalty_note: penaltyNote }),
              ts,
              ts,
              ts,
            )
            .run()
        }
      }
    }

    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE carpool_members
         SET status = 'left', driver_penalty_cents = ?, platform_penalty_cents = ?, penalty_note = ?, left_at = ?, updated_at = ?
         WHERE id = ?`,
      ).bind(driverPenaltyCents, platformPenaltyCents, penaltyNote, ts, ts, member.id),
      c.env.DB.prepare(
        `UPDATE carpool_rides SET occupied_seats = MAX(0, occupied_seats - 1), updated_at = ? WHERE id = ?`,
      ).bind(ts, id),
    ])

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'member_left',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          user_id: u.id,
          username: u.username,
          seat_no: member.seat_no,
          platform_penalty_cents: platformPenaltyCents,
          driver_penalty_cents: driverPenaltyCents,
          penalty_note: penaltyNote,
        },
      },
      hmacSecretOf(c.env),
    )

    await sendSiteNotice(
      c.env.DB,
      u.id,
      ride.driver_id,
      '拼车成员退车通知',
      `[拼车 · ${ride.title}] 成员 ${u.username} 已退车并释放座位 #${member.seat_no}。平台违约金：${(platformPenaltyCents / 100).toFixed(2)} LDC；与车主协商违约金：${(driverPenaltyCents / 100).toFixed(2)} LDC${penaltyNote ? `（说明：${penaltyNote}）` : ''}。`,
    )

    return c.json({ ok: true, chain_block: block })
  })

  // ---------- 3. 车主移出未付款占坑成员 ----------
  app.post('/carpool/rides/:id/kick', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ member_id?: string; reason?: string }>().catch(() => null)
    if (!body?.member_id) return c.json({ error: 'invalid_member', message: '缺少成员 ID' }, 400)

    const [ride, member] = await Promise.all([
      c.env.DB.prepare('SELECT id, product_id, driver_id, title, status FROM carpool_rides WHERE id = ?')
        .bind(id)
        .first<{ id: string; product_id: string; driver_id: number; title: string; status: string }>(),
      c.env.DB.prepare(
        `SELECT m.id, m.user_id, m.seat_no, m.payment_status, u.username
         FROM carpool_members m JOIN users u ON u.id = m.user_id
         WHERE m.id = ? AND m.ride_id = ? AND m.status NOT IN ('left', 'kicked')`,
      )
        .bind(body.member_id, id)
        .first<{ id: string; user_id: number; seat_no: number; payment_status: string; username: string }>(),
    ])
    if (!ride || !member) return c.json({ error: 'not_found', message: '车次或成员不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以移出占坑成员' }, 403)
    if (ride.status !== 'open') return c.json({ error: 'locked', message: '发车后无法移出成员' }, 409)
    if (member.payment_status === 'confirmed') {
      return c.json({ error: 'already_paid', message: '该成员已确认收款，不能直接移出' }, 409)
    }

    const ts = Date.now()
    const reason = (body.reason ?? '超时未付款占位').trim().slice(0, 150)
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE carpool_members SET status = 'kicked', left_at = ?, updated_at = ? WHERE id = ?`).bind(
        ts,
        ts,
        member.id,
      ),
      c.env.DB.prepare(`UPDATE carpool_rides SET occupied_seats = MAX(0, occupied_seats - 1), updated_at = ? WHERE id = ?`).bind(
        ts,
        id,
      ),
    ])

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'member_kicked',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: { kicked_user_id: member.user_id, kicked_username: member.username, seat_no: member.seat_no, reason },
      },
      hmacSecretOf(c.env),
    )

    await sendSiteNotice(
      c.env.DB,
      u.id,
      member.user_id,
      '您已被移出拼车车次',
      `[拼车 · ${ride.title}] 车主 ${u.username} 已将您移出该车次（原因：${reason}），车位已释放。`,
    )

    return c.json({ ok: true, chain_block: block })
  })

  // ---------- 4. 车主取消未发车车次（仅限无人确认付款时） ----------
  app.post('/carpool/rides/:id/cancel', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ reason?: string }>().catch(() => null)
    const ride = await c.env.DB.prepare('SELECT id, product_id, driver_id, title, status FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ id: string; product_id: string; driver_id: number; title: string; status: string }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以取消车次' }, 403)
    if (ride.status !== 'open') return c.json({ error: 'invalid_state', message: '仅招募中的车次可以取消' }, 409)

    const paidCnt = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked') AND payment_status = 'confirmed'`,
    )
      .bind(id)
      .first<{ cnt: number }>()
    if ((paidCnt?.cnt ?? 0) > 0) {
      return c.json({ error: 'has_paid_members', message: '已有成员确认付款，禁止单方面取消车次，请联系成员协商退款' }, 409)
    }

    const ts = Date.now()
    const reason = (body?.reason ?? '车主主动取消车次').trim().slice(0, 150)
    await c.env.DB.prepare(`UPDATE carpool_rides SET status = 'cancelled', updated_at = ? WHERE id = ?`).bind(ts, id).run()

    const members = (
      await c.env.DB.prepare(`SELECT user_id FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked')`)
        .bind(id)
        .all<{ user_id: number }>()
    ).results ?? []
    for (const m of members) {
      await sendSiteNotice(
        c.env.DB,
        u.id,
        m.user_id,
        '拼车车次已取消',
        `[拼车 · ${ride.title}] 车主 ${u.username} 已取消本次拼车（原因：${reason}），该取消记录已计入车主信用评估。`,
      )
    }

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'ride_cancelled',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: { driver_id: ride.driver_id, reason, affected_members: members.length },
      },
      hmacSecretOf(c.env),
    )

    return c.json({ ok: true, chain_block: block })
  })

  // ---------- 5. 交付权益、成员验收、周期完结与一键续开下一期 ----------
  app.post('/carpool/rides/:id/deliver', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ delivery_note?: string }>().catch(() => null)
    const note = (body?.delivery_note ?? '').trim().slice(0, 300)
    if (!note) return c.json({ error: 'note_required', message: '请填写权益发放说明（例如已发送家庭组邀请）' }, 400)

    const ride = await c.env.DB.prepare('SELECT id, product_id, driver_id, title, status FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ id: string; product_id: string; driver_id: number; title: string; status: string }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以标记发放' }, 403)
    if (ride.status !== 'departed') return c.json({ error: 'invalid_state', message: '请先发车后再标记权益发放' }, 409)

    const ts = Date.now()
    await c.env.DB.prepare('UPDATE carpool_rides SET delivery_note = ?, delivered_at = ?, updated_at = ? WHERE id = ?')
      .bind(note, ts, ts, id)
      .run()

    const members = (
      await c.env.DB.prepare(`SELECT user_id FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked')`)
        .bind(id)
        .all<{ user_id: number }>()
    ).results ?? []
    for (const m of members) {
      await sendSiteNotice(
        c.env.DB,
        u.id,
        m.user_id,
        '车主已发放拼车权益',
        `[拼车 · ${ride.title}] 车主已标记发放权益：${note}。请在确认可用后前往拼车详情点击「确认已上车可用」并评价。`,
      )
    }

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'ride_delivered',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: { delivery_note: note },
      },
      hmacSecretOf(c.env),
    )

    return c.json({ ok: true, chain_block: block })
  })

  app.post('/carpool/rides/:id/confirm-delivery', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const member = await c.env.DB.prepare(
      `SELECT id FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked')`,
    )
      .bind(id, u.id)
      .first<{ id: string }>()
    if (!member) return c.json({ error: 'not_found', message: '你不是本车成员' }, 403)

    const ts = Date.now()
    await c.env.DB.prepare('UPDATE carpool_members SET delivery_confirmed_at = ?, updated_at = ? WHERE id = ?')
      .bind(ts, ts, member.id)
      .run()
    return c.json({ ok: true })
  })

  app.post('/carpool/rides/:id/complete', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const ride = await c.env.DB.prepare(
      'SELECT id, product_id, driver_id, title, status, driver_bond_status FROM carpool_rides WHERE id = ?',
    )
      .bind(id)
      .first<{ id: string; product_id: string; driver_id: number; title: string; status: string; driver_bond_status: string }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主或管理员可以完结周期' }, 403)
    if (ride.status !== 'departed') return c.json({ error: 'invalid_state', message: '当前状态无法完结' }, 409)

    const ts = Date.now()
    const nextBondStatus = ride.driver_bond_status === 'paid' ? 'refunded' : ride.driver_bond_status
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE carpool_rides SET status = 'completed', completed_at = ?, driver_bond_status = ?, updated_at = ? WHERE id = ?`,
      ).bind(ts, nextBondStatus, ts, id),
      ...(ride.driver_bond_status === 'paid'
        ? [
            c.env.DB.prepare(
              `UPDATE carpool_ldc_orders SET status = 'refunded', updated_at = ? WHERE ride_id = ? AND kind = 'driver_bond' AND status = 'paid'`,
            ).bind(ts, id),
          ]
        : []),
    ])

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'ride_completed',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: { completed_at: ts, bond_refunded: ride.driver_bond_status === 'paid' },
      },
      hmacSecretOf(c.env),
    )

    return c.json({ ok: true, chain_block: block })
  })

  // ---------- 6. 双向评价系统（成员评车主 + 车主评成员） ----------
  app.post('/carpool/rides/:id/review', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req
      .json<{ target_user_id?: number; rating?: number; tags?: string[]; comment?: string }>()
      .catch(() => null)

    const rating = Math.round(Number(body?.rating ?? 0))
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      return c.json({ error: 'invalid_rating', message: '评分需在 1 到 5 星之间' }, 400)
    }

    const ride = await c.env.DB.prepare('SELECT id, driver_id, status FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ id: string; driver_id: number; status: string }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (!['departed', 'completed'].includes(ride.status)) {
      return c.json({ error: 'not_departed', message: '发车后才可以进行双向评价' }, 409)
    }

    const isDriver = ride.driver_id === u.id
    let targetUserId = Number(body?.target_user_id ?? 0)
    let role: 'rider_to_driver' | 'driver_to_rider' = 'rider_to_driver'

    if (isDriver) {
      role = 'driver_to_rider'
      const m = await c.env.DB.prepare(
        `SELECT user_id FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(id, targetUserId)
        .first<{ user_id: number }>()
      if (!m) return c.json({ error: 'invalid_target', message: '请选择本车成员进行评价' }, 400)
    } else {
      role = 'rider_to_driver'
      targetUserId = ride.driver_id
      const m = await c.env.DB.prepare(
        `SELECT id FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(id, u.id)
        .first<{ id: string }>()
      if (!m) return c.json({ error: 'forbidden', message: '只有本车成员可以评价车主' }, 403)
    }

    const tags = Array.isArray(body?.tags)
      ? body.tags.map((x) => String(x).trim().slice(0, 20)).filter(Boolean).slice(0, 5)
      : []
    const comment = (body?.comment ?? '').trim().slice(0, 300)
    const ts = Date.now()

    await c.env.DB.prepare(
      `INSERT INTO carpool_reviews (id, ride_id, reviewer_id, target_user_id, role, rating, tags, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ride_id, reviewer_id, target_user_id) DO UPDATE SET
         rating = excluded.rating, tags = excluded.tags, comment = excluded.comment, created_at = excluded.created_at`,
    )
      .bind(crypto.randomUUID(), id, u.id, targetUserId, role, rating, JSON.stringify(tags), comment, ts)
      .run()

    return c.json({ ok: true })
  })

  // 公开读取某用户的拼车双向评价汇总（供个人公开主页与新用户登记页展示）
  app.get('/carpool/reviews/:username', async (c) => {
    const username = c.req.param('username')
    const userRow = await c.env.DB.prepare('SELECT id, username FROM users WHERE LOWER(username) = LOWER(?)')
      .bind(username)
      .first<{ id: number; username: string }>()
    if (!userRow) return c.json({ error: 'not_found', message: '用户不存在' }, 404)
    const summary = await getUserCarpoolReviewSummary(c.env.DB, userRow.id)
    return c.json({ username: userRow.username, ...summary })
  })

  // ---------- 7. 站内私信直连（车内成员 ↔ 车主安全沟通留痕） ----------
  app.post('/carpool/rides/:id/message', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ recipient_id?: number; content?: string }>().catch(() => null)
    const content = (body?.content ?? '').trim().slice(0, 500)
    if (!content) return c.json({ error: 'empty_content', message: '消息内容不能为空' }, 400)

    const ride = await c.env.DB.prepare('SELECT id, driver_id, title FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ id: string; driver_id: number; title: string }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)

    const isDriver = ride.driver_id === u.id
    let recipientId = Number(body?.recipient_id ?? 0)
    if (!isDriver) {
      const m = await c.env.DB.prepare(
        `SELECT id FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(id, u.id)
        .first()
      if (!m) return c.json({ error: 'forbidden', message: '只有车内成员才能发起站内私信' }, 403)
      recipientId = ride.driver_id
    } else if (!recipientId || recipientId === u.id) {
      return c.json({ error: 'invalid_recipient', message: '请选择要联系的车内成员' }, 400)
    }

    const formatted = `[拼车站内私信 · ${ride.title}] ${content}`
    await sendSiteNotice(c.env.DB, u.id, recipientId, `拼车消息：${ride.title}`, formatted, 'admin_dm')
    return c.json({ ok: true })
  })

  // ---------- 8. LDC 实收支付单（车主发车费 / 成员上车费 / C/D 级保证金） ----------
  app.post('/carpool/ldc-orders', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const body = await c.req
      .json<{ ride_id?: string; kind?: 'driver_fee' | 'rider_fee' | 'driver_bond' }>()
      .catch(() => null)
    if (!body?.ride_id || !body?.kind) return c.json({ error: 'invalid_request', message: '缺少订单参数' }, 400)

    const ride = await c.env.DB.prepare(
      'SELECT id, product_id, title, driver_fee_cents, rider_fee_cents, driver_bond_cents FROM carpool_rides WHERE id = ?',
    )
      .bind(body.ride_id)
      .first<{
        id: string
        product_id: string
        title: string
        driver_fee_cents: number
        rider_fee_cents: number
        driver_bond_cents: number
      }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)

    const amountCents =
      body.kind === 'driver_bond'
        ? ride.driver_bond_cents
        : body.kind === 'driver_fee'
          ? ride.driver_fee_cents
          : ride.rider_fee_cents
    if (amountCents <= 0) return c.json({ ok: true, already_free: true })

    const ts = Date.now()
    const orderId = `cp-${crypto.randomUUID()}`
    if (!ldcConfigured(c.env)) {
      await c.env.DB.prepare(
        `INSERT INTO carpool_ldc_orders (id, kind, user_id, ride_id, product_id, amount_cents, status, created_at, paid_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?)`,
      )
        .bind(orderId, body.kind, u.id, ride.id, ride.product_id, amountCents, ts, ts, ts)
        .run()
      if (body.kind === 'driver_bond') {
        await c.env.DB.prepare(`UPDATE carpool_rides SET driver_bond_status = 'paid', updated_at = ? WHERE id = ?`)
          .bind(ts, ride.id)
          .run()
      }
      return c.json({ ok: true, order_id: orderId, paid: true })
    }

    await c.env.DB.prepare(
      `INSERT INTO carpool_ldc_orders (id, kind, user_id, ride_id, product_id, amount_cents, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
      .bind(orderId, body.kind, u.id, ride.id, ride.product_id, amountCents, ts, ts)
      .run()

    const origin = new URL(c.req.url).origin
    const labelMap = { driver_fee: '拼车车主手续费', rider_fee: '拼车成员手续费', driver_bond: '低信用车主履约保证金' }
    const params: Record<string, string> = {
      pid: c.env.LDC_CLIENT_ID!,
      type: 'epay',
      out_trade_no: orderId,
      notify_url: `${origin}/api/ldc/notify`,
      return_url: `${origin}/#carpool`,
      name: `DO Exchange ${labelMap[body.kind]}：${ride.title}`,
      money: (amountCents / 100).toFixed(2),
    }
    params.sign = epaySign(params, c.env.LDC_CLIENT_SECRET!)
    return c.json({
      ok: true,
      order_id: orderId,
      pay_url: `${epayBase(c.env)}/pay/submit.php?${new URLSearchParams(params)}`,
    })
  })

  // 管理员没收违约车主保证金（并计入数据看板累计没收 LDC）
  admin.post('/carpool/rides/:id/forfeit-bond', async (c) => {
    const id = c.req.param('id')
    const ts = Date.now()
    const r = await c.env.DB.prepare(
      `UPDATE carpool_rides SET driver_bond_status = 'forfeited', updated_at = ? WHERE id = ? AND driver_bond_status = 'paid'`,
    )
      .bind(ts, id)
      .run()
    if (!r.meta.changes) return c.json({ error: 'not_forfeitable', message: '该车次没有已缴的车主保证金可没收' }, 409)
    await c.env.DB.prepare(
      `UPDATE carpool_ldc_orders SET status = 'forfeited', updated_at = ? WHERE ride_id = ? AND kind = 'driver_bond' AND status = 'paid'`,
    )
      .bind(ts, id)
      .run()
    return c.json({ ok: true })
  })

  // ---------- 9. 车主审查上车申请（通过后提醒成员支付全款；拒绝则退回押金） ----------
  app.post('/carpool/rides/:id/review-applicant', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ member_id?: string; action?: 'approve' | 'reject'; note?: string }>().catch(() => null)
    if (!body?.member_id || (body.action !== 'approve' && body.action !== 'reject')) {
      return c.json({ error: 'invalid_request', message: '参数无效' }, 400)
    }

    const [ride, applicant] = await Promise.all([
      c.env.DB.prepare(
        `SELECT r.id, r.product_id, r.driver_id, r.title, r.status, r.total_seats, r.occupied_seats,
                r.price_per_seat, r.price_currency, r.payment_link, r.agreement_text, p.name AS product_name
         FROM carpool_rides r JOIN carpool_products p ON p.id = r.product_id WHERE r.id = ?`,
      )
        .bind(id)
        .first<{
          id: string
          product_id: string
          driver_id: number
          title: string
          status: string
          total_seats: number
          occupied_seats: number
          price_per_seat: string
          price_currency: string
          payment_link: string
          agreement_text: string
          product_name: string
        }>(),
      c.env.DB.prepare(
        `SELECT m.id, m.user_id, m.status, u.username
         FROM carpool_members m JOIN users u ON u.id = m.user_id
         WHERE m.id = ? AND m.ride_id = ? AND m.status = 'pending_approval'`,
      )
        .bind(body.member_id, id)
        .first<{ id: string; user_id: number; status: string; username: string }>(),
    ])
    if (!ride || !applicant) return c.json({ error: 'not_found', message: '申请记录不存在或已处理' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以审查申请' }, 403)

    const ts = Date.now()
    if (body.action === 'reject') {
      await c.env.DB.prepare(`UPDATE carpool_members SET status = 'rejected', updated_at = ? WHERE id = ?`)
        .bind(ts, applicant.id)
        .run()
      await sendSiteNotice(
        c.env.DB,
        u.id,
        applicant.user_id,
        '拼车上车申请未通过',
        `[拼车 · ${ride.title}] 车主未通过您的上车审查申请${body.note ? `（说明：${body.note}）` : ''}，审查押金将原路退回。`,
      )
      return c.json({ ok: true, status: 'rejected' })
    }

    // 通过审查：原子占位并通知用户支付全款
    const reserve = await c.env.DB.prepare(
      `UPDATE carpool_rides SET occupied_seats = occupied_seats + 1, updated_at = ?
       WHERE id = ? AND status = 'open' AND occupied_seats < total_seats`,
    )
      .bind(ts, id)
      .run()
    if (!reserve.meta.changes) {
      return c.json({ error: 'ride_full', message: '车位已满，无法继续通过' }, 409)
    }

    const latest = await c.env.DB.prepare('SELECT occupied_seats FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ occupied_seats: number }>()
    const seatNo = latest?.occupied_seats ?? ride.occupied_seats + 1
    const agreedHash = await sha256Hex(ride.agreement_text)

    await c.env.DB.prepare(
      `UPDATE carpool_members SET status = 'joined', seat_no = ?, agreed_agreement_hash = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(seatNo, agreedHash, ts, applicant.id)
      .run()

    await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'member_joined',
        rideId: id,
        productId: ride.product_id,
        actorId: applicant.user_id,
        timestamp: ts,
        payload: {
          member_id: applicant.id,
          user_id: applicant.user_id,
          username: applicant.username,
          seat_no: seatNo,
          approved_by_driver: u.id,
          agreed_agreement_hash: agreedHash,
        },
      },
      hmacSecretOf(c.env),
    )

    await sendSiteNotice(
      c.env.DB,
      u.id,
      applicant.user_id,
      '车主已通过您的拼车审查，请支付全款',
      `[拼车 · ${ride.title}] 车主 ${u.username} 已通过您的上车审查（座位 #${seatNo}）！请前往「我的 → 我的拼车」查看车主 LinuxDO 账号并完成 ${ride.price_per_seat} ${ride.price_currency} 付款。`,
    )

    return c.json({ ok: true, status: 'joined', seat_no: seatNo })
  })

  // ---------- 10. 系统自动校验 LDC 付款状态（无需用户手动提交付款凭证） ----------
  app.post('/carpool/rides/:id/verify-payment', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')

    const member = await c.env.DB.prepare(
      `SELECT id, payment_status FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked', 'rejected')`,
    )
      .bind(id, u.id)
      .first<{ id: string; payment_status: string }>()
    if (!member) return c.json({ error: 'not_member', message: '你不是本车正式成员' }, 403)
    if (member.payment_status === 'confirmed') return c.json({ ok: true, status: 'confirmed', message: '系统已确认您的 LDC 付款' })

    // 查找本人在本车的 LDC 订单并向 LINUX DO Credit 查单核验
    const orders = (
      await c.env.DB.prepare(
        `SELECT id, status, amount_cents FROM carpool_ldc_orders WHERE ride_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 10`,
      )
        .bind(id, u.id)
        .all<{ id: string; status: string; amount_cents: number }>()
        .catch(() => ({ results: [] }))
    ).results ?? []

    const ts = Date.now()
    for (const o of orders) {
      if (o.status === 'paid') {
        await c.env.DB.prepare(
          `UPDATE carpool_members SET payment_status = 'confirmed', status = 'confirmed', updated_at = ? WHERE id = ?`,
        )
          .bind(ts, member.id)
          .run()
        return c.json({ ok: true, status: 'confirmed', message: '系统已自动核验 LDC 到账并确认付款' })
      }
      if (o.status === 'pending' && ldcConfigured(c.env)) {
        const check = await ldcOrderPaid(c.env, o.id).catch(() => null)
        if (check && check !== 'error' && check.cents === o.amount_cents) {
          await c.env.DB.batch([
            c.env.DB.prepare(
              `UPDATE carpool_ldc_orders SET status = 'paid', trade_no = ?, paid_at = ?, updated_at = ? WHERE id = ?`,
            ).bind(check.tradeNo, ts, ts, o.id),
            c.env.DB.prepare(
              `UPDATE carpool_members SET payment_status = 'confirmed', status = 'confirmed', payment_ref = ?, updated_at = ? WHERE id = ?`,
            ).bind(check.tradeNo, ts, member.id),
          ])
          return c.json({ ok: true, status: 'confirmed', message: '系统已向 LINUX DO Credit 核验到账，自动确认收款' })
        }
      }
    }

    return c.json({
      ok: true,
      status: member.payment_status,
      message: '暂未检测到新的 LDC 到账记录，如已完成支付请稍候几秒后再次点击校验',
    })
  })

  // ---------- 11. 发现纠纷：立即上报管理员 + 返回含区块链校验的完整车辆证据包供自动生成 PDF ----------
  async function buildEvidencePackage(db: D1Database, env: Env, rideId: string) {
    const ride = await db
      .prepare(
        `SELECT r.*, u.username AS driver_username, p.name AS product_name
         FROM carpool_rides r
         JOIN users u ON u.id = r.driver_id
         JOIN carpool_products p ON p.id = r.product_id
         WHERE r.id = ?`,
      )
      .bind(rideId)
      .first<Record<string, unknown>>()
    if (!ride) return null

    const [membersRes, blocksRes] = await Promise.all([
      db
        .prepare(
          `SELECT m.seat_no, m.status, m.payment_status, m.joined_at, u.username
           FROM carpool_members m JOIN users u ON u.id = m.user_id
           WHERE m.ride_id = ? ORDER BY m.seat_no ASC, m.joined_at ASC`,
        )
        .bind(rideId)
        .all<{ seat_no: number; status: string; payment_status: string; joined_at: number; username: string }>(),
      db
        .prepare('SELECT * FROM agreement_chain_blocks WHERE ride_id = ? ORDER BY block_index ASC')
        .bind(rideId)
        .all<ChainBlockRow>(),
    ])

    const blocks = blocksRes.results ?? []
    const prevHashByIndex = new Map<number, string>()
    for (const b of blocks) {
      if (b.block_index <= 1) prevHashByIndex.set(b.block_index, GENESIS_PREV_HASH)
      else {
        const prev = await db
          .prepare('SELECT block_hash FROM agreement_chain_blocks WHERE block_index < ? ORDER BY block_index DESC LIMIT 1')
          .bind(b.block_index)
          .first<{ block_hash: string }>()
        prevHashByIndex.set(b.block_index, prev?.block_hash ?? GENESIS_PREV_HASH)
      }
    }
    const chainVerified = await verifyAgreementChain(blocks, {
      checkPrevLink: false,
      prevHashByIndex,
      hmacSecret: hmacSecretOf(env),
    })

    let diff: { type: 'equal' | 'add' | 'remove'; text: string }[] = []
    let customParams: Record<string, string> = {}
    try { diff = JSON.parse(String(ride.agreement_diff || '[]')) } catch {}
    try { customParams = JSON.parse(String(ride.custom_params || '{}')) } catch {}

    return {
      generated_at: Date.now(),
      ride: {
        id: String(ride.id),
        title: String(ride.title),
        product_name: String(ride.product_name),
        status: String(ride.status),
        driver_username: String(ride.driver_username),
        total_seats: Number(ride.total_seats),
        occupied_seats: Number(ride.occupied_seats),
        price_per_seat: String(ride.price_per_seat),
        price_currency: String(ride.price_currency),
        payment_method: String(ride.payment_method),
        payment_plan_type: String(ride.payment_plan_type ?? 'full'),
        period_start: String(ride.period_start ?? ''),
        period_end: String(ride.period_end ?? ''),
        subscription_cycle: String(ride.subscription_cycle ?? ''),
        delivery_method: String(ride.delivery_method ?? ''),
        departed_at: ride.departed_at ? Number(ride.departed_at) : null,
        departure_block_hash: ride.departure_block_hash ? String(ride.departure_block_hash) : null,
        agreement_modified: Boolean(ride.agreement_modified),
        agreement_text: String(ride.agreement_text ?? ''),
        agreement_diff: diff,
        custom_params: customParams,
      },
      driver_credit: {
        score: Number(ride.credit_score_snapshot ?? 0),
        grade: String(ride.credit_grade_snapshot ?? 'B'),
        recommendation: Number(ride.credit_score_snapshot ?? 0) >= 70 ? '推荐上车' : '正常/核实',
      },
      members: membersRes.results ?? [],
      chain_verified: chainVerified,
      chain_blocks: blocks,
    }
  }

  app.get('/carpool/rides/:id/evidence', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const ride = await c.env.DB.prepare('SELECT driver_id FROM carpool_rides WHERE id = ?').bind(id).first<{ driver_id: number }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    const isMember = await c.env.DB.prepare('SELECT id FROM carpool_members WHERE ride_id = ? AND user_id = ?')
      .bind(id, u.id)
      .first()
    if (ride.driver_id !== u.id && !isMember && !u.is_admin) {
      return c.json({ error: 'forbidden', message: '仅本车车主、成员或管理员可导出存证报告' }, 403)
    }
    const evidence = await buildEvidencePackage(c.env.DB, c.env, id)
    return c.json({ evidence })
  })

  app.post('/carpool/rides/:id/dispute', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ reason?: string; details?: string }>().catch(() => null)
    const reason = (body?.reason ?? '拼车履约纠纷').trim().slice(0, 80)
    const details = (body?.details ?? '').trim().slice(0, 500)

    const ride = await c.env.DB.prepare('SELECT id, driver_id, title FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ id: string; driver_id: number; title: string }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    const isMember = await c.env.DB.prepare('SELECT id FROM carpool_members WHERE ride_id = ? AND user_id = ?')
      .bind(id, u.id)
      .first()
    if (ride.driver_id !== u.id && !isMember && !u.is_admin) {
      return c.json({ error: 'forbidden', message: '仅本车车主或成员可以上报纠纷' }, 403)
    }

    const evidence = await buildEvidencePackage(c.env.DB, c.env, id)
    if (!evidence) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)

    const ts = Date.now()
    const ticketId = crypto.randomUUID()
    const ticketContent = `[拼车纠纷上报 · ${ride.title} (${id.slice(0, 8)})] 申报人：@${u.username}｜类型：${reason}｜区块链校验：${evidence.chain_verified.valid ? `通过(${evidence.chain_verified.checked}区块)` : '异常'}｜说明：${details || '无'}`
    await c.env.DB.prepare(
      `INSERT INTO tickets (id, kind, category, user_id, content, payload, status, created_at)
       VALUES (?, 'feedback', 'bug', ?, ?, ?, 'open', ?)`,
    )
      .bind(
        ticketId,
        u.id,
        ticketContent,
        JSON.stringify({ ride_id: id, reason, details, latest_block_hash: evidence.chain_verified.latest_hash }),
        ts,
      )
      .run()

    return c.json({
      ok: true,
      ticket_id: ticketId,
      evidence: {
        ...evidence,
        dispute: {
          reporter: u.username,
          reason,
          details,
          reported_at: ts,
        },
      },
    })
  })

  // ---------- 12. 支付宝口令红包（AES-256-GCM 加密提交 + 车主确认收款后销毁密文并写链） ----------
  app.post('/carpool/rides/:id/redpacket', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ passcode?: string }>().catch(() => null)
    const passcode = (body?.passcode ?? '').trim().slice(0, 120)
    if (!passcode || passcode.length < 4) {
      return c.json({ error: 'invalid_passcode', message: '请填写有效的支付宝口令红包口令（至少 4 个字符）' }, 400)
    }

    const [ride, member] = await Promise.all([
      c.env.DB.prepare('SELECT id, driver_id, title, payment_method FROM carpool_rides WHERE id = ?')
        .bind(id)
        .first<{ id: string; driver_id: number; title: string; payment_method: string }>(),
      c.env.DB.prepare(
        `SELECT id, status FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked', 'rejected', 'pending_approval')`,
      )
        .bind(id, u.id)
        .first<{ id: string; status: string }>(),
    ])
    if (!ride || !member) return c.json({ error: 'not_found', message: '您尚未通过车主审查或不是本车正式成员' }, 403)
    if (ride.payment_method !== 'alipay_redpacket') {
      return c.json({ error: 'invalid_method', message: '本车未采用支付宝口令红包支付方式' }, 400)
    }

    const { cipher, iv } = await encryptSensitiveText(hmacSecretOf(c.env), passcode)
    const ts = Date.now()
    await c.env.DB.prepare(
      `UPDATE carpool_members
       SET redpacket_cipher = ?, redpacket_iv = ?, redpacket_submitted_at = ?, payment_status = 'submitted', updated_at = ?
       WHERE id = ?`,
    )
      .bind(cipher, iv, ts, ts, member.id)
      .run()

    await sendSiteNotice(
      c.env.DB,
      u.id,
      ride.driver_id,
      '收到加密的支付宝口令红包',
      `[拼车 · ${ride.title}] 成员 @${u.username} 已提交加密的支付宝口令红包，请前往拼车详情解密领取，领取后请及时点击「确认收到口令红包」。`,
    )

    return c.json({ ok: true })
  })

  app.post('/carpool/rides/:id/confirm-redpacket', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ member_id?: string }>().catch(() => null)
    if (!body?.member_id) return c.json({ error: 'invalid_member', message: '缺少成员 ID' }, 400)

    const [ride, member] = await Promise.all([
      c.env.DB.prepare('SELECT id, product_id, driver_id, title FROM carpool_rides WHERE id = ?')
        .bind(id)
        .first<{ id: string; product_id: string; driver_id: number; title: string }>(),
      c.env.DB.prepare(
        `SELECT m.id, m.user_id, u.username FROM carpool_members m JOIN users u ON u.id = m.user_id WHERE m.id = ? AND m.ride_id = ?`,
      )
        .bind(body.member_id, id)
        .first<{ id: string; user_id: number; username: string }>(),
    ])
    if (!ride || !member) return c.json({ error: 'not_found', message: '车次或成员不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以确认收到口令红包' }, 403)

    const ts = Date.now()
    // 确认收到后立刻销毁密文实现前向保密，并标记交易成功（保留纠纷申诉通道）
    await c.env.DB.prepare(
      `UPDATE carpool_members
       SET payment_status = 'confirmed', status = 'confirmed', redpacket_confirmed_at = ?,
           redpacket_cipher = NULL, redpacket_iv = NULL, updated_at = ?
       WHERE id = ?`,
    )
      .bind(ts, ts, member.id)
      .run()

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'redpacket_confirmed',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          member_id: member.id,
          member_username: member.username,
          confirmed_by_driver: u.username,
          note: '支付宝口令红包已由车主确认收款（口令密文已安全销毁，保留纠纷申诉通道）',
        },
      },
      hmacSecretOf(c.env),
    )

    await sendSiteNotice(
      c.env.DB,
      u.id,
      member.user_id,
      '车主已确认收到支付宝口令红包',
      `[拼车 · ${ride.title}] 车主 @${u.username} 已确认收到您的支付宝口令红包，付款已标记成功（口令密文已销毁，如后续发生履约问题仍可随时发起「发现纠纷」申诉）。`,
    )

    return c.json({ ok: true, chain_block: block })
  })
}
