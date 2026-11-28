import type { Hono } from 'hono'
import type { AppEnv } from './index'
import { pageOf, paged } from './paging'
import { computeTrust, trustEnforced, TRUST_LEVELS } from './trust'
import { CODE_UNEXPIRED } from './code-expiry'

// 只选排查问题需要的业务字段；会话、令牌哈希和 Passkey 公钥不进入此接口。
const RECORDS = {
  claims: `SELECT x.id, x.claimed_at AS at, p.name AS product, x.code, x.expires_at, u.username AS sharer,
    x.thanked_at, x.void_at, x.redeem_by, r.status AS report_status,
    d.id AS deposit_id, d.status AS deposit_status, d.relay_code_id
    FROM claims x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.sharer_id
    LEFT JOIN reports r ON r.claim_id = x.id LEFT JOIN relay_deposits d ON d.claim_id = x.id
    WHERE x.user_id = ?1`,
  codes: `SELECT c.id, c.created_at AS at, p.name AS product, c.code, c.expires_at, c.note, c.status, c.max_uses,
    (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id) AS used, c.invalid_at
    FROM codes c JOIN products p ON p.key = c.product_key WHERE c.sharer_id = ?1`,
  given: `SELECT x.id, x.claimed_at AS at, p.name AS product, x.code, x.expires_at, u.username AS recipient,
    x.thanked_at, x.void_at, r.status AS report_status
    FROM claims x JOIN products p ON p.key = x.product_key JOIN users u ON u.id = x.user_id
    LEFT JOIN reports r ON r.claim_id = x.id WHERE x.sharer_id = ?1`,
  deposits: `SELECT d.id, d.created_at AS at, p.name AS product, d.amount_cents, d.status, d.trade_no,
    d.claim_id, d.relay_code_id, d.queued, d.queue_misses, d.chain_broken_at,
    d.paid_at, d.refund_due_at, d.refunded_at, d.error
    FROM relay_deposits d JOIN products p ON p.key = d.product_key WHERE d.user_id = ?1`,
  queue: `SELECT o.id, o.offered_at AS at, p.name AS product, o.status, o.deposit_id, o.code_id,
    o.claim_id, o.expires_at FROM relay_queue_offers o JOIN products p ON p.key = o.product_key WHERE o.user_id = ?1`,
  reports: `SELECT r.id, r.created_at AS at, p.name AS product, a.username AS reporter, b.username AS sharer,
    r.claim_id, r.reason, r.status, r.self_return, r.resolved_at, u.username AS resolved_by
    FROM reports r JOIN products p ON p.key = r.product_key JOIN users a ON a.id = r.reporter_id
    JOIN users b ON b.id = r.sharer_id LEFT JOIN users u ON u.id = r.resolved_by
    WHERE r.reporter_id = ?1 OR r.sharer_id = ?1`,
  payouts: `SELECT y.id, y.created_at AS at, p.name AS product, y.kind, y.amount_cents, y.status,
    y.claim_id, y.due_at, y.sent_at, y.trade_no, y.error
    FROM payouts y JOIN products p ON p.key = y.product_key WHERE y.sharer_id = ?1`,
  stakes: `SELECT id, created_at AS at, amount_cents, status, trade_no, paid_at, release_at, refunded_at, error
    FROM trust_stakes WHERE user_id = ?1`,
  tips: `SELECT t.id, t.created_at AS at, a.username AS sender, b.username AS recipient, t.target,
    t.amount_cents, t.status, t.claim_id, t.trade_no, t.forward_trade_no, t.paid_at, t.forwarded_at, t.error
    FROM tips t JOIN users a ON a.id = t.from_user_id LEFT JOIN users b ON b.id = t.to_user_id
    WHERE t.from_user_id = ?1 OR t.to_user_id = ?1`,
  requests: `SELECT id, created_at AS at, name AS product, description, status, admin_note, resolved_at
    FROM product_requests WHERE user_id = ?1`,
  feedback: `SELECT id, created_at AS at, kind, title, content, status, resolved_at FROM site_feedback WHERE user_id = ?1`,
  notices: `SELECT n.id, n.created_at AS at, p.name AS product, n.kind, n.deposit_id, n.amount_cents, n.read_at
    FROM relay_notices n JOIN products p ON p.key = n.product_key WHERE n.user_id = ?1`,
  reviews: `SELECT v.report_id AS id, v.created_at AS at, p.name AS product, v.opinion, v.note, r.status
    FROM trust_reviews v JOIN reports r ON r.id = v.report_id JOIN products p ON p.key = r.product_key WHERE v.user_id = ?1`,
}

