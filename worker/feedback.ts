import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppEnv } from './index'
import { pageOf, paged } from './paging'

export function mountFeedback(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  app.post('/feedback', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'body_too_large', message: '反馈请求不能超过 16 KiB' }, 413) }), async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required', message: '登录后才能提交反馈' }, 401)
    const b = await c.req.json<{ kind?: unknown; title?: unknown; content?: unknown }>().catch(() => null)
    if (b?.kind !== 'bug' && b?.kind !== 'suggestion') return c.json({ error: 'bad_kind', message: '请选择错误报告或问题建议' }, 400)
    const title = typeof b.title === 'string' ? b.title.trim() : ''
    const content = typeof b.content === 'string' ? b.content.trim() : ''
    if (!title || title.length > 100) return c.json({ error: 'bad_title', message: '标题需要 1–100 个字' }, 400)
    if (content.length < 10 || content.length > 2000) return c.json({ error: 'bad_content', message: '详细说明需要 10–2000 个字' }, 400)
    const id = crypto.randomUUID()
    const t = Date.now()
    const r = await c.env.DB.prepare(
      `INSERT INTO site_feedback (id, user_id, kind, title, content, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE (SELECT COUNT(*) FROM site_feedback WHERE user_id = ?2 AND created_at > ?6 - 86400000) < 5`,
    ).bind(id, user.id, b.kind, title, content, t).run()
    if (!r.meta.changes) return c.json({ error: 'too_many_feedback', message: '每 24 小时最多提交 5 条反馈，请稍后再试' }, 429)
    return c.json({ id }, 201)
  })

  admin.get('/feedback', async (c) => {
    const page = pageOf(c.req)
    const status = c.req.query('status') ?? 'open'
    if (!['open', 'resolved', 'all'].includes(status)) return c.json({ error: 'bad_status', message: '反馈状态不对' }, 400)
    const { results } = await c.env.DB.prepare(
      `SELECT f.*, u.username FROM site_feedback f JOIN users u ON u.id = f.user_id
        WHERE (?1 = 'all' OR f.status = ?1)
        ORDER BY f.created_at DESC, f.id DESC LIMIT ?2 OFFSET ?3`,
    ).bind(status, page.limit + 1, page.offset).all()
    const { rows, has_more, next_offset } = paged(results, page)
    return c.json({ feedback: rows, has_more, next_offset })
  })

  admin.post('/feedback/:id/resolve', async (c) => {
    const r = await c.env.DB.prepare("UPDATE site_feedback SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
      .bind(Date.now(), c.req.param('id')).run()
    if (!r.meta.changes) return c.json({ error: 'not_open', message: '反馈不存在或已处理' }, 404)
    return c.json({ ok: true })
  })
}
