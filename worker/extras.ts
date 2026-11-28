// 二次分享申诉、用户详情与管理员站内私信（含用户反馈回复）、网站反馈、更新日志与全站公告。
import type { Context, Hono } from 'hono'
import type { AppEnv } from './index'
import { applyFormatPrefix, checkAgainstFormat, looksLikeUrl, storedFormat } from './code-format'
import { BUILTIN_CHANGELOGS, type ChangelogKind } from './changelog-data'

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
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    const h = u.hostname.toLowerCase()
    if (
      h === 'localhost' ||
      h === '0.0.0.0' ||
      h === '::1' ||
      h === '[::1]' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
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
        signal: AbortSignal.timeout(5000),
      })
      results.push({ channel, ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` })
    } catch (e) {
      results.push({ channel, ok: false, error: e instanceof Error ? e.message : '请求失败' })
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
      }>()
      .catch(() => null)
    const productKey = typeof body?.product_key === 'string' ? body.product_key.trim() : ''
    const rawCode = typeof body?.code === 'string' ? body.code.trim() : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (!productKey) return fail(c, 400, 'bad_product', '缺少产品')
    if (!rawCode) return fail(c, 400, 'no_codes', '请填写要申诉的邀请码')
    if (!reason || reason.length > 500) return fail(c, 400, 'bad_reason', '请写明申诉理由（1 到 500 字）')

    const product = await c.env.DB.prepare(
      'SELECT key, name, mode, max_uses, code_format, expiry_mode FROM products WHERE key = ? AND active = 1',
    )
      .bind(productKey)
      .first<{
        key: string
        name: string
        mode: 'single' | 'multi'
        max_uses: number
        code_format: string | null
        expiry_mode: 'none' | 'optional' | 'required'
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
      const rawExp = body?.expires_at
      if (rawExp === undefined || rawExp === null || rawExp === '') {
        if (product.expiry_mode === 'required') {
          return fail(c, 400, 'expires_at_required', `${product.name} 要求填写邀请码有效期`)
        }
      } else {
        const n = typeof rawExp === 'string' ? Number(rawExp) : rawExp
        if (typeof n !== 'number' || !Number.isInteger(n) || n <= t || n > t + 365 * 5 * DAY) {
          return fail(c, 400, 'bad_expires_at', '有效期必须是未来的有效时间')
        }
        expiresAt = n
      }
    }

    const hash = await codeHash(code)
    const pending = await c.env.DB.prepare(
      "SELECT 1 FROM reshare_appeals WHERE user_id = ? AND product_key = ? AND code_hash = ? AND status = 'pending'",
    )
      .bind(user.id, product.key, hash)
      .first()
    if (pending) return fail(c, 409, 'appeal_exists', '这个码已经提交过申诉，请等待管理员处理')
    const pendingTotal = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM reshare_appeals WHERE user_id = ? AND status = 'pending'",
    )
      .bind(user.id)
      .first<{ n: number }>()
    if ((pendingTotal?.n ?? 0) >= 5) {
      return fail(c, 429, 'too_many_appeals', '你最多同时有 5 条待处理的申诉，请等管理员处理后再提交')
    }

    const id = crypto.randomUUID()
    const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null
    await c.env.DB.prepare(
      `INSERT INTO reshare_appeals (id, user_id, product_key, code, code_hash, uses, note, expires_at, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    )
      .bind(id, user.id, product.key, code, hash, uses, note, expiresAt, reason, t)
      .run()
    return c.json({ id })
  })

  app.get('/my/appeals', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.product_key, p.name AS product, a.code, a.uses, a.reason, a.status, a.admin_note, a.created_at, a.resolved_at
         FROM reshare_appeals a JOIN products p ON p.key = a.product_key
        WHERE a.user_id = ?
        ORDER BY a.created_at DESC
        LIMIT 100`,
    )
      .bind(user.id)
      .all()
    return c.json({ appeals: results })
  })

  admin.get('/appeals', async (c) => {
    const status = c.req.query('status') === 'all' ? 'all' : 'pending'
    const where = status === 'pending' ? "WHERE a.status = 'pending'" : ''
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.product_key, p.name AS product, p.mode, a.code, a.uses, a.note, a.expires_at,
              a.reason, a.status, a.admin_note, a.created_at, a.resolved_at,
              u.username, u.avatar_url,
              rb.username AS resolved_by_username
         FROM reshare_appeals a
         JOIN products p ON p.key = a.product_key
         JOIN users u ON u.id = a.user_id
         LEFT JOIN users rb ON rb.id = a.resolved_by
        ${where}
        ORDER BY a.created_at DESC
        LIMIT 200`,
    ).all()
    return c.json({ appeals: results })
  })

  admin.post('/appeals/:id/approve', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ admin_note?: unknown; notify_user?: unknown }>().catch(() => null)
    const adminNote = typeof body?.admin_note === 'string' && body.admin_note.trim() ? body.admin_note.trim().slice(0, 500) : null
    const notifyUser = body?.notify_user === true || (body?.notify_user !== false && Boolean(adminNote))
    const appeal = await c.env.DB.prepare(
      "SELECT * FROM reshare_appeals WHERE id = ? AND status = 'pending'",
    )
      .bind(id)
      .first<{
        id: string
        user_id: number
        product_key: string
        code: string
        code_hash: string
        uses: number
        note: string | null
        expires_at: number | null
      }>()
    if (!appeal) return fail(c, 404, 'not_found', '没有这条待处理的申诉')

    const t = now()
    if (appeal.expires_at !== null && appeal.expires_at <= t) {
      return fail(c, 409, 'appeal_expired', '这条申诉附带的邀请码有效期已过，无法重新放入号池')
    }
    // 先原子占用 pending 状态，防止并发双击重复入池
    const claimed = await c.env.DB.prepare(
      `UPDATE reshare_appeals SET status = 'approved', admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ? AND status = 'pending'`,
    )
      .bind(adminNote, t, c.get('user')!.id, id)
      .run()
    if (!claimed.meta.changes) return fail(c, 409, 'already_resolved', '这条申诉已被处理过')

    const newCodeId = crypto.randomUUID()
    // 清理旧的同码占用（已领记录在 claims 表中独立保存 code，不受影响），再重新放回号池
    await c.env.DB.batch([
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
    if (notifyUser) {
      const msg = `【二次分享申诉结果：已通过】\n你的邀请码已获准重新进入号池。${adminNote ? `\n管理员说明：${adminNote}` : ''}`
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, appeal.user_id, msg.slice(0, 1000), t)
        .run()
      dispatchUserNotify(c.env.DB, appeal.user_id, '二次分享申诉已通过', msg, waitUntilOf(c))
    }
    return c.json({ ok: true, code_id: newCodeId })
  })

  admin.post('/appeals/:id/reject', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ admin_note?: unknown; notify_user?: unknown }>().catch(() => null)
    const adminNote = typeof body?.admin_note === 'string' && body.admin_note.trim() ? body.admin_note.trim().slice(0, 500) : null
    const notifyUser = body?.notify_user === true || (body?.notify_user !== false && Boolean(adminNote))
    const appeal = await c.env.DB.prepare("SELECT user_id FROM reshare_appeals WHERE id = ? AND status = 'pending'")
      .bind(id)
      .first<{ user_id: number }>()
    if (!appeal) return fail(c, 404, 'not_found', '没有这条待处理的申诉')
    const t = now()
    const r = await c.env.DB.prepare(
      `UPDATE reshare_appeals SET status = 'rejected', admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ? AND status = 'pending'`,
    )
      .bind(adminNote, t, c.get('user')!.id, id)
      .run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这条待处理的申诉')
    if (notifyUser) {
      const msg = `【二次分享申诉结果：已驳回】${adminNote ? `\n管理员说明：${adminNote}` : '\n你的二次分享申诉未通过审核。'}`
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, appeal.user_id, msg.slice(0, 1000), t)
        .run()
      dispatchUserNotify(c.env.DB, appeal.user_id, '二次分享申诉已驳回', msg, waitUntilOf(c))
    }
    return c.json({ ok: true })
  })

  // ---------- 2. 用户详情与管理员站内私信 ----------

  app.get('/users/:username', async (c) => {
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

  admin.post('/messages', async (c) => {
    const body = await c.req.json<{ username?: unknown; content?: unknown }>().catch(() => null)
    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    if (!username) return fail(c, 400, 'bad_username', '请指定接收用户')
    if (!content || content.length > 1000) return fail(c, 400, 'bad_content', '私信内容需要 1 到 1000 字')
    const recipient = await c.env.DB.prepare('SELECT id, username FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1')
      .bind(username)
      .first<{ id: number; username: string }>()
    if (!recipient) return fail(c, 404, 'not_found', '没有找到这个用户')
    const id = crypto.randomUUID()
    await c.env.DB.prepare(
      `INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(id, c.get('user')!.id, recipient.id, content, now())
      .run()
    dispatchUserNotify(c.env.DB, recipient.id, '收到管理员站内私信', content, waitUntilOf(c))
    return c.json({ id, username: recipient.username })
  })

  app.get('/my/messages', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const unreadOnly = c.req.query('unread') === '1'
    const where = unreadOnly ? 'WHERE m.recipient_id = ? AND m.read_at IS NULL' : 'WHERE m.recipient_id = ?'
    const { results } = await c.env.DB.prepare(
      `SELECT m.id, m.content, m.created_at, m.read_at, m.reply_content, m.replied_at,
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
    const body = await c.req.json<{ reply_content?: unknown }>().catch(() => null)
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
    if (replyText) {
      await c.env.DB.prepare(
        'INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), c.get('user')!.id, orig.recipient_id, replyText, t)
        .run()
    }
    return c.json({ ok: true })
  })

  // ---------- 3. 网站反馈 ----------

  app.post('/feedback', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const body = await c.req.json<{ category?: unknown; kind?: unknown; title?: unknown; content?: unknown }>().catch(() => null)
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    if (!content || content.length > 1000) return fail(c, 400, 'bad_content', '反馈内容需要 1 到 1000 字')
    const rawCat = typeof body?.category === 'string' && body.category.trim() ? body.category : typeof body?.kind === 'string' ? body.kind : ''
    const cat = rawCat.trim() ? rawCat.trim().slice(0, 40) : 'general'
    const fbTitle = typeof body?.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 80) : content.slice(0, 40)
    const t = now()
    const recentFb = await c.env.DB.prepare(
      'SELECT COUNT(*) AS n FROM site_feedback WHERE user_id = ? AND created_at > ?',
    )
      .bind(user.id, t - DAY)
      .first<{ n: number }>()
    if ((recentFb?.n ?? 0) >= 10) {
      return fail(c, 429, 'too_many_feedback', '24 小时内最多提交 10 条网站反馈')
    }
    const id = crypto.randomUUID()
    await c.env.DB.prepare(
      `INSERT INTO site_feedback (id, user_id, kind, title, category, content, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    )
      .bind(id, user.id, cat === 'bug' ? 'bug' : 'suggestion', fbTitle, cat, content, t)
      .run()
    return c.json({ id })
  })

  admin.get('/feedback', async (c) => {
    const status = c.req.query('status') === 'all' ? 'all' : 'open'
    const where = status === 'open' ? "WHERE f.status = 'open'" : ''
    const { results } = await c.env.DB.prepare(
      `SELECT f.id, f.kind, f.title, f.category, f.content, f.status, f.admin_note, f.created_at, f.resolved_at,
              u.username, u.avatar_url,
              rb.username AS resolved_by_username
         FROM site_feedback f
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
    const body = await c.req.json<{ status?: unknown; admin_note?: unknown; notify_user?: unknown }>().catch(() => null)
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

    const fb = await c.env.DB.prepare('SELECT user_id, content, status FROM site_feedback WHERE id = ?')
      .bind(id)
      .first<{ user_id: number; content: string; status: string }>()
    if (!fb) return fail(c, 404, 'not_found', '没有找到这条网站反馈')
    if (fb.status === nextStatus) return fail(c, 404, 'not_open', '反馈不存在或已处理')

    const t = now()
    await c.env.DB.prepare(
      `UPDATE site_feedback SET status = ?, admin_note = ?, resolved_at = ?, resolved_by = ?
        WHERE id = ?`,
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
    return c.json({ ok: true, status: nextStatus, notified: notifyUser })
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
         FROM site_feedback
        WHERE user_id = ?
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
            tg_bot_token: row.tg_bot_token ?? '',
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
    const tgToken = typeof body?.tg_bot_token === 'string' ? body.tg_bot_token.trim().slice(0, 200) : ''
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

  app.post('/my/notify-settings/test', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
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
      '邀请码交换 · 测试通知',
      `你好 ${user.username}，这是一条来自邀请码交换平台的测试推送。`,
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
}