export function mountUserSupport(admin: Hono<AppEnv>) {
  admin.get('/users/:id/overview', async (c) => {
    c.header('cache-control', 'no-store')
    const id = Number(c.req.param('id'))
    if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: 'bad_user', message: '用户编号不对' }, 400)
    const db = c.env.DB
    const user = await db.prepare(`SELECT id, linuxdo_id, username, name, avatar_url, trust_level, created_at, last_login_at,
      xt_adjust, xt_note, xt_adjusted_at, (SELECT username FROM users a WHERE a.id = u.xt_adjusted_by) AS adjusted_by,
      COALESCE((SELECT show_on_leaderboard FROM user_prefs WHERE user_id = u.id), 0) AS show_on_leaderboard,
      COALESCE((SELECT accept_tips FROM user_prefs WHERE user_id = u.id), 0) AS accept_tips,
      (SELECT COUNT(*) FROM passkeys WHERE user_id = u.id) AS passkeys,
      (SELECT COUNT(*) FROM api_tokens WHERE user_id = u.id AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?2)) AS api_tokens
      FROM users u WHERE id = ?1`).bind(id, Date.now()).first()
    if (!user) return c.json({ error: 'not_found', message: '没有这个用户' }, 404)
    const [trust, enforced, summary] = await Promise.all([
      computeTrust(db, id), trustEnforced(db),
      db.prepare(`SELECT
        (SELECT COUNT(*) FROM claims WHERE user_id = ?1) AS claims,
        (SELECT COUNT(*) FROM codes WHERE sharer_id = ?1) AS codes,
        (SELECT COUNT(*) FROM claims WHERE sharer_id = ?1) AS given,
        (SELECT COUNT(*) FROM relay_deposits WHERE user_id = ?1) AS deposits,
        (SELECT COUNT(*) FROM relay_deposits WHERE user_id = ?1 AND status = 'used' AND
          (relay_code_id IS NULL OR relay_code_id IN (SELECT c.id FROM codes c WHERE NOT ${CODE_UNEXPIRED}))) AS awaiting_relay,
        (SELECT COUNT(*) FROM relay_queue_offers WHERE user_id = ?1) AS queue,
        (SELECT COUNT(*) FROM reports WHERE reporter_id = ?1 OR sharer_id = ?1) AS reports,
        (SELECT COUNT(*) FROM reports WHERE (reporter_id = ?1 OR sharer_id = ?1) AND status = 'open') AS open_reports,
        (SELECT COUNT(*) FROM payouts WHERE sharer_id = ?1) AS payouts,
        (SELECT COUNT(*) FROM trust_stakes WHERE user_id = ?1) AS stakes,
        (SELECT COUNT(*) FROM tips WHERE from_user_id = ?1 OR to_user_id = ?1) AS tips,
        (SELECT COUNT(*) FROM product_requests WHERE user_id = ?1) AS requests,
        (SELECT COUNT(*) FROM site_feedback WHERE user_id = ?1) AS feedback,
        (SELECT COUNT(*) FROM relay_notices WHERE user_id = ?1) AS notices,
        (SELECT COUNT(*) FROM trust_reviews WHERE user_id = ?1) AS reviews`).bind(id).first(),
    ])
    return c.json({ user, trust, enforced, effects: TRUST_LEVELS[enforced ? trust!.level : 2], summary })
  })

  admin.get('/users/:id/records', async (c) => {
    c.header('cache-control', 'no-store')
    const id = Number(c.req.param('id'))
    const kind = c.req.query('kind') ?? 'claims'
    if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: 'bad_user', message: '用户编号不对' }, 400)
    if (!Object.hasOwn(RECORDS, kind)) return c.json({ error: 'bad_kind', message: '记录类型不对' }, 400)
    if (!await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first()) {
      return c.json({ error: 'not_found', message: '没有这个用户' }, 404)
    }
    const page = pageOf(c.req)
    const { results } = await c.env.DB.prepare(`SELECT * FROM (${RECORDS[kind as keyof typeof RECORDS]}) ORDER BY at DESC, id DESC LIMIT ?2 OFFSET ?3`)
      .bind(id, page.limit + 1, page.offset).all()
    const { rows, has_more, next_offset } = paged(results, page)
    return c.json({ records: rows, has_more, next_offset })
  })

  admin.get('/users/:id/chains/:claim', async (c) => {
    c.header('cache-control', 'no-store')
    const id = Number(c.req.param('id'))
    const claim = c.req.param('claim')
    if (!Number.isSafeInteger(id) || id < 1 || claim.length > 100) return c.json({ error: 'bad_request', message: '用户或领取编号不对' }, 400)
    const db = c.env.DB
    if (!await db.prepare('SELECT id FROM claims WHERE id = ? AND (user_id = ? OR sharer_id = ?)').bind(claim, id, id).first()) {
      return c.json({ error: 'not_found', message: '没有这个用户参与的领取记录' }, 404)
    }
    const page = pageOf(c.req)
    // UNION 去重使循环终止；保留已退款、作废、下架后的关联，按实际押金关系追溯上下游和分支。
    const { results } = await db.prepare(`WITH RECURSIVE chain(id) AS (
      SELECT id FROM claims WHERE id = ?1
      UNION
      SELECT n.id FROM chain h JOIN claims x ON x.id = h.id
      JOIN relay_deposits d ON d.claim_id = x.id OR d.relay_code_id = x.code_id
      JOIN claims n ON (d.claim_id = x.id AND n.code_id = d.relay_code_id)
        OR (d.relay_code_id = x.code_id AND n.id = d.claim_id)
    ) SELECT x.id, x.claimed_at AS at, p.name AS product, x.code, a.username AS sharer, b.username AS recipient,
      x.void_at, x.expires_at, d.id AS deposit_id, d.status AS deposit_status, d.chain_broken_at, d.refunded_at,
      d.relay_code_id, rc.code AS relay_code, rc.created_at AS relayed_at, rc.status AS relay_code_status,
      (SELECT prior.claim_id FROM relay_deposits prior WHERE prior.relay_code_id = x.code_id ORDER BY prior.id LIMIT 1) AS previous_claim,
      (SELECT GROUP_CONCAT(next.id, ', ') FROM claims next WHERE next.code_id = d.relay_code_id) AS next_claims
      FROM chain h JOIN claims x ON x.id = h.id JOIN products p ON p.key = x.product_key
      JOIN users a ON a.id = x.sharer_id JOIN users b ON b.id = x.user_id
      LEFT JOIN relay_deposits d ON d.claim_id = x.id LEFT JOIN codes rc ON rc.id = d.relay_code_id
      ORDER BY at, x.id LIMIT ?2 OFFSET ?3`).bind(claim, page.limit + 1, page.offset).all()
    const { rows, has_more, next_offset } = paged(results, page)
    return c.json({ records: rows, has_more, next_offset })
  })
}
