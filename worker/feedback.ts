import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppEnv } from './index'
import { pageOf, paged } from './paging'

export function mountFeedback(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  app.post('/feedback', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'body_too_large', message: '反馈请求不能超过 16 KiB' }, 413) }), async (c) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required', message: '登录后才能提交反馈' }, 401)
    const b = await c.req.json<{ kind?: unknown; category?: unknown; title?: unknown; content?: unknown }>().catch(() => null)
    // 兼容只传 category 的新版网站反馈表单：category=bug 视为错误报告，其余都算问题建议；标题取正文开头
    if (b && b.kind === undefined && typeof b.category === 'string') b.kind = b.category === 'bug' ? 'bug' : 'suggestion'
    if (b && b.title === undefined && typeof b.content === 'string') b.title = b.content.trim().slice(0, 40)
    if (b?.kind !== 'bug' && b?.kind !== 'suggestion') return c.json({ error: 'bad_kind', message: '请选择错误报告或问题建议' }, 400)
    const title = typeof b.title === 'string' ? b.title.trim() : ''
    const content = typeof b.content === 'string' ? b.content.trim() : ''
    if (!title || title.length > 100) return c.json({ error: 'bad_title', message: '标题需要 1–100 个字' }, 400)
    if (content.length < 10 || content.length > 2000) return c.json({ error: 'bad_content', message: '详细说明需要 10–2000 个字' }, 400)
    const id = crypto.randomUUID()
    const t = Date.now()
    const r = await c.env.DB.prepare(
      `INSERT INTO site_feedback (id, user_id, kind, title, category, content, created_at)
       SELECT ?1, ?2, ?3, ?4, ?7, ?5, ?6
        WHERE (SELECT COUNT(*) FROM site_feedback WHERE user_id = ?2 AND created_at > ?6 - 86400000) < 5`,
    ).bind(id, user.id, b.kind, title, content, t, typeof b.category === 'string' && b.category.trim() ? b.category.trim().slice(0, 40) : b.kind).run()
    if (!r.meta.changes) return c.json({ error: 'too_many_feedback', message: '每 24 小时最多提交 5 条反馈，请稍后再试' }, 429)
    return c.json({ id }, 201)
  })

  admin.get('/feedback', async (c) => {
    const page = pageOf(c.req)
    const status = c.req.query('status') ?? 'open'
    if (!['open', 'resolved', 'all'].includes(status)) return c.json({ error: 'bad_status', message: '反馈状态不对' }, 400)
    const { results } = await c.env.DB.prepare(
      `SELECT f.*, u.username, u.avatar_url, rb.username AS resolved_by_username FROM site_feedback f JOIN users u ON u.id = f.user_id
        LEFT JOIN users rb ON rb.id = f.resolved_by
        WHERE (?1 = 'all' OR f.status = ?1)
        ORDER BY f.created_at DESC, f.id DESC LIMIT ?2 OFFSET ?3`,
    ).bind(status, page.limit + 1, page.offset).all()
    const { rows, has_more, next_offset } = paged(results, page)
    return c.json({ feedback: rows, has_more, next_offset })
  })
}
