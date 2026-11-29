// DO Exchange 邀请码报告问题界面的疑难解答（支持产品级 QA 与全站通用 QA，由管理员配置）
import type { Hono } from 'hono'
import type { AppEnv } from './index'

type FaqRow = {
  id: string
  product_key: string | null
  product_name: string | null
  question: string
  answer: string
  sort_order: number
  active: number
  created_by: number | null
  created_at: number
  updated_at: number
}

function normKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function mountFaq(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // 公开读取：返回本产品 QA + 全站通用 QA
  app.get('/faqs', async (c) => {
    const rawKey = (c.req.query('product_key') ?? '').trim()
    const rawName = (c.req.query('product') ?? '').trim()
    const pKey = rawKey ? normKey(rawKey) : rawName ? normKey(rawName) : ''

    const siteRes = await c.env.DB.prepare(
      `SELECT id, product_key, product_name, question, answer, sort_order, active, created_at, updated_at
       FROM product_faqs
       WHERE product_key IS NULL AND active = 1
       ORDER BY sort_order ASC, created_at DESC`,
    ).all<FaqRow>()

    let productFaqs: FaqRow[] = []
    if (pKey) {
      const prodRes = await c.env.DB.prepare(
        `SELECT id, product_key, product_name, question, answer, sort_order, active, created_at, updated_at
         FROM product_faqs
         WHERE product_key = ? AND active = 1
         ORDER BY sort_order ASC, created_at DESC`,
      )
        .bind(pKey)
        .all<FaqRow>()
      productFaqs = prodRes.results ?? []
    }

    return c.json({
      product_key: pKey || null,
      product_faqs: productFaqs,
      site_faqs: siteRes.results ?? [],
    })
  })

  // 管理员：查看全部 QA（包含停用的），以及现有邀请码产品列表方便选择
  admin.get('/faqs', async (c) => {
    const [faqsRes, prodsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, product_key, product_name, question, answer, sort_order, active, created_by, created_at, updated_at
         FROM product_faqs
         ORDER BY CASE WHEN product_key IS NULL THEN 0 ELSE 1 END ASC, product_key ASC, sort_order ASC, created_at DESC`,
      ).all<FaqRow>(),
      c.env.DB.prepare('SELECT key, name FROM products ORDER BY name ASC').all<{ key: string; name: string }>(),
    ])
    return c.json({
      faqs: faqsRes.results ?? [],
      products: prodsRes.results ?? [],
    })
  })

  // 管理员：新增一条 Q&A
  admin.post('/faqs', async (c) => {
    const u = c.get('user')!
    const body = await c.req
      .json<{
        product_key?: string | null
        product_name?: string | null
        question?: string
        answer?: string
        sort_order?: number
        active?: boolean
      }>()
      .catch(() => null)
    const question = (body?.question ?? '').trim()
    const answer = (body?.answer ?? '').trim()
    if (!question || question.length > 300) {
      return c.json({ error: 'invalid_question', message: '问题不能为空且不超过 300 字' }, 400)
    }
    if (!answer || answer.length > 2000) {
      return c.json({ error: 'invalid_answer', message: '解答不能为空且不超过 2000 字' }, 400)
    }

    const rawPKey = (body?.product_key ?? '').trim()
    const pKey = rawPKey ? normKey(rawPKey) : null
    let pName = pKey ? (body?.product_name ?? '').trim() || rawPKey : null
    if (pKey && !body?.product_name) {
      const p = await c.env.DB.prepare('SELECT name FROM products WHERE key = ?').bind(pKey).first<{ name: string }>()
      if (p) pName = p.name
    }

    const sortOrder = Number.isFinite(Number(body?.sort_order)) ? Math.round(Number(body?.sort_order)) : 0
    const active = body?.active === false ? 0 : 1
    const id = crypto.randomUUID()
    const ts = Date.now()

    await c.env.DB.prepare(
      `INSERT INTO product_faqs (id, product_key, product_name, question, answer, sort_order, active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, pKey, pName, question, answer, sortOrder, active, u.id, ts, ts)
      .run()

    return c.json({
      faq: {
        id,
        product_key: pKey,
        product_name: pName,
        question,
        answer,
        sort_order: sortOrder,
        active,
        created_by: u.id,
        created_at: ts,
        updated_at: ts,
      },
    })
  })

  // 管理员：编辑 Q&A
  admin.patch('/faqs/:id', async (c) => {
    const id = c.req.param('id')
    const existing = await c.env.DB.prepare('SELECT * FROM product_faqs WHERE id = ?').bind(id).first<FaqRow>()
    if (!existing) return c.json({ error: 'not_found', message: '这条疑难解答不存在' }, 404)

    const body = await c.req
      .json<{
        product_key?: string | null
        product_name?: string | null
        question?: string
        answer?: string
        sort_order?: number
        active?: boolean
      }>()
      .catch(() => null)

    const question = body?.question !== undefined ? body.question.trim() : existing.question
    const answer = body?.answer !== undefined ? body.answer.trim() : existing.answer
    if (!question || question.length > 300) {
      return c.json({ error: 'invalid_question', message: '问题不能为空且不超过 300 字' }, 400)
    }
    if (!answer || answer.length > 2000) {
      return c.json({ error: 'invalid_answer', message: '解答不能为空且不超过 2000 字' }, 400)
    }

    let pKey = existing.product_key
    let pName = existing.product_name
    if (body?.product_key !== undefined) {
      const raw = (body.product_key ?? '').trim()
      pKey = raw ? normKey(raw) : null
      pName = pKey ? (body?.product_name ?? '').trim() || raw : null
      if (pKey && !body?.product_name) {
        const p = await c.env.DB.prepare('SELECT name FROM products WHERE key = ?').bind(pKey).first<{ name: string }>()
        if (p) pName = p.name
      }
    }

    const sortOrder = body?.sort_order !== undefined && Number.isFinite(Number(body.sort_order))
      ? Math.round(Number(body.sort_order))
      : existing.sort_order
    const active = body?.active !== undefined ? (body.active ? 1 : 0) : existing.active
    const ts = Date.now()

    await c.env.DB.prepare(
      `UPDATE product_faqs
       SET product_key = ?, product_name = ?, question = ?, answer = ?, sort_order = ?, active = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(pKey, pName, question, answer, sortOrder, active, ts, id)
      .run()

    return c.json({ ok: true })
  })

  // 管理员：删除 Q&A
  admin.delete('/faqs/:id', async (c) => {
    const id = c.req.param('id')
    const r = await c.env.DB.prepare('DELETE FROM product_faqs WHERE id = ?').bind(id).run()
    if (!r.meta.changes) return c.json({ error: 'not_found', message: '这条疑难解答不存在' }, 404)
    return c.json({ ok: true })
  })
}
