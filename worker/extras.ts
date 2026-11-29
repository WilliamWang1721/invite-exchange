// 二次分享申诉、用户详情与管理员站内私信（含用户反馈回复）、网站反馈、更新日志与全站公告。
import { createHash } from 'node:crypto'
import type { Context, Hono } from 'hono'
import type { AppEnv } from './index'
import { applyFormatPrefix, checkAgainstFormat, looksLikeUrl, storedFormat } from './code-format'
import { BUILTIN_CHANGELOGS, type ChangelogKind } from './changelog-data'
import { sendLinuxdoForumDm, type LinuxdoDmResult } from './mapp'
import { computeTrust } from './trust'

type Ctx = Context<AppEnv>

const now = () => Date.now()
const DAY = 24 * 60 * 60 * 1000

function fail(c: Ctx, status: 400 | 401 | 403 | 404 | 409 | 429, error: string, message: string) {
  return c.json({ error, message }, status)
}

function normalizeCode(code: string) {
  return code.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

async function codeHash(code: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeCode(code)))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function intIn(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null
}

function isSafeNotifyUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:') return null
    if (u.username || u.password) return null
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (
      !h ||
      h === 'localhost' ||
      h === '0.0.0.0' ||
      h === '::' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.localhost') ||
      /^0\./.test(h) ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      /^f[cd][0-9a-f]{2}:/i.test(h) ||
      /^fe[89ab][0-9a-f]:/i.test(h) ||
      h.startsWith('::ffff:') ||
      h.includes('::ffff:')
    ) {
      return null
    }
    return u.toString()
  } catch {
    return null
  }
}

async function sendToChannels(
  row: { webhook_url: string | null; bark_url: string | null; tg_bot_token: string | null; tg_chat_id: string | null },
  title: string,
  body: string,
): Promise<{ channel: string; ok: boolean; error?: string }[]> {
  const results: { channel: string; ok: boolean; error?: string }[] = []
  const postJson = async (channel: string, url: string, payload: unknown) => {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      })
      if (res.status >= 300 && res.status < 400) {
        results.push({ channel, ok: false, error: '目标地址发生重定向，已出于安全拦截' })
        return
      }
      results.push({ channel, ok: res.ok, error: res.ok ? undefined : '推送接口返回异常' })
    } catch {
      results.push({ channel, ok: false, error: '连接推送服务超时或失败' })
    }
  }
  const tasks: Promise<void>[] = []
  if (row.webhook_url) {
    const safe = isSafeNotifyUrl(row.webhook_url)
    if (safe) tasks.push(postJson('webhook', safe, { title, body, timestamp: Date.now() }))
  }
  if (row.bark_url) {
    const safe = isSafeNotifyUrl(row.bark_url)
    if (safe) tasks.push(postJson('bark', safe, { title, body }))
  }
  if (row.tg_bot_token && row.tg_chat_id) {
    const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(row.tg_bot_token)}/sendMessage`
    tasks.push(postJson('telegram', tgUrl, { chat_id: row.tg_chat_id, text: `${title}\n${body}` }))
  }
  await Promise.all(tasks)
  return results
}

/** 异步向用户已开启的站外通知渠道（Webhook / Bark / Telegram）推送消息 */
export function dispatchUserNotify(
  db: D1Database,
  userId: number,
  title: string,
  body: string,
  waitUntil?: (p: Promise<unknown>) => void,
) {
  const job = (async () => {
    const row = await db
      .prepare('SELECT enabled, webhook_url, bark_url, tg_bot_token, tg_chat_id FROM user_notify_channels WHERE user_id = ?')
      .bind(userId)
      .first<{
        enabled: number
        webhook_url: string | null
        bark_url: string | null
        tg_bot_token: string | null
        tg_chat_id: string | null
      }>()
    if (!row || !row.enabled) return
    await sendToChannels(row, title, body)
  })().catch(() => {})
  if (waitUntil) waitUntil(job)
}

function waitUntilOf(c: Ctx): ((p: Promise<unknown>) => void) | undefined {
  try {
    return c.executionCtx.waitUntil.bind(c.executionCtx)
  } catch {
    return undefined
  }
}

/** 每日冷数据自动清理：清理 90 天前审计日志、60 天前已读私信、180 天前已结案工单及 7 天前已完成延迟任务 */
export async function pruneColdData(db: D1Database, at = Date.now()) {
  const stmts = [
    db.prepare('DELETE FROM admin_audit_logs WHERE created_at < ?').bind(at - 90 * DAY),
    db
      .prepare('DELETE FROM user_messages WHERE read_at IS NOT NULL AND read_at < ? AND (reply_content IS NULL OR reply_handled_at IS NOT NULL)')
      .bind(at - 60 * DAY),
    db.prepare("DELETE FROM tickets WHERE status <> 'open' AND resolved_at IS NOT NULL AND resolved_at < ?").bind(at - 180 * DAY),
    db.prepare("DELETE FROM deferred_jobs WHERE status IN ('done', 'failed') AND updated_at < ?").bind(at - 7 * DAY),
  ]
  for (const st of stmts) {
    await st.run().catch(() => {})
  }
}

function epaySign(params: Record<string, string>, secret: string) {
  const qs = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return createHash('md5').update(qs + secret).digest('hex')
}

function sanitizePaidOrder<T extends { id?: string; product?: string; product_key?: string; price_cents?: number; payment_info?: string | null }>(
  row: T,
  origin: string,
  ldcBase?: string,
): T & { ldc_client_id: string | null; pay_url: string | null } {
  const raw = typeof row.payment_info === 'string' ? row.payment_info : ''
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { type?: string; client_id?: string; client_secret?: string }
      if (parsed?.type === 'ldc_merchant' && typeof parsed.client_id === 'string' && typeof parsed.client_secret === 'string') {
        const base = (ldcBase || 'https://credit.linux.do').replace(/\/+$/, '')
        const params: Record<string, string> = {
          pid: parsed.client_id,
          type: 'epay',
          name: `${row.product || row.product_key || '邀请码'} 邀请码直付`.slice(0, 60),
          money: ((row.price_cents ?? 0) / 100).toFixed(2),
          out_trade_no: `paid-${row.id ?? ''}`,
          return_url: `${origin}/#mine`,
          sign_type: 'MD5',
        }
        params.sign = epaySign(params, parsed.client_secret)
        const payUrl = `${base}/epay/pay/submit.php?${new URLSearchParams(params).toString()}`
        return {
          ...row,
          payment_info: `LDC 商户直付（Client ID: ${parsed.client_id}）`,
          ldc_client_id: parsed.client_id,
          pay_url: payUrl,
        }
      }
    } catch {
      // ignore invalid json
    }
  }
  return { ...row, ldc_client_id: null, pay_url: null }
}

export function mountExtras(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // ---------- 1. 二次分享申诉 ----------

  app.post('/appeals', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const body = await c.req
      .json<{
        product_key?: unknown
        code?: unknown
        reason?: unknown
        uses?: unknown
        note?: unknown
        expires_at?: unknown
        activated_at?: unknown
        category?: unknown
      }>()
      .catch(() => null)
    const productKey = typeof body?.product_key === 'string' ? body.product_key.trim() : ''
    const rawCode = typeof body?.code === 'string' ? body.code.trim() : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    const category = body?.category === 'takedown_appeal' ? 'takedown_appeal' : 'appeal'
    if (!productKey) return fail(c, 400, 'bad_product', '缺少产品')
    if (!rawCode) return fail(c, 400, 'no_codes', '请填写要申诉的邀请码')
    if (!reason || reason.length > 500) return fail(c, 400, 'bad_reason', '请写明申诉理由（1 到 500 字）')

    const product = await c.env.DB.prepare(
      'SELECT key, name, mode, max_uses, code_format, expiry_mode, expiry_duration_hours FROM products WHERE key = ? AND active = 1',
    )
      .bind(productKey)
      .first<{
        key: string
        name: string
        mode: 'single' | 'multi'
        max_uses: number
        code_format: string | null
        expiry_mode: 'none' | 'optional' | 'required'
        expiry_duration_hours: number | null
      }>()
    if (!product) return fail(c, 404, 'no_product', '没有这个产品或已下架')

    const fmt = storedFormat(product.code_format)
    if (fmt) {
      const why = checkAgainstFormat(fmt, rawCode)
      if (why) return fail(c, 400, 'bad_format', `不符合 ${product.name} 的格式：${why}`)
    }
    const code = applyFormatPrefix(fmt, rawCode)
    if (code.length > (looksLikeUrl(code) ? 1000 : 200)) {
      return fail(c, 400, 'code_too_long', '邀请码过长')
    }

    let uses = 1
    if (product.mode === 'multi') {
      const n =
        body?.uses === undefined || body?.uses === null || body?.uses === ''
          ? product.max_uses
          : intIn(body.uses, 1, product.max_uses)
      if (n === null) return fail(c, 400, 'bad_uses', `可用次数需要 1 到 ${product.max_uses}`)
      uses = n
    }

    const t = now()
    let expiresAt: number | null = null
    if (product.expiry_mode !== 'none') {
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
        if (typeof n !== 'number' || !Number.isInteger(n) || n <= t || n > t + 365 * 5 * DAY) {
          return fail(c, 400, 'bad_expires_at', '有效期必须是未来的有效时间')
        }
        expiresAt = n
      } else if (product.expiry_mode === 'required') {
        return fail(c, 400, 'expires_at_required', `${product.name} 要求填写邀请码有效期`)
      }
    }

    const hash = await codeHash(code)
    const pending = await c.env.DB.prepare(
      "SELECT 1 FROM tickets WHERE kind = 'appeal' AND user_id = ? AND product_key = ? AND ref_hash = ? AND status = 'open'",
    )
      .bind(user.id, product.key, hash)
      .first()
    if (pending) return fail(c, 409, 'appeal_exists', '这个码已经提交过申诉，请等待管理员处理')
    const pendingTotal = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM tickets WHERE kind = 'appeal' AND user_id = ? AND status = 'open'",
    )
      .bind(user.id)
      .first<{ n: number }>()
    if ((pendingTotal?.n ?? 0) >= 5) {
      return fail(c, 429, 'too_many_appeals', '你最多同时有 5 条待处理的申诉，请等管理员处理后再提交')
    }

    const id = crypto.randomUUID()
    const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null
    const payload = JSON.stringify({ code, uses, note, expires_at: expiresAt })
    await c.env.DB.prepare(
      `INSERT INTO tickets (id, kind, category, user_id, product_key, ref_hash, content, payload, status, created_at)
       VALUES (?, 'appeal', ?, ?, ?, ?, ?, ?, 'open', ?)`,
    )
      .bind(id, category, user.id, product.key, hash, reason, payload, t)
      .run()
    return c.json({ id })
  })

  type AppealPayload = {
    code: string
    uses: number
    note: string | null
    expires_at: number | null
    deposit_id: string | null
    amount_cents: number | null
  }
  const parseAppealPayload = (raw: string | null): AppealPayload => {
    try {
      const p = raw ? (JSON.parse(raw) as Partial<AppealPayload>) : {}
      return {
        code: p.code ?? '',
        uses: p.uses ?? 1,
        note: p.note ?? null,
        expires_at: p.expires_at ?? null,
        deposit_id: p.deposit_id ?? null,
        amount_cents: typeof p.amount_cents === 'number' ? p.amount_cents : null,
      }
    } catch {
      return { code: '', uses: 1, note: null, expires_at: null, deposit_id: null, amount_cents: null }
    }
  }

  // 手动断链并申请退回押金（针对产品侧限制导致用户无法获得邀请码继续接力的情况）
  app.post('/relay-break-appeals', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const body = await c.req.json<{ deposit_id?: unknown; reason?: unknown }>().catch(() => null)
    const depositId = typeof body?.deposit_id === 'string' ? body.deposit_id.trim() : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    if (!depositId) return fail(c, 400, 'bad_deposit', '请选择要申诉断链的押金记录')
    if (reason.length < 4) return fail(c, 400, 'bad_reason', '请简述无法继续分享邀请码的原因（至少 4 个字）')

    const dep = await c.env.DB.prepare(
      `SELECT d.id, d.product_key, d.amount_cents, d.status, p.name AS product_name
         FROM relay_deposits d JOIN products p ON p.key = d.product_key
        WHERE d.id = ? AND d.user_id = ?`,
    )
      .bind(depositId, user.id)
      .first<{ id: string; product_key: string; amount_cents: number; status: string; product_name: string }>()
    if (!dep) return fail(c, 404, 'not_found', '没有找到这笔押金记录')
    if (!['used', 'paid', 'refund_failed'].includes(dep.status)) {
      return fail(c, 409, 'bad_status', '这笔押金当前状态不支持提交断链退款申诉')
    }

    const dup = await c.env.DB.prepare(
      "SELECT 1 FROM tickets WHERE kind = 'appeal' AND category = 'relay_break' AND user_id = ? AND ref_hash = ? AND status = 'open'",
    )
      .bind(user.id, dep.id)
      .first()
    if (dup) return fail(c, 409, 'appeal_exists', '这笔押金已有待处理的断链退款申诉，请等待管理员审核')

    const id = crypto.randomUUID()
    const t = now()
    await c.env.DB.prepare(
      `INSERT INTO tickets (id, kind, category, user_id, product_key, ref_hash, content, payload, status, created_at)
       VALUES (?, 'appeal', 'relay_break', ?, ?, ?, ?, ?, 'open', ?)`,
    )
      .bind(
        id,
        user.id,
        dep.product_key,
        dep.id,
        reason,
        JSON.stringify({ deposit_id: dep.id, amount_cents: dep.amount_cents }),
        t,
      )
      .run()
    return c.json({ id }, 201)
  })

  app.get('/my/appeals', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.category, a.product_key, p.name AS product, a.content AS reason, a.payload, a.status, a.admin_note, a.created_at, a.resolved_at
         FROM tickets a JOIN products p ON p.key = a.product_key
        WHERE a.kind = 'appeal' AND a.user_id = ?
        ORDER BY a.created_at DESC
        LIMIT 100`,
    )
      .bind(user.id)
      .all<{
        id: string; category: string; product_key: string; product: string; reason: string; payload: string | null
        status: string; admin_note: string | null; created_at: number; resolved_at: number | null
      }>()
    return c.json({
      appeals: results.map(({ payload, status, ...r }) => {
        const pl = parseAppealPayload(payload)
        return {
          ...r,
          code: pl.code,
          uses: pl.uses,
          deposit_id: pl.deposit_id,
          amount_cents: pl.amount_cents,
          status: status === 'open' ? 'pending' : status,
        }
      }),
    })
  })

  admin.get('/appeals', async (c) => {
    const rawStatus = c.req.query('status') ?? 'pending'
    const stage = c.req.query('stage') ?? ''
    const where =
      rawStatus === 'all'
        ? "WHERE a.kind = 'appeal'"
        : rawStatus === 'in_progress'
          ? "WHERE a.kind = 'appeal' AND a.status = 'open' AND a.in_progress_at IS NOT NULL"
          : stage === 'waiting'
            ? "WHERE a.kind = 'appeal' AND a.status = 'open' AND a.in_progress_at IS NULL"
            : "WHERE a.kind = 'appeal' AND a.status = 'open'"
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.category, a.product_key, p.name AS product, p.mode, a.content AS reason, a.payload,
              a.status, a.admin_note, a.in_progress_at, a.more_info_requested_at, a.notified_at,
              a.created_at, a.resolved_at,
              u.username, u.avatar_url,
              rb.username AS resolved_by_username
         FROM tickets a
         JOIN products p ON p.key = a.product_key
         JOIN users u ON u.id = a.user_id
         LEFT JOIN users rb ON rb.id = a.resolved_by
        ${where}
        ORDER BY a.created_at DESC
        LIMIT 200`,
    ).all<{
      id: string; category: string; product_key: string; product: string; mode: string; reason: string; payload: string | null
      status: string; admin_note: string | null; in_progress_at: number | null; more_info_requested_at: number | null; notified_at: number | null
      created_at: number; resolved_at: number | null
      username: string; avatar_url: string | null; resolved_by_username: string | null
    }>()
    return c.json({
      appeals: results.map(({ payload, status: st, ...r }) => {
        const pl = parseAppealPayload(payload)
        return {
          ...r,
          code: pl.code,
          uses: pl.uses,
          note: pl.note,
          expires_at: pl.expires_at,
          deposit_id: pl.deposit_id,
          amount_cents: pl.amount_cents,
          status: st === 'open' ? 'pending' : st,
        }
      }),
    })
  })

  admin.post('/appeals/:id/approve', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ admin_note?: unknown; notify_user?: unknown; send_linuxdo_dm?: unknown }>().catch(() => null)
    const adminNote = typeof body?.admin_note === 'string' && body.admin_note.trim() ? body.admin_note.trim().slice(0, 500) : null
    const notifyUser = body?.notify_user === true || (body?.notify_user !== false && Boolean(adminNote))
    const row = await c.env.DB.prepare(
      "SELECT id, category, user_id, product_key, ref_hash, payload FROM tickets WHERE id = ? AND kind = 'appeal' AND category <> 'relay_break' AND status = 'open'",
    )
      .bind(id)
      .first<{ id: string; category: string; user_id: number; product_key: string; ref_hash: string; payload: string | null }>()
    if (!row) return fail(c, 404, 'not_found', '没有这条待处理的申诉')
    const pl = parseAppealPayload(row.payload)
    const appeal = { id: row.id, category: row.category, user_id: row.user_id, product_key: row.product_key, code: pl.code, code_hash: row.ref_hash, uses: pl.uses, note: pl.note, expires_at: pl.expires_at }

    const t = now()
    if (appeal.expires_at !== null && appeal.expires_at <= t) {
      return fail(c, 409, 'appeal_expired', '这条申诉附带的邀请码有效期已过，无法重新放入号池')
    }
    // 先原子占用 open 状态，防止并发双击重复入池
    const claimed = await c.env.DB.prepare(
      `UPDATE tickets SET status = 'approved', admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ? AND kind = 'appeal' AND status = 'open'`,
    )
      .bind(adminNote, t, c.get('user')!.id, id)
      .run()
    if (!claimed.meta.changes) return fail(c, 409, 'already_resolved', '这条申诉已被处理过')

    const newCodeId = crypto.randomUUID()
    // 清理旧的同码占用（已领记录在 claims 表中独立保存 code，不受影响）；若原码因下架被判假码扣分，一并恢复信用分
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE reports SET status = 'dismissed', resolution = 'appeal_approved' WHERE status = 'confirmed' AND sharer_id = ? AND code_id IN (SELECT id FROM codes WHERE product_key = ? AND code_hash = ? AND sharer_id = ?)",
      ).bind(appeal.user_id, appeal.product_key, appeal.code_hash, appeal.user_id),
      c.env.DB.prepare(
        "UPDATE codes SET invalid_at = NULL WHERE product_key = ? AND code_hash = ? AND sharer_id = ? AND invalid_at IS NOT NULL",
      ).bind(appeal.product_key, appeal.code_hash, appeal.user_id),
      c.env.DB.prepare('UPDATE users SET xt_at = NULL WHERE id = ?').bind(appeal.user_id),
      c.env.DB.prepare(
        "UPDATE codes SET status = 'withdrawn', code = NULL WHERE product_key = ? AND code = ? AND status <> 'withdrawn'",
      ).bind(appeal.product_key, appeal.code),
      c.env.DB.prepare(
        `INSERT INTO codes (id, sharer_id, product_key, code, note, status, created_at, max_uses, code_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, 'available', ?, ?, ?, ?)`,
      ).bind(
        newCodeId,
        appeal.user_id,
        appeal.product_key,
        appeal.code,
        appeal.note,
        t,
        appeal.uses,
        appeal.code_hash,
        appeal.expires_at,
      ),
    ])
    const label = appeal.category === 'takedown_appeal' ? '下架重新上诉' : '二次分享申诉'
    if (notifyUser) {
      const msg = `【${label}结果：已通过】\n你的邀请码已获准重新进入号池${appeal.category === 'takedown_appeal' ? '，相关信用分扣分已同步恢复' : ''}。${adminNote ? `\n管理员说明：${adminNote}` : ''}`
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, appeal.user_id, msg.slice(0, 1000), t)
        .run()
      dispatchUserNotify(c.env.DB, appeal.user_id, `${label}已通过`, msg, waitUntilOf(c))
    }
    let linuxdoDm: LinuxdoDmResult | undefined
    if (notifyUser && body?.send_linuxdo_dm !== false) {
      const target = await c.env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(appeal.user_id).first<{ username: string }>()
      if (target) {
        const msg = `【${label}结果：已通过】\n你的邀请码已获准重新进入号池${appeal.category === 'takedown_appeal' ? '，相关信用分扣分已同步恢复' : ''}。${adminNote ? `\n管理员说明：${adminNote}` : ''}`
        linuxdoDm = await sendLinuxdoForumDm(c.env, { userId: appeal.user_id, username: target.username }, `${label}结果：已通过`, msg, label)
      }
    }
    return c.json({ ok: true, code_id: newCodeId, linuxdo_dm: linuxdoDm })
  })

  admin.post('/appeals/:id/reject', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ admin_note?: unknown; notify_user?: unknown; send_linuxdo_dm?: unknown }>().catch(() => null)
    const adminNote = typeof body?.admin_note === 'string' && body.admin_note.trim() ? body.admin_note.trim().slice(0, 500) : null
    const notifyUser = body?.notify_user === true || (body?.notify_user !== false && Boolean(adminNote))
    const appeal = await c.env.DB.prepare("SELECT user_id, category FROM tickets WHERE id = ? AND kind = 'appeal' AND status = 'open'")
      .bind(id)
      .first<{ user_id: number; category: string }>()
    if (!appeal) return fail(c, 404, 'not_found', '没有这条待处理的申诉')
    const t = now()
    const r = await c.env.DB.prepare(
      `UPDATE tickets SET status = 'rejected', admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ? AND kind = 'appeal' AND status = 'open'`,
    )
      .bind(adminNote, t, c.get('user')!.id, id)
      .run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这条待处理的申诉')
    const label = appeal.category === 'relay_break' ? '断链退款申诉' : appeal.category === 'takedown_appeal' ? '下架重新上诉' : '二次分享申诉'
    if (notifyUser) {
      const msg = `【${label}结果：已驳回】${adminNote ? `\n管理员说明：${adminNote}` : `\n你的${label}未通过审核。`}`
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, appeal.user_id, msg.slice(0, 1000), t)
        .run()
      dispatchUserNotify(c.env.DB, appeal.user_id, `${label}已驳回`, msg, waitUntilOf(c))
    }
    let linuxdoDm: LinuxdoDmResult | undefined
    if (notifyUser && body?.send_linuxdo_dm !== false) {
      const target = await c.env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(appeal.user_id).first<{ username: string }>()
      if (target) {
        const msg = `【${label}结果：已驳回】${adminNote ? `\n管理员说明：${adminNote}` : `\n你的${label}未通过审核。`}`
        linuxdoDm = await sendLinuxdoForumDm(c.env, { userId: appeal.user_id, username: target.username }, `${label}结果：已驳回`, msg, label)
      }
    }
    return c.json({ ok: true, linuxdo_dm: linuxdoDm })
  })

  // ---------- 2. 用户详情与管理员站内私信 ----------

  app.get('/users/:username', async (c) => {
    if (!c.get('user')) return fail(c, 401, 'login_required', '请登录后查看用户详情')
    const username = c.req.param('username').trim()
    if (!username) return fail(c, 400, 'bad_username', '缺少用户名')
    const u = await c.env.DB.prepare(
      `SELECT u.id, u.username, u.name, u.avatar_url, u.trust_level, u.created_at,
              (SELECT COUNT(*) FROM codes x WHERE x.sharer_id = u.id AND x.status <> 'withdrawn') AS shared_count,
              (SELECT COUNT(*) FROM claims x WHERE x.user_id = u.id AND x.void_at IS NULL) AS claimed_count,
              (SELECT COUNT(*) FROM claims x WHERE x.sharer_id = u.id AND x.thanked_at IS NOT NULL) AS thanks_count
         FROM users u
        WHERE LOWER(u.username) = LOWER(?)
        LIMIT 1`,
    )
      .bind(username)
      .first<{
        id: number
        username: string
        name: string | null
        avatar_url: string | null
        trust_level: number
        created_at: number
        shared_count: number
        claimed_count: number
        thanks_count: number
      }>()
    if (!u) return fail(c, 404, 'not_found', '没有找到这个用户')
    return c.json({
      user: {
        username: u.username,
        name: u.name,
        avatar_url: u.avatar_url,
        trust_level: u.trust_level,
        created_at: u.created_at,
        shared_count: u.shared_count,
        claimed_count: u.claimed_count,
        thanks_count: u.thanks_count,
        linuxdo_url: `https://linux.do/u/${encodeURIComponent(u.username)}`,
      },
    })
  })

  admin.get('/users/:username/full', async (c) => {
    const username = c.req.param('username').trim()
    if (!username) return fail(c, 400, 'bad_username', '缺少用户名')
    const u = await c.env.DB.prepare(
      `SELECT id, linuxdo_id, username, name, avatar_url, trust_level, created_at, last_login_at, xt_score, xt_adjust, xt_note
         FROM users
        WHERE LOWER(username) = LOWER(?)
        LIMIT 1`,
    )
      .bind(username)
      .first<{
        id: number
        linuxdo_id: number
        username: string
        name: string | null
        avatar_url: string | null
        trust_level: number
        created_at: number
        last_login_at: number
        xt_score: number | null
        xt_adjust: number | null
        xt_note: string | null
      }>()
    if (!u) return fail(c, 404, 'not_found', '没有找到这个用户')

    const adminNames = (c.env.ADMIN_USERNAMES ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    const isAdmin = u.linuxdo_id >= 0 && adminNames.includes(u.username.toLowerCase())
    const origin = new URL(c.req.url).origin
    const ldcBase = c.env.LDC_BASE

    const [trust, deposits, stakes, payouts, codes, claims, reports, appeals, tips, paidOrders] = await Promise.all([
      computeTrust(c.env.DB, u.id).catch(() => null),
      c.env.DB.prepare(
        `SELECT d.id, d.product_key, p.name AS product, d.amount_cents, d.status, d.trade_no, d.claim_id,
                d.queued, d.relay_code_id IS NOT NULL AS relayed, d.refund_due_at, d.error, d.attempts,
                d.created_at, d.paid_at, d.refunded_at, d.closed_at
           FROM relay_deposits d
           JOIN products p ON p.key = d.product_key
          WHERE d.user_id = ? AND d.status <> 'pending'
          ORDER BY d.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT id, amount_cents, status, trade_no, release_at, error, created_at, paid_at, refunded_at, closed_at
           FROM trust_stakes
          WHERE user_id = ? AND status <> 'pending'
          ORDER BY created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT y.id, y.kind, y.code_id, p.name AS product, y.amount_cents, y.status, y.due_at, y.trade_no,
                y.error, y.attempts, y.created_at, y.sent_at
           FROM payouts y
           JOIN products p ON p.key = y.product_key
          WHERE y.sharer_id = ?
          ORDER BY y.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT c.id, c.product_key, p.name AS product, p.mode, c.code, c.note, c.status, c.created_at,
                c.expires_at, c.invalid_at, c.max_uses,
                (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id) AS used
           FROM codes c
           JOIN products p ON p.key = c.product_key
          WHERE c.sharer_id = ?
          ORDER BY c.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT x.id, x.product_key, p.name AS product, x.code, su.username AS sharer_username,
                x.claimed_at, x.thanked_at, x.void_at
           FROM claims x
           JOIN products p ON p.key = x.product_key
           JOIN users su ON su.id = x.sharer_id
          WHERE x.user_id = ?
          ORDER BY x.claimed_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT r.id, r.code_id, r.claim_id, r.category, r.reason, r.status, r.resolution, r.self_return,
                r.created_at, r.resolved_at, p.name AS product, x.code, c.status AS code_status,
                ru.username AS reporter_username, su.username AS sharer_username
           FROM reports r
           JOIN products p ON p.key = r.product_key
           JOIN claims x ON x.id = r.claim_id
           JOIN codes c ON c.id = r.code_id
           JOIN users ru ON ru.id = r.reporter_id
           JOIN users su ON su.id = r.sharer_id
          WHERE r.reporter_id = ?1 OR r.sharer_id = ?1
          ORDER BY r.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT a.id, a.category, a.product_key, p.name AS product, a.content AS reason, a.status,
                a.admin_note, a.created_at, a.resolved_at
           FROM tickets a
           LEFT JOIN products p ON p.key = a.product_key
          WHERE a.user_id = ? AND a.kind = 'appeal'
          ORDER BY a.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT t.id, t.target, t.amount_cents, t.status, t.error, t.attempts, t.created_at, t.paid_at,
                t.forwarded_at, t.closed_at, fu.username AS from_username, tu.username AS to_username,
                p.name AS product
           FROM tips t
           JOIN users fu ON fu.id = t.from_user_id
           LEFT JOIN users tu ON tu.id = t.to_user_id
           LEFT JOIN products p ON p.key = t.product_key
          WHERE (t.from_user_id = ?1 OR t.to_user_id = ?1) AND t.status <> 'pending'
          ORDER BY t.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all(),
      c.env.DB.prepare(
        `SELECT o.id, o.product_key, p.name AS product, o.price_cents, o.payment_info, o.buyer_note,
                o.status, o.expires_at, o.paid_at, o.completed_at, o.created_at,
                su.username AS sharer_username, bu.username AS buyer_username
           FROM paid_orders o
           JOIN products p ON p.key = o.product_key
           JOIN users su ON su.id = o.sharer_id
           JOIN users bu ON bu.id = o.buyer_id
          WHERE o.buyer_id = ?1 OR o.sharer_id = ?1
          ORDER BY o.created_at DESC
          LIMIT 50`,
      )
        .bind(u.id)
        .all<{ id: string; product_key: string; product: string; price_cents: number; payment_info: string }>(),
    ])

    return c.json({
      user: {
        id: u.id,
        linuxdo_id: u.linuxdo_id,
        username: u.username,
        name: u.name,
        avatar_url: u.avatar_url,
        trust_level: u.trust_level,
        created_at: u.created_at,
        last_login_at: u.last_login_at,
        is_admin: isAdmin,
        xt_score: u.xt_score,
        xt_adjust: u.xt_adjust ?? 0,
        xt_note: u.xt_note,
        linuxdo_url: `https://linux.do/u/${encodeURIComponent(u.username)}`,
      },
      trust: trust
        ? { score: trust.score, level: trust.level, name: trust.name, breakdown: trust.breakdown }
        : { score: u.xt_score ?? 60, level: 'standard', name: '标准' },
      deposits: deposits.results,
      stakes: stakes.results,
      payouts: payouts.results,
      codes: codes.results,
      claims: claims.results,
      reports: reports.results,
      appeals: appeals.results,
      tips: tips.results,
      paid_orders: paidOrders.results.map((r) => sanitizePaidOrder(r, origin, ldcBase)),
    })
  })

  admin.post('/messages', async (c) => {
    const body = await c.req
      .json<{
        username?: unknown
        content?: unknown
        send_linuxdo_dm?: unknown
        channels?: unknown
        title?: unknown
        issue_type?: unknown
        issue_id?: unknown
        issue_action?: unknown
      }>()
      .catch(() => null)
    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    if (!username) return fail(c, 400, 'bad_username', '请指定接收用户')
    if (!content || content.length > 1000) return fail(c, 400, 'bad_content', '私信内容需要 1 到 1000 字')
    const recipient = await c.env.DB.prepare('SELECT id, username FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1')
      .bind(username)
      .first<{ id: number; username: string }>()
    if (!recipient) return fail(c, 404, 'not_found', '没有找到这个用户')

    const channels: 'both' | 'site' | 'linuxdo' =
      body?.channels === 'site' || body?.channels === 'linuxdo' || body?.channels === 'both'
        ? body.channels
        : body?.send_linuxdo_dm === false
          ? 'site'
          : 'both'
    const title =
      typeof body?.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 120) : 'DO Exchange · 管理员私信'
    const t = now()

    let id: string | null = null
    if (channels === 'both' || channels === 'site') {
      id = crypto.randomUUID()
      await c.env.DB.prepare(
        `INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(id, c.get('user')!.id, recipient.id, content, t)
        .run()
      dispatchUserNotify(c.env.DB, recipient.id, title, content, waitUntilOf(c))
    }

    let linuxdoDm: LinuxdoDmResult | undefined
    if (channels === 'both' || channels === 'linuxdo') {
      linuxdoDm = await sendLinuxdoForumDm(
        c.env,
        { userId: recipient.id, username: recipient.username },
        title,
        content,
        title,
      )
      if (channels === 'linuxdo' && !linuxdoDm.sent) {
        return fail(c, 400, 'linuxdo_dm_failed', linuxdoDm.reason ?? 'LinuxDO 论坛私信发送失败')
      }
    }

    // 若从问题处理中发起「要求提交更多信息」或「通知」，自动将该条记录流转至「处理中」并记录时间戳
    const issueType = body?.issue_type
    const issueId = typeof body?.issue_id === 'string' ? body.issue_id.trim() : ''
    const issueAction = body?.issue_action === 'more_info' ? 'more_info' : body?.issue_action === 'notify' ? 'notify' : null
    if (issueId && issueAction) {
      const col = issueAction === 'more_info' ? 'more_info_requested_at' : 'notified_at'
      if (issueType === 'report') {
        await c.env.DB.prepare(
          `UPDATE reports SET in_progress_at = COALESCE(in_progress_at, ?1), ${col} = ?1 WHERE id = ?2 AND status = 'open'`,
        )
          .bind(t, issueId)
          .run()
          .catch(() => {})
      } else if (issueType === 'appeal' || issueType === 'feedback') {
        await c.env.DB.prepare(
          `UPDATE tickets SET in_progress_at = COALESCE(in_progress_at, ?1), ${col} = ?1 WHERE id = ?2 AND status = 'open'`,
        )
          .bind(t, issueId)
          .run()
          .catch(() => {})
      }
    }
    return c.json({ id, username: recipient.username, channels, linuxdo_dm: linuxdoDm })
  })

  app.get('/my/unread-count', async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ unread_messages: 0 })
    const row = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM user_messages WHERE recipient_id = ? AND read_at IS NULL')
      .bind(user.id)
      .first<{ n: number }>()
      .catch(() => ({ n: 0 }))
    return c.json({ unread_messages: row?.n ?? 0 })
  })

  app.get('/my/messages', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const unreadOnly = c.req.query('unread') === '1'
    const where = unreadOnly ? 'WHERE m.recipient_id = ? AND m.read_at IS NULL' : 'WHERE m.recipient_id = ?'
    const { results } = await c.env.DB.prepare(
      `SELECT m.id, m.content, m.created_at, m.read_at, m.reply_content, m.replied_at, m.msg_type,
              s.username AS sender_username, s.avatar_url AS sender_avatar
         FROM user_messages m JOIN users s ON s.id = m.sender_id
        ${where}
        ORDER BY m.created_at DESC
        LIMIT 50`,
    )
      .bind(user.id)
      .all()
    return c.json({ messages: results })
  })

  app.post('/my/messages/read-all', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    await c.env.DB.prepare('UPDATE user_messages SET read_at = ? WHERE recipient_id = ? AND read_at IS NULL')
      .bind(now(), user.id)
      .run()
    return c.json({ ok: true })
  })

  app.post('/my/messages/:id/read', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    await c.env.DB.prepare('UPDATE user_messages SET read_at = COALESCE(read_at, ?) WHERE id = ? AND recipient_id = ?')
      .bind(now(), c.req.param('id'), user.id)
      .run()
    return c.json({ ok: true })
  })

  app.post('/my/messages/:id/reply', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const body = await c.req.json<{ content?: unknown }>().catch(() => null)
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    if (!content || content.length > 1000) return fail(c, 400, 'bad_content', '回复内容需要 1 到 1000 字')
    const t = now()
    const r = await c.env.DB.prepare(
      `UPDATE user_messages
          SET reply_content = ?, replied_at = ?, read_at = COALESCE(read_at, ?), reply_handled_at = NULL, reply_handled_by = NULL
        WHERE id = ? AND recipient_id = ?`,
    )
      .bind(content, t, t, c.req.param('id'), user.id)
      .run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有找到这条私信')
    return c.json({ ok: true })
  })

  admin.get('/messages', async (c) => {
    const status = c.req.query('status') === 'all' ? 'all' : 'open'
    const onlyReplies = c.req.query('only_replies') === '1'
    const conds: string[] = []
    if (onlyReplies) conds.push('m.reply_content IS NOT NULL')
    if (status === 'open' && onlyReplies) conds.push('m.reply_handled_at IS NULL')
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    const { results } = await c.env.DB.prepare(
      `SELECT m.id, m.content, m.created_at, m.read_at, m.reply_content, m.replied_at, m.reply_handled_at,
              s.username AS sender_username, s.avatar_url AS sender_avatar,
              r.username AS recipient_username, r.avatar_url AS recipient_avatar,
              h.username AS handled_by_username
         FROM user_messages m
         JOIN users s ON s.id = m.sender_id
         JOIN users r ON r.id = m.recipient_id
         LEFT JOIN users h ON h.id = m.reply_handled_by
        ${where}
        ORDER BY COALESCE(m.replied_at, m.created_at) DESC
        LIMIT 200`,
    ).all()
    return c.json({ messages: results })
  })

  admin.post('/messages/:id/handle', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ reply_content?: unknown; send_linuxdo_dm?: unknown }>().catch(() => null)
    const replyText = typeof body?.reply_content === 'string' && body.reply_content.trim() ? body.reply_content.trim().slice(0, 1000) : null
    const orig = await c.env.DB.prepare(
      'SELECT recipient_id FROM user_messages WHERE id = ? AND reply_content IS NOT NULL',
    )
      .bind(id)
      .first<{ recipient_id: number }>()
    if (!orig) return fail(c, 404, 'not_found', '没有找到这条用户回复')
    const t = now()
    await c.env.DB.prepare(
      `UPDATE user_messages SET reply_handled_at = ?, reply_handled_by = ?
        WHERE id = ? AND reply_content IS NOT NULL`,
    )
      .bind(t, c.get('user')!.id, id)
      .run()
    let linuxdoDm: LinuxdoDmResult | undefined
    if (replyText) {
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, orig.recipient_id, replyText, t)
        .run()
      dispatchUserNotify(c.env.DB, orig.recipient_id, '收到管理员回复', replyText, waitUntilOf(c))
      if (body?.send_linuxdo_dm !== false) {
        const target = await c.env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(orig.recipient_id).first<{ username: string }>()
        if (target) {
          linuxdoDm = await sendLinuxdoForumDm(c.env, { userId: orig.recipient_id, username: target.username }, 'DO Exchange · 管理员回复', replyText, '私信回复')
        }
      }
    }
    return c.json({ ok: true, linuxdo_dm: linuxdoDm })
  })

  // ---------- 3. 网站反馈 ----------

  app.post('/feedback', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const body = await c.req.json<{ category?: unknown; content?: unknown }>().catch(() => null)
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    if (!content || content.length > 1000) return fail(c, 400, 'bad_content', '反馈内容需要 1 到 1000 字')
    const cat = typeof body?.category === 'string' && body.category.trim() ? body.category.trim().slice(0, 40) : 'general'
    const t = now()
    const recentFb = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM tickets WHERE kind = 'feedback' AND user_id = ? AND created_at > ?",
    )
      .bind(user.id, t - DAY)
      .first<{ n: number }>()
    if ((recentFb?.n ?? 0) >= 10) {
      return fail(c, 429, 'too_many_feedback', '24 小时内最多提交 10 条网站反馈')
    }
    const id = crypto.randomUUID()
    await c.env.DB.prepare(
      `INSERT INTO tickets (id, kind, category, user_id, content, status, created_at)
       VALUES (?, 'feedback', ?, ?, ?, 'open', ?)`,
    )
      .bind(id, cat, user.id, content, t)
      .run()
    return c.json({ id })
  })

  admin.get('/feedback', async (c) => {
    const rawStatus = c.req.query('status') ?? 'open'
    const stage = c.req.query('stage') ?? ''
    const where =
      rawStatus === 'all'
        ? "WHERE f.kind = 'feedback'"
        : rawStatus === 'in_progress'
          ? "WHERE f.kind = 'feedback' AND f.status = 'open' AND f.in_progress_at IS NOT NULL"
          : stage === 'waiting'
            ? "WHERE f.kind = 'feedback' AND f.status = 'open' AND f.in_progress_at IS NULL"
            : "WHERE f.kind = 'feedback' AND f.status = 'open'"
    const { results } = await c.env.DB.prepare(
      `SELECT f.id, f.category, f.content, f.status, f.admin_note,
              f.in_progress_at, f.more_info_requested_at, f.notified_at,
              f.created_at, f.resolved_at,
              u.username, u.avatar_url,
              rb.username AS resolved_by_username
         FROM tickets f
         JOIN users u ON u.id = f.user_id
         LEFT JOIN users rb ON rb.id = f.resolved_by
        ${where}
        ORDER BY f.created_at DESC
        LIMIT 200`,
    ).all()
    return c.json({ feedback: results })
  })

  admin.post('/feedback/:id/resolve', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ status?: unknown; admin_note?: unknown; notify_user?: unknown; send_linuxdo_dm?: unknown }>().catch(() => null)
    const nextStatus =
      body?.status === undefined || body?.status === 'resolved'
        ? 'resolved'
        : body?.status === 'unresolved'
          ? 'unresolved'
          : null
    if (!nextStatus) return fail(c, 400, 'bad_status', '处理状态只能是已解决或未解决')
    const adminNote =
      typeof body?.admin_note === 'string' && body.admin_note.trim() ? body.admin_note.trim().slice(0, 500) : null
    const notifyUser = body?.notify_user === true || (body?.notify_user !== false && Boolean(adminNote))

    const fb = await c.env.DB.prepare("SELECT user_id, content FROM tickets WHERE id = ? AND kind = 'feedback'")
      .bind(id)
      .first<{ user_id: number; content: string }>()
    if (!fb) return fail(c, 404, 'not_found', '没有找到这条网站反馈')

    const t = now()
    await c.env.DB.prepare(
      `UPDATE tickets SET status = ?, admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ? AND kind = 'feedback'`,
    )
      .bind(nextStatus, adminNote, t, c.get('user')!.id, id)
      .run()

    if (notifyUser) {
      const label = nextStatus === 'resolved' ? '已解决' : '未解决'
      const snippet = fb.content.length > 80 ? `${fb.content.slice(0, 80)}…` : fb.content
      const msg = `【网站反馈处理结果：${label}】\n你提交的反馈：「${snippet}」${adminNote ? `\n管理员回复：${adminNote}` : ''}`
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, fb.user_id, msg.slice(0, 1000), t)
        .run()
      dispatchUserNotify(c.env.DB, fb.user_id, `网站反馈${label}`, msg, waitUntilOf(c))
    }
    let linuxdoDm: LinuxdoDmResult | undefined
    if (notifyUser && body?.send_linuxdo_dm !== false) {
      const target = await c.env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(fb.user_id).first<{ username: string }>()
      if (target) {
        const label = nextStatus === 'resolved' ? '已解决' : '未解决'
        const snippet = fb.content.length > 80 ? `${fb.content.slice(0, 80)}…` : fb.content
        const msg = `【网站反馈处理结果：${label}】\n你提交的反馈：「${snippet}」${adminNote ? `\n管理员回复：${adminNote}` : ''}`
        linuxdoDm = await sendLinuxdoForumDm(c.env, { userId: fb.user_id, username: target.username }, `网站反馈处理结果：${label}`, msg, '网站反馈')
      }
    }
    return c.json({ ok: true, status: nextStatus, notified: notifyUser, linuxdo_dm: linuxdoDm })
  })

  // ---------- 4. 更新日志与全站公告 ----------

  app.get('/changelogs', async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT id, version, kind, title, content, force_show, active, created_at
         FROM changelogs
        WHERE active = 1
        ORDER BY created_at DESC
        LIMIT 100`,
    ).all<{
      id: string
      version: string
      kind: ChangelogKind
      title: string
      content: string
      force_show: number
      active: number
      created_at: number
    }>()

    const dbItems = results.map((r) => ({
      id: r.id,
      version: r.version,
      kind: r.kind,
      title: r.title,
      content: r.content,
      force_show: Boolean(r.force_show),
      source: 'db' as const,
      created_at: r.created_at,
    }))
    const seenVersions = new Set(dbItems.filter((x) => x.kind === 'changelog').map((x) => x.version))
    const builtinItems = BUILTIN_CHANGELOGS.filter((b) => b.kind !== 'changelog' || !seenVersions.has(b.version)).map((b) => ({
      id: b.id,
      version: b.version,
      kind: b.kind,
      title: b.title,
      content: b.content,
      force_show: Boolean(b.force_show),
      source: 'code' as const,
      created_at: b.created_at,
    }))

    const all = [...dbItems, ...builtinItems].sort((a, b) => b.created_at - a.created_at)
    const changelogs = all.filter((x) => x.kind === 'changelog')
    const announcements = all.filter((x) => x.kind === 'announcement')
    return c.json({
      latest_version: changelogs[0]?.version ?? null,
      changelogs,
      announcements,
    })
  })

  admin.get('/changelogs', async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT l.id, l.version, l.kind, l.title, l.content, l.force_show, l.active, l.created_at,
              u.username AS created_by_username
         FROM changelogs l
         LEFT JOIN users u ON u.id = l.created_by
        ORDER BY l.created_at DESC
        LIMIT 100`,
    ).all()
    return c.json({
      changelogs: results,
      builtin: BUILTIN_CHANGELOGS,
    })
  })

  admin.post('/changelogs', async (c) => {
    const body = await c.req
      .json<{ version?: unknown; kind?: unknown; title?: unknown; content?: unknown; force_show?: unknown }>()
      .catch(() => null)
    const kind: ChangelogKind = body?.kind === 'announcement' ? 'announcement' : 'changelog'
    const version =
      typeof body?.version === 'string' && body.version.trim()
        ? body.version.trim().slice(0, 60)
        : kind === 'announcement'
          ? `notice-${new Date().toISOString().slice(0, 10)}`
          : ''
    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    if (!version) return fail(c, 400, 'bad_version', '请填写版本号，比如 v1.2.0 或 2026.11.28')
    if (!title || title.length > 120) return fail(c, 400, 'bad_title', '标题需要 1 到 120 字')
    if (!content || content.length > 4000) return fail(c, 400, 'bad_content', '内容需要 1 到 4000 字')
    const forceShow =
      body?.force_show === undefined ? (kind === 'announcement' ? 1 : 0) : body.force_show ? 1 : 0
    const id = crypto.randomUUID()
    await c.env.DB.prepare(
      `INSERT INTO changelogs (id, version, kind, title, content, force_show, active, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
      .bind(id, version, kind, title, content, forceShow, c.get('user')!.id, now())
      .run()
    return c.json({ id, version, kind })
  })

  admin.patch('/changelogs/:id', async (c) => {
    const id = c.req.param('id')
    const cur = await c.env.DB.prepare('SELECT * FROM changelogs WHERE id = ?')
      .bind(id)
      .first<{
        id: string
        version: string
        kind: ChangelogKind
        title: string
        content: string
        force_show: number
        active: number
      }>()
    if (!cur) return fail(c, 404, 'not_found', '没有找到这条更新日志或公告')
    const body = await c.req
      .json<{ version?: unknown; title?: unknown; content?: unknown; force_show?: unknown; active?: unknown }>()
      .catch(() => null)
    const version =
      typeof body?.version === 'string' && body.version.trim() ? body.version.trim().slice(0, 60) : cur.version
    const title =
      typeof body?.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 120) : cur.title
    const content =
      typeof body?.content === 'string' && body.content.trim() ? body.content.trim().slice(0, 4000) : cur.content
    const forceShow = body?.force_show === undefined ? cur.force_show : body.force_show ? 1 : 0
    const active = body?.active === undefined ? cur.active : body.active ? 1 : 0
    await c.env.DB.prepare(
      'UPDATE changelogs SET version = ?, title = ?, content = ?, force_show = ?, active = ? WHERE id = ?',
    )
      .bind(version, title, content, forceShow, active, id)
      .run()
    return c.json({ ok: true })
  })

  admin.delete('/changelogs/:id', async (c) => {
    const r = await c.env.DB.prepare('DELETE FROM changelogs WHERE id = ?').bind(c.req.param('id')).run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有找到这条更新日志或公告')
    return c.json({ ok: true })
  })

  app.get('/my/feedback', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const { results } = await c.env.DB.prepare(
      `SELECT id, category, content, status, admin_note, created_at, resolved_at
         FROM tickets
        WHERE kind = 'feedback' AND user_id = ?
        ORDER BY created_at DESC
        LIMIT 100`,
    )
      .bind(user.id)
      .all()
    return c.json({ feedback: results })
  })

  // ---------- 5. 轻量站外通知渠道配置（Webhook / Bark / Telegram） ----------

  app.get('/my/notify-settings', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const row = await c.env.DB.prepare(
      'SELECT enabled, webhook_url, bark_url, tg_bot_token, tg_chat_id, updated_at FROM user_notify_channels WHERE user_id = ?',
    )
      .bind(user.id)
      .first<{
        enabled: number
        webhook_url: string | null
        bark_url: string | null
        tg_bot_token: string | null
        tg_chat_id: string | null
        updated_at: number
      }>()
    return c.json({
      settings: row
        ? {
            enabled: Boolean(row.enabled),
            webhook_url: row.webhook_url ?? '',
            bark_url: row.bark_url ?? '',
            tg_bot_token: row.tg_bot_token ? '••••••••' : '',
            tg_chat_id: row.tg_chat_id ?? '',
            updated_at: row.updated_at,
          }
        : { enabled: false, webhook_url: '', bark_url: '', tg_bot_token: '', tg_chat_id: '', updated_at: null },
    })
  })

  app.put('/my/notify-settings', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const body = await c.req
      .json<{ enabled?: unknown; webhook_url?: unknown; bark_url?: unknown; tg_bot_token?: unknown; tg_chat_id?: unknown }>()
      .catch(() => null)
    const enabled = body?.enabled === true || body?.enabled === 1 ? 1 : 0
    const rawWebhook = typeof body?.webhook_url === 'string' ? body.webhook_url.trim() : ''
    const rawBark = typeof body?.bark_url === 'string' ? body.bark_url.trim() : ''
    const rawTgToken = typeof body?.tg_bot_token === 'string' ? body.tg_bot_token.trim().slice(0, 200) : ''
    let tgToken = rawTgToken
    if (rawTgToken === '••••••••') {
      const existingTg = await c.env.DB.prepare('SELECT tg_bot_token FROM user_notify_channels WHERE user_id = ?')
        .bind(user.id)
        .first<{ tg_bot_token: string | null }>()
      tgToken = existingTg?.tg_bot_token ?? ''
    }
    const tgChat = typeof body?.tg_chat_id === 'string' ? body.tg_chat_id.trim().slice(0, 100) : ''

    let webhookUrl: string | null = null
    if (rawWebhook) {
      webhookUrl = isSafeNotifyUrl(rawWebhook)
      if (!webhookUrl) return fail(c, 400, 'bad_webhook', 'Webhook 地址必须是公网可访问的 http/https 链接')
    }
    let barkUrl: string | null = null
    if (rawBark) {
      barkUrl = isSafeNotifyUrl(rawBark)
      if (!barkUrl) return fail(c, 400, 'bad_bark', 'Bark 推送地址必须是公网可访问的 http/https 链接')
    }
    if ((tgToken && !tgChat) || (!tgToken && tgChat)) {
      return fail(c, 400, 'bad_telegram', 'Telegram 通知需要同时填写 Bot Token 和 Chat ID')
    }

    const t = now()
    await c.env.DB.prepare(
      `INSERT INTO user_notify_channels (user_id, enabled, webhook_url, bark_url, tg_bot_token, tg_chat_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         enabled = excluded.enabled,
         webhook_url = excluded.webhook_url,
         bark_url = excluded.bark_url,
         tg_bot_token = excluded.tg_bot_token,
         tg_chat_id = excluded.tg_chat_id,
         updated_at = excluded.updated_at`,
    )
      .bind(user.id, enabled, webhookUrl, barkUrl, tgToken || null, tgChat || null, t)
      .run()
    return c.json({ ok: true })
  })

  const notifyTestHits = new Map<number, number[]>()
  app.post('/my/notify-settings/test', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const nowMs = now()
    const hits = (notifyTestHits.get(user.id) ?? []).filter((ts) => nowMs - ts < DAY)
    const lastMin = hits.filter((ts) => nowMs - ts < 60_000).length
    if (lastMin >= 2 || hits.length >= 20) {
      return fail(c, 429, 'rate_limited', '测试推送过于频繁（每分钟最多 2 次，每日最多 20 次），请稍后再试')
    }
    hits.push(nowMs)
    notifyTestHits.set(user.id, hits)
    const row = await c.env.DB.prepare(
      'SELECT webhook_url, bark_url, tg_bot_token, tg_chat_id FROM user_notify_channels WHERE user_id = ?',
    )
      .bind(user.id)
      .first<{
        webhook_url: string | null
        bark_url: string | null
        tg_bot_token: string | null
        tg_chat_id: string | null
      }>()
    if (!row || (!row.webhook_url && !row.bark_url && !(row.tg_bot_token && row.tg_chat_id))) {
      return fail(c, 400, 'no_channels', '请先保存至少一个有效的通知渠道再测试')
    }
    const results = await sendToChannels(
      row,
      'DO Exchange · 测试通知',
      `你好 ${user.username}，这是一条来自 DO Exchange 平台的测试推送。`,
    )
    return c.json({ ok: results.some((r) => r.ok), results })
  })

  // ---------- 6. 管理员操作审计日志 ----------

  admin.get('/audit-logs', async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT l.id, l.method, l.path, l.action, l.detail, l.status_code, l.created_at,
              u.username AS admin_username, u.avatar_url AS admin_avatar
         FROM admin_audit_logs l
         JOIN users u ON u.id = l.admin_id
        ORDER BY l.created_at DESC
        LIMIT 200`,
    ).all()
    return c.json({ logs: results })
  })

  // ---------- 7. 管理员广场交换热力图与产品活跃时间轴 ----------

  admin.get('/analytics/exchange', async (c) => {
    const daysRaw = Number(c.req.query('days') ?? 30)
    const days = Math.max(7, Math.min(90, Number.isFinite(daysRaw) ? Math.floor(daysRaw) : 30))
    const productKey = (c.req.query('product_key') ?? '').trim()
    const tzRaw = Number(c.req.query('tz_offset') ?? 480) // 默认 UTC+8 北京时间
    const tzOffsetMin = Math.max(-720, Math.min(840, Number.isFinite(tzRaw) ? Math.trunc(tzRaw) : 480))
    const tzMs = tzOffsetMin * 60_000
    const HALF_DAY = 12 * 3_600_000
    const DAY_MS = 24 * 3_600_000

    const nowMs = Date.now()
    // 按目标时区对齐到今天 00:00:00
    const localNow = nowMs + tzMs
    const todayLocalStart = Math.floor(localNow / DAY_MS) * DAY_MS
    const startLocalMs = todayLocalStart - (days - 1) * DAY_MS
    const startUtcMs = startLocalMs - tzMs
    const endUtcMs = todayLocalStart + DAY_MS - tzMs

    const prodFilter = productKey ? ' AND product_key = ?5' : ''
    const bindArgs = productKey
      ? [startUtcMs, endUtcMs, tzMs, startLocalMs, productKey]
      : [startUtcMs, endUtcMs, tzMs, startLocalMs]

    const [productsRes, slotAggRes, uniqueUsersRow, lastCode, lastClaim] = await Promise.all([
      c.env.DB.prepare('SELECT key, name, active FROM products ORDER BY active DESC, name ASC').all<{
        key: string
        name: string
        active: number
      }>(),
      c.env.DB.prepare(
        `SELECT idx,
                SUM(CASE WHEN kind = 's' THEN 1 ELSE 0 END) AS shares,
                SUM(CASE WHEN kind = 'c' THEN 1 ELSE 0 END) AS claims,
                COUNT(DISTINCT uid) AS active_users
           FROM (
             SELECT CAST((created_at + ?3 - ?4) / ${HALF_DAY} AS INTEGER) AS idx, sharer_id AS uid, 's' AS kind
               FROM codes WHERE created_at >= ?1 AND created_at < ?2${prodFilter}
             UNION ALL
             SELECT CAST((claimed_at + ?3 - ?4) / ${HALF_DAY} AS INTEGER) AS idx, user_id AS uid, 'c' AS kind
               FROM claims WHERE void_at IS NULL AND claimed_at >= ?1 AND claimed_at < ?2${prodFilter}
           )
          GROUP BY idx`,
      )
        .bind(...bindArgs)
        .all<{ idx: number; shares: number; claims: number; active_users: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(DISTINCT uid) AS n FROM (
           SELECT sharer_id AS uid FROM codes WHERE created_at >= ?1 AND created_at < ?2${productKey ? ' AND product_key = ?3' : ''}
           UNION
           SELECT user_id AS uid FROM claims WHERE void_at IS NULL AND claimed_at >= ?1 AND claimed_at < ?2${productKey ? ' AND product_key = ?3' : ''}
         )`,
      )
        .bind(...(productKey ? [startUtcMs, endUtcMs, productKey] : [startUtcMs, endUtcMs]))
        .first<{ n: number }>(),
      productKey
        ? c.env.DB.prepare('SELECT MAX(created_at) AS ts FROM codes WHERE product_key = ?1').bind(productKey).first<{ ts: number | null }>()
        : c.env.DB.prepare('SELECT MAX(created_at) AS ts FROM codes').first<{ ts: number | null }>(),
      productKey
        ? c.env.DB.prepare('SELECT MAX(claimed_at) AS ts FROM claims WHERE product_key = ?1 AND void_at IS NULL').bind(productKey).first<{ ts: number | null }>()
        : c.env.DB.prepare('SELECT MAX(claimed_at) AS ts FROM claims WHERE void_at IS NULL').first<{ ts: number | null }>(),
    ])

    const aggMap = new Map(slotAggRes.results.map((r) => [r.idx, r]))
    const totalSlots = days * 2
    let totalShares = 0
    let totalClaims = 0
    const slots = []
    for (let i = 0; i < totalSlots; i++) {
      const slotLocalStart = startLocalMs + i * HALF_DAY
      const d = new Date(slotLocalStart)
      const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
      const a = aggMap.get(i)
      const shares = Number(a?.shares ?? 0)
      const claims = Number(a?.claims ?? 0)
      totalShares += shares
      totalClaims += claims
      slots.push({
        date: dateStr,
        half: (i % 2 === 0 ? 'AM' : 'PM') as 'AM' | 'PM',
        start_ms: slotLocalStart - tzMs,
        end_ms: slotLocalStart + HALF_DAY - tzMs,
        shares,
        claims,
        total: shares + claims,
        active_users: Number(a?.active_users ?? 0),
      })
    }

    // 识别连续无人交换的空窗期（仅统计已开始的时间段，连续 >= 2 个半天即 >= 1 天）
    const gaps: { start_date: string; start_half: 'AM' | 'PM'; end_date: string; end_half: 'AM' | 'PM'; half_days: number }[] = []
    let runStart = -1
    let longestIdle = 0
    let activeHalfDays = 0
    let elapsedHalfDays = 0
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].start_ms > nowMs) break
      elapsedHalfDays++
      if (slots[i].total > 0) {
        activeHalfDays++
        if (runStart !== -1) {
          const len = i - runStart
          if (len > longestIdle) longestIdle = len
          if (len >= 2) {
            gaps.push({
              start_date: slots[runStart].date,
              start_half: slots[runStart].half,
              end_date: slots[i - 1].date,
              end_half: slots[i - 1].half,
              half_days: len,
            })
          }
          runStart = -1
        }
      } else if (runStart === -1) {
        runStart = i
      }
    }
    if (runStart !== -1) {
      const len = elapsedHalfDays - runStart
      if (len > longestIdle) longestIdle = len
      if (len >= 2) {
        gaps.push({
          start_date: slots[runStart].date,
          start_half: slots[runStart].half,
          end_date: slots[elapsedHalfDays - 1].date,
          end_half: slots[elapsedHalfDays - 1].half,
          half_days: len,
        })
      }
    }

    const lastExchangeAt = Math.max(lastCode?.ts ?? 0, lastClaim?.ts ?? 0) || null
    return c.json({
      days,
      product_key: productKey || null,
      tz_offset: tzOffsetMin,
      products: productsRes.results,
      slots,
      gaps,
      summary: {
        total_shares: totalShares,
        total_claims: totalClaims,
        total_exchanges: totalShares + totalClaims,
        unique_users: Number(uniqueUsersRow?.n ?? 0),
        active_half_days: activeHalfDays,
        total_half_days: elapsedHalfDays,
        active_ratio: elapsedHalfDays > 0 ? Math.round((activeHalfDays / elapsedHalfDays) * 1000) / 10 : 0,
        longest_idle_half_days: longestIdle,
        last_exchange_at: lastExchangeAt,
      },
    })
  })

  // ---------- 8. 付费邀请码 P2P 直付订单（不经站长中转，直接向分享者付款） ----------

  const PAID_ORDER_TTL_MS = 30 * 60 * 1000

  app.post('/products/:key/paid-orders', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const key = c.req.param('key')
    const t = now()
    await c.env.DB.prepare("UPDATE paid_orders SET status = 'canceled', updated_at = ?1 WHERE status = 'pending_payment' AND expires_at < ?1")
      .bind(t)
      .run()
      .catch(() => {})

    const product = await c.env.DB.prepare(
      'SELECT key, name, paid_price_cents, min_trust_level, active FROM products WHERE key = ? AND active = 1',
    )
      .bind(key)
      .first<{ key: string; name: string; paid_price_cents: number; min_trust_level: number | null; active: number }>()
    if (!product) return fail(c, 404, 'no_product', '没有这个产品')
    if (!product.paid_price_cents || product.paid_price_cents <= 0) {
      return fail(c, 400, 'not_paid_product', '这个产品不是付费直付产品，可以直接免费领取')
    }

    const minTrust = product.min_trust_level ?? (Number(c.env.MIN_TRUST_LEVEL) || 1)
    if (user.trust_level < minTrust) {
      return fail(c, 403, 'trust_too_low', `购买 ${product.name} 需要 LINUX DO 信任等级达到 ${minTrust} 级`)
    }
    const uRow = await c.env.DB.prepare('SELECT xt_score FROM users WHERE id = ?').bind(user.id).first<{ xt_score: number | null }>()
    if (uRow?.xt_score !== null && uRow?.xt_score !== undefined && uRow.xt_score < 20) {
      return fail(c, 403, 'trust_restricted', '你当前的信用分处于受限状态，暂时无法购买或领取邀请码')
    }

    const cooldownHit = await c.env.DB.prepare(
      "SELECT created_at FROM reports WHERE reporter_id = ?1 AND product_key = ?2 AND category = 'unwanted' AND created_at > ?3 ORDER BY created_at DESC LIMIT 1",
    )
      .bind(user.id, key, t - 12 * 3_600_000)
      .first<{ created_at: number }>()
    if (cooldownHit) {
      return fail(c, 429, 'unwanted_cooldown', '你刚退还过该产品的邀请码，12 小时冷静期内暂不可重新购买')
    }
    const cancelCount = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM paid_orders WHERE buyer_id = ?1 AND product_key = ?2 AND status = 'canceled' AND updated_at > ?3",
    )
      .bind(user.id, key, t - DAY)
      .first<{ n: number }>()
    if ((cancelCount?.n ?? 0) >= 2) {
      return fail(c, 429, 'too_many_cancels', '24 小时内在该产品取消/超时订单过多，请明天再试')
    }

    const maxClaims = Number(c.env.MAX_CLAIMS_PER_DAY) || 5
    const recentClaims = await c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM claims WHERE user_id = ?1 AND claimed_at > ?2)
            + (SELECT COUNT(*) FROM paid_orders WHERE buyer_id = ?1 AND status IN ('pending_payment', 'buyer_paid') AND created_at > ?2) AS n`,
    )
      .bind(user.id, t - DAY)
      .first<{ n: number }>()
    if ((recentClaims?.n ?? 0) >= maxClaims) {
      return fail(c, 429, 'claim_limit', `24 小时内最多领取/购买 ${maxClaims} 个邀请码`)
    }

    const claimed = await c.env.DB.prepare(
      'SELECT 1 FROM claims WHERE user_id = ? AND product_key = ? AND void_at IS NULL LIMIT 1',
    )
      .bind(user.id, key)
      .first()
    if (claimed) return fail(c, 409, 'already_claimed', `你已经领过 ${product.name} 的邀请码了`)

    const origin = new URL(c.req.url).origin
    const existingOrder = await c.env.DB.prepare(
      `SELECT o.*, p.name AS product, u.username AS sharer_username, u.avatar_url AS sharer_avatar
         FROM paid_orders o JOIN products p ON p.key = o.product_key JOIN users u ON u.id = o.sharer_id
        WHERE o.buyer_id = ? AND o.product_key = ? AND o.status IN ('pending_payment', 'buyer_paid')
        ORDER BY o.created_at DESC LIMIT 1`,
    )
      .bind(user.id, key)
      .first<{ id: string; product_key: string; product: string; price_cents: number; payment_info: string }>()
    if (existingOrder) return c.json({ order: sanitizePaidOrder(existingOrder, origin, c.env.LDC_BASE), reused: true })

    const orderId = crypto.randomUUID()
    const expiresAt = t + PAID_ORDER_TTL_MS
    const inserted = await c.env.DB.prepare(
      `INSERT INTO paid_orders
         (id, product_key, code_id, sharer_id, buyer_id, price_cents, payment_info, status, expires_at, created_at, updated_at)
       SELECT ?1, c.product_key, c.id, c.sharer_id, ?2,
              COALESCE(NULLIF(c.price_cents, 0), p.paid_price_cents),
              c.payment_info, 'pending_payment', ?4, ?3, ?3
         FROM codes c
         JOIN products p ON p.key = c.product_key
        WHERE c.product_key = ?5 AND c.status = 'available' AND c.sharer_id <> ?2 AND p.active = 1
          AND c.payment_info IS NOT NULL AND c.payment_info <> ''
          AND (c.expires_at IS NULL OR c.expires_at > ?3)
          AND NOT EXISTS (SELECT 1 FROM claims y WHERE y.user_id = ?2 AND y.product_key = ?5 AND y.void_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM paid_orders e WHERE e.buyer_id = ?2 AND e.product_key = ?5 AND e.status IN ('pending_payment', 'buyer_paid'))
          AND (c.max_uses - (SELECT COUNT(*) FROM claims x WHERE x.code_id = c.id))
              - (SELECT COUNT(*) FROM paid_orders po WHERE po.code_id = c.id AND po.status IN ('pending_payment', 'buyer_paid')) > 0
        ORDER BY COALESCE(NULLIF(c.price_cents, 0), p.paid_price_cents) ASC,
                 CASE WHEN c.expires_at IS NOT NULL THEN c.expires_at ELSE 9223372036854775807 END,
                 random()
        LIMIT 1`,
    )
      .bind(orderId, user.id, t, expiresAt, key)
      .run()
    if (!inserted.meta.changes) {
      return fail(c, 409, 'no_codes', '暂时没有可购买的付费邀请码，稍后再来看看')
    }

    const order = await c.env.DB.prepare(
      `SELECT o.*, p.name AS product, u.username AS sharer_username, u.avatar_url AS sharer_avatar
         FROM paid_orders o JOIN products p ON p.key = o.product_key JOIN users u ON u.id = o.sharer_id
        WHERE o.id = ?`,
    )
      .bind(orderId)
      .first<{ id: string; product_key: string; product: string; price_cents: number; payment_info: string }>()
    return c.json({ order: order ? sanitizePaidOrder(order, origin, c.env.LDC_BASE) : null, reused: false }, 201)
  })

  app.get('/my/paid-orders', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const t = now()

    const [asBuyer, asSharer] = await Promise.all([
      c.env.DB.prepare(
        `SELECT o.id, o.product_key, p.name AS product, o.price_cents, o.payment_info, o.buyer_note,
                CASE WHEN o.status = 'pending_payment' AND o.expires_at < ?2 THEN 'canceled' ELSE o.status END AS status,
                o.expires_at, o.paid_at, o.completed_at, o.created_at,
                u.username AS sharer_username, u.avatar_url AS sharer_avatar,
                CASE WHEN o.status = 'completed' THEN x.code ELSE NULL END AS code
           FROM paid_orders o
           JOIN products p ON p.key = o.product_key
           JOIN users u ON u.id = o.sharer_id
           LEFT JOIN claims x ON x.id = o.claim_id
          WHERE o.buyer_id = ?1
          ORDER BY o.created_at DESC
          LIMIT 50`,
      )
        .bind(user.id, t)
        .all(),
      c.env.DB.prepare(
        `SELECT o.id, o.product_key, p.name AS product, o.price_cents, o.payment_info, o.buyer_note,
                CASE WHEN o.status = 'pending_payment' AND o.expires_at < ?2 THEN 'canceled' ELSE o.status END AS status,
                o.expires_at, o.paid_at, o.completed_at, o.created_at,
                u.username AS buyer_username, u.avatar_url AS buyer_avatar
           FROM paid_orders o
           JOIN products p ON p.key = o.product_key
           JOIN users u ON u.id = o.buyer_id
          WHERE o.sharer_id = ?1
          ORDER BY CASE WHEN o.status = 'buyer_paid' THEN 0 ELSE 1 END, o.created_at DESC
          LIMIT 50`,
      )
        .bind(user.id, t)
        .all(),
    ])
    const origin = new URL(c.req.url).origin
    return c.json({
      as_buyer: asBuyer.results.map((r) => sanitizePaidOrder(r as { id: string; product_key: string; product: string; price_cents: number; payment_info: string }, origin, c.env.LDC_BASE)),
      as_sharer: asSharer.results.map((r) => sanitizePaidOrder(r as { id: string; product_key: string; product: string; price_cents: number; payment_info: string }, origin, c.env.LDC_BASE)),
    })
  })

  app.post('/paid-orders/:id/mark-paid', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const id = c.req.param('id')
    const body = await c.req.json<{ buyer_note?: unknown }>().catch(() => null)
    const buyerNote = typeof body?.buyer_note === 'string' && body.buyer_note.trim() ? body.buyer_note.trim().slice(0, 200) : null
    const t = now()
    const order = await c.env.DB.prepare(
      `SELECT o.id, o.sharer_id, o.price_cents, o.status, o.expires_at, p.name AS product_name
         FROM paid_orders o JOIN products p ON p.key = o.product_key
        WHERE o.id = ? AND o.buyer_id = ?`,
    )
      .bind(id, user.id)
      .first<{ id: string; sharer_id: number; price_cents: number; status: string; expires_at: number; product_name: string }>()
    if (!order) return fail(c, 404, 'not_found', '没有找到这笔直付订单')
    if (order.status !== 'pending_payment') return fail(c, 409, 'bad_status', '订单状态已变更，无法标记付款')
    if (order.expires_at < t) {
      await c.env.DB.prepare("UPDATE paid_orders SET status = 'canceled', updated_at = ? WHERE id = ?").bind(t, id).run()
      return fail(c, 409, 'order_expired', '锁码已超时取消，请重新发起购买')
    }
    await c.env.DB.prepare(
      "UPDATE paid_orders SET status = 'buyer_paid', buyer_note = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status = 'pending_payment'",
    )
      .bind(buyerNote, t, t, id)
      .run()

    const ldcAmt = (order.price_cents / 100).toFixed(2).replace(/\.?0+$/, '')
    const msg = `【付费直付待确认收款】用户 ${user.username} 已按你的收款信息直接支付 ${ldcAmt} LDC 购买「${order.product_name}」邀请码。${buyerNote ? `\n付款备注：${buyerNote}` : ''}\n请核实收款后前往「我的 → 付费直付订单」点击「确认收款并放码」。`
    await c.env.DB.prepare("INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type) VALUES (?, ?, ?, ?, ?, 'order_event')")
      .bind(crypto.randomUUID(), user.id, order.sharer_id, msg.slice(0, 1000), t)
      .run()
      .catch(() => {})
    dispatchUserNotify(c.env.DB, order.sharer_id, `待确认直付款：${order.product_name}`, msg, waitUntilOf(c))
    return c.json({ ok: true })
  })

  app.post('/paid-orders/:id/confirm', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const id = c.req.param('id')
    const t = now()
    const order = await c.env.DB.prepare(
      `SELECT o.id, o.product_key, o.code_id, o.buyer_id, o.price_cents, o.status, o.expires_at, c.code, p.name AS product_name
         FROM paid_orders o
         JOIN codes c ON c.id = o.code_id
         JOIN products p ON p.key = o.product_key
        WHERE o.id = ? AND o.sharer_id = ?`,
    )
      .bind(id, user.id)
      .first<{
        id: string
        product_key: string
        code_id: string
        buyer_id: number
        price_cents: number
        status: string
        expires_at: number
        code: string | null
        product_name: string
      }>()
    if (!order) return fail(c, 404, 'not_found', '没有找到这笔直付订单')
    if (order.status !== 'buyer_paid' && order.status !== 'pending_payment') {
      return fail(c, 409, 'bad_status', '这笔订单已完成或已关闭')
    }
    if (order.status === 'pending_payment' && order.expires_at < t) {
      await c.env.DB.prepare("UPDATE paid_orders SET status = 'canceled', updated_at = ? WHERE id = ? AND status = 'pending_payment'")
        .bind(t, id)
        .run()
      return fail(c, 409, 'order_expired', '这笔待付款订单已超时释放，无法确认放码')
    }
    if (!order.code) return fail(c, 409, 'code_gone', '邀请码已被撤下，无法放码')

    const claimId = crypto.randomUUID()
    const lock = await c.env.DB.prepare(
      `UPDATE paid_orders SET status = 'completed', completed_at = ?1, updated_at = ?1
        WHERE id = ?2 AND (status = 'buyer_paid' OR (status = 'pending_payment' AND expires_at >= ?1))`,
    )
      .bind(t, id)
      .run()
    if (!lock.meta.changes) return fail(c, 409, 'already_completed', '订单已被处理或已超时')

    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          'INSERT INTO claims (id, code_id, product_key, sharer_id, user_id, code, claimed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).bind(claimId, order.code_id, order.product_key, user.id, order.buyer_id, order.code, t),
        c.env.DB.prepare('UPDATE paid_orders SET claim_id = ?, updated_at = ? WHERE id = ?').bind(claimId, t, id),
        c.env.DB.prepare(
          `UPDATE codes SET status = 'claimed'
            WHERE id = ?1 AND status = 'available'
              AND (SELECT COUNT(*) FROM claims WHERE code_id = ?1) >= max_uses`,
        ).bind(order.code_id),
      ])
    } catch (err) {
      await c.env.DB.prepare('UPDATE paid_orders SET status = ?, completed_at = NULL, updated_at = ? WHERE id = ?')
        .bind(order.status, now(), id)
        .run()
        .catch(() => {})
      throw err
    }

    const msg = `【付费直付已放码】分享者 ${user.username} 已确认收到你的直付款，「${order.product_name}」邀请码已发放到你的「我的 → 我领到的 / 付费直付订单」中，请及时兑换。`
    await c.env.DB.prepare("INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type) VALUES (?, ?, ?, ?, ?, 'order_event')")
      .bind(crypto.randomUUID(), user.id, order.buyer_id, msg.slice(0, 1000), t)
      .run()
      .catch(() => {})
    dispatchUserNotify(c.env.DB, order.buyer_id, `直付已放码：${order.product_name}`, msg, waitUntilOf(c))
    return c.json({ ok: true, claim_id: claimId })
  })

  app.post('/paid-orders/:id/cancel', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const id = c.req.param('id')
    const r = await c.env.DB.prepare(
      "UPDATE paid_orders SET status = 'canceled', updated_at = ? WHERE id = ? AND buyer_id = ? AND status = 'pending_payment'",
    )
      .bind(now(), id, user.id)
      .run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这笔待付款订单，或已标记付款无法直接取消')
    return c.json({ ok: true })
  })

  app.post('/paid-orders/:id/dispute', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const id = c.req.param('id')
    const body = await c.req.json<{ reason?: unknown }>().catch(() => null)
    const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 400) : '直付收款状态存在争议，请求管理员介入核实'
    const t = now()
    const order = await c.env.DB.prepare(
      `SELECT o.id, o.product_key, o.sharer_id, o.buyer_id, o.price_cents, o.status, p.name AS product_name
         FROM paid_orders o JOIN products p ON p.key = o.product_key
        WHERE o.id = ? AND (o.sharer_id = ? OR o.buyer_id = ?)`,
    )
      .bind(id, user.id, user.id)
      .first<{ id: string; product_key: string; sharer_id: number; buyer_id: number; price_cents: number; status: string; product_name: string }>()
    if (!order) return fail(c, 404, 'not_found', '没有找到这笔直付订单')
    if (order.status !== 'buyer_paid') return fail(c, 409, 'bad_status', '只有「买家已付款待确认」的订单可发起争议')

    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE paid_orders SET status = 'disputed', updated_at = ? WHERE id = ?").bind(t, id),
      c.env.DB.prepare(
        `INSERT INTO tickets (id, kind, category, user_id, product_key, ref_hash, content, payload, status, created_at)
         VALUES (?, 'feedback', 'paid_dispute', ?, ?, ?, ?, ?, 'open', ?)`,
      ).bind(
        crypto.randomUUID(),
        user.id,
        order.product_key,
        order.id,
        `【付费直付订单争议】产品「${order.product_name}」订单 ${order.id}（${(order.price_cents / 100).toFixed(2)} LDC）：${reason}`,
        JSON.stringify({ order_id: order.id, sharer_id: order.sharer_id, buyer_id: order.buyer_id }),
        t,
      ),
    ])
    const peerId = user.id === order.sharer_id ? order.buyer_id : order.sharer_id
    const msg = `【付费直付订单争议】关于「${order.product_name}」的直付订单，对方已发起核实申诉：${reason}。管理员已收到工单，请保留付款凭证。`
    await c.env.DB.prepare("INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type) VALUES (?, ?, ?, ?, ?, 'order_event')")
      .bind(crypto.randomUUID(), user.id, peerId, msg.slice(0, 1000), t)
      .run()
      .catch(() => {})
    return c.json({ ok: true })
  })

  // ---------- 9. 管理员预设快捷回复套话（自动存储于 settings） ----------

  const DEFAULT_REPLY_PRESETS = [
    '请直接通过站内私信回复补充报错截图或具体错误提示，以便管理员核实处理。',
    '已核实该邀请码确已失效，已为你撤下并退还本次领取资格，可以重新领取。',
    '已核实该邀请码仍可正常使用，请检查注册地区、网络环境或输入格式后重试。',
    '已向分享者核实情况，目前正在处理中，请耐心等待后续通知。',
  ]

  admin.get('/reply-presets', async (c) => {
    const row = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_reply_presets'").first<{ value: string }>()
    if (!row?.value) return c.json({ presets: DEFAULT_REPLY_PRESETS })
    try {
      const arr = JSON.parse(row.value)
      if (Array.isArray(arr)) {
        return c.json({ presets: arr.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) })
      }
    } catch {
      /* ignore */
    }
    return c.json({ presets: DEFAULT_REPLY_PRESETS })
  })

  admin.put('/reply-presets', async (c) => {
    const body = await c.req.json<{ presets?: unknown }>().catch(() => null)
    if (!Array.isArray(body?.presets)) return fail(c, 400, 'bad_presets', '预设套话需要是字符串数组')
    const cleaned = [...new Set(
      body.presets
        .filter((x): x is string => typeof x === 'string')
        .map((s) => s.trim().slice(0, 300))
        .filter(Boolean),
    )].slice(0, 30)
    await c.env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('admin_reply_presets', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
      .bind(JSON.stringify(cleaned))
      .run()
    return c.json({ presets: cleaned })
  })

  // ---------- 10. 公告/更新日志用户查看情况追踪 ----------

  app.post('/changelogs/:id/view', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const id = c.req.param('id').trim().slice(0, 80)
    if (!id) return fail(c, 400, 'bad_id', '公告编号无效')
    const isBuiltin = BUILTIN_CHANGELOGS.some((b) => b.id === id)
    if (!isBuiltin) {
      const exists = await c.env.DB.prepare('SELECT 1 FROM changelogs WHERE id = ? LIMIT 1').bind(id).first()
      if (!exists) return fail(c, 404, 'not_found', '公告或更新日志不存在')
    }
    await c.env.DB.prepare('INSERT OR IGNORE INTO changelog_views (changelog_id, user_id, viewed_at) VALUES (?, ?, ?)')
      .bind(id, user.id, now())
      .run()
      .catch(() => {})
    return c.json({ ok: true })
  })

  admin.get('/changelogs/:id/views', async (c) => {
    const id = c.req.param('id').trim().slice(0, 80)
    const [totalRow, viewedCountRow, viewedRes, unviewedRes] = await Promise.all([
      c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>(),
      c.env.DB.prepare('SELECT COUNT(*) AS n FROM changelog_views WHERE changelog_id = ?').bind(id).first<{ n: number }>(),
      c.env.DB.prepare(
        `SELECT u.id, u.username, u.avatar_url, v.viewed_at
           FROM changelog_views v JOIN users u ON u.id = v.user_id
          WHERE v.changelog_id = ?
          ORDER BY v.viewed_at DESC
          LIMIT 300`,
      )
        .bind(id)
        .all<{ id: number; username: string; avatar_url: string | null; viewed_at: number }>(),
      c.env.DB.prepare(
        `SELECT u.id, u.username, u.avatar_url, u.created_at
           FROM users u
          WHERE NOT EXISTS (SELECT 1 FROM changelog_views v WHERE v.changelog_id = ? AND v.user_id = u.id)
          ORDER BY u.id DESC
          LIMIT 300`,
      )
        .bind(id)
        .all<{ id: number; username: string; avatar_url: string | null; created_at: number }>(),
    ])
    const totalUsers = totalRow?.n ?? 0
    const viewedCount = viewedCountRow?.n ?? 0
    return c.json({
      changelog_id: id,
      total_users: totalUsers,
      viewed_count: viewedCount,
      unviewed_count: Math.max(0, totalUsers - viewedCount),
      viewed_users: viewedRes.results,
      unviewed_users: unviewedRes.results,
    })
  })
}
