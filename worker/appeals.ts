// 申诉：用户附截图说明问题（接力接不上、押金没退……），管理员查看后通过（可原路退押金）或驳回。
// 截图存在 appeal_images，管理员一处理完（通过或驳回）就删掉，只留文字和处理结果。
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppEnv, Env } from './index'
import { pageOf, paged } from './paging'

export const APPEAL_KINDS = ['relay', 'deposit', 'claim', 'other'] as const
export const APPEAL_LIMITS = {
  minImages: 1,
  maxImages: 3,
  /** 单张解码后的大小上限（前端会先压缩到 300 KB 左右） */
  maxImageBytes: 400 * 1024,
  /** 每人同时最多几条待处理 */
  maxOpenPerUser: 3,
  /** 每人 24 小时最多提交几条 */
  maxPerDay: 5,
  /** 全站待处理截图总大小上限，超过就先不收新申诉 */
  maxPendingBytes: 100 * 1024 * 1024,
  minContent: 10,
  maxContent: 1000,
}
// 管理员通过时可以原路退的押金状态（和后台批量退押金一致；pending 没付钱、refunding 正在退、refunded 已退不能退）
const REFUNDABLE = ['paid', 'used', 'refund_due', 'refund_failed', 'forfeited']
const STALE_HANDLING_MS = 10 * 60_000

type Hooks = {
  refundDeposit: (env: Env, id: string, from: string[]) => Promise<{ ok: true } | { ok: false; error: string }>
  ldcConfigured: (env: Env) => boolean
}

const fail = (c: Context<AppEnv>, status: 400 | 401 | 404 | 409 | 413 | 429, error: string, message: string) => c.json({ error, message }, status)

/** 认图片：只收 data:image/jpeg|png|webp;base64，并核对文件头，不信前端给的类型 */
function parseImage(v: unknown): { mime: string; data: string; bytes: number } | string {
  if (typeof v !== 'string') return '截图格式不对'
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(v)
  if (!m) return '截图只支持 JPG、PNG、WebP'
  const data = m[2]
  const bytes = Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
  if (bytes > APPEAL_LIMITS.maxImageBytes) return `每张截图不能超过 ${APPEAL_LIMITS.maxImageBytes / 1024} KB`
  if (bytes < 100) return '截图太小，看不清'
  let head: string
  try {
    head = atob(data.slice(0, 16))
  } catch {
    return '截图格式不对'
  }
  const b = (i: number) => head.charCodeAt(i)
  const real =
    b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff
      ? 'image/jpeg'
      : b(0) === 0x89 && head.slice(1, 4) === 'PNG'
        ? 'image/png'
        : head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP'
          ? 'image/webp'
          : null
  if (!real) return '截图不是有效的图片'
  return { mime: real, data, bytes }
}

export function mountAppeals(app: Hono<AppEnv>, admin: Hono<AppEnv>, hooks: Hooks) {
  const limit = bodyLimit({
    maxSize: APPEAL_LIMITS.maxImages * Math.ceil((APPEAL_LIMITS.maxImageBytes * 4) / 3) + 16 * 1024,
    onError: (c) => c.json({ error: 'body_too_large', message: '截图太大了，请少放几张或截小一点' }, 413),
  })

  app.post('/appeals', limit, async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '登录后才能申诉')
    const b = await c.req.json<{ kind?: unknown; deposit_id?: unknown; content?: unknown; images?: unknown }>().catch(() => null)
    const kind = b?.kind
    if (typeof kind !== 'string' || !(APPEAL_KINDS as readonly string[]).includes(kind)) return fail(c, 400, 'bad_kind', '请选择申诉类型')
    const content = typeof b?.content === 'string' ? b.content.trim() : ''
    if (content.length < APPEAL_LIMITS.minContent || content.length > APPEAL_LIMITS.maxContent) {
      return fail(c, 400, 'bad_content', `情况说明需要 ${APPEAL_LIMITS.minContent}–${APPEAL_LIMITS.maxContent} 个字`)
    }
    const raw = Array.isArray(b?.images) ? b.images : []
    if (raw.length < APPEAL_LIMITS.minImages) return fail(c, 400, 'images_required', '请至少上传 1 张截图')
    if (raw.length > APPEAL_LIMITS.maxImages) return fail(c, 400, 'too_many_images', `最多上传 ${APPEAL_LIMITS.maxImages} 张截图`)
    const images: { mime: string; data: string; bytes: number }[] = []
    for (const v of raw) {
      const r = parseImage(v)
      if (typeof r === 'string') return fail(c, 400, 'bad_image', r)
      images.push(r)
    }
    const db = c.env.DB
    let depositId: string | null = null
    let productKey: string | null = null
    if (b?.deposit_id != null && b.deposit_id !== '') {
      if (typeof b.deposit_id !== 'string') return fail(c, 400, 'bad_deposit', '押金记录不对')
      const d = await db
        .prepare("SELECT id, product_key FROM relay_deposits WHERE id = ? AND user_id = ? AND status <> 'pending'")
        .bind(b.deposit_id, user.id)
        .first<{ id: string; product_key: string }>()
      if (!d) return fail(c, 404, 'no_deposit', '找不到这笔押金')
      const dup = await db
        .prepare("SELECT 1 FROM appeals WHERE deposit_id = ? AND status IN ('open', 'handling')")
        .bind(d.id)
        .first()
      if (dup) return fail(c, 409, 'appeal_exists', '这笔押金已经有一条申诉在处理了')
      depositId = d.id
      productKey = d.product_key
    }
    const pending = await db
      .prepare("SELECT COALESCE(SUM(i.bytes), 0) AS n FROM appeal_images i JOIN appeals a ON a.id = i.appeal_id WHERE a.status IN ('open', 'handling')")
      .first<{ n: number }>()
    const total = images.reduce((s, i) => s + i.bytes, 0)
    if ((pending?.n ?? 0) + total > APPEAL_LIMITS.maxPendingBytes) {
      return fail(c, 429, 'appeals_busy', '现在待处理的申诉太多了，请过一会儿再提交')
    }
    const id = crypto.randomUUID()
    const t = Date.now()
    // 次数限制和插入放在一条语句里，并发提交也不会超
    const r = await db
      .prepare(
        `INSERT INTO appeals (id, user_id, kind, deposit_id, product_key, content, image_count, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
          WHERE (SELECT COUNT(*) FROM appeals WHERE user_id = ?2 AND status IN ('open', 'handling')) < ?9
            AND (SELECT COUNT(*) FROM appeals WHERE user_id = ?2 AND created_at > ?8 - 86400000) < ?10
            AND (?4 IS NULL OR NOT EXISTS (SELECT 1 FROM appeals WHERE deposit_id = ?4 AND status IN ('open', 'handling')))`,
      )
      .bind(id, user.id, kind, depositId, productKey, content, images.length, t, APPEAL_LIMITS.maxOpenPerUser, APPEAL_LIMITS.maxPerDay)
      .run()
    if (!r.meta.changes) {
      // 同一笔押金并发提交：前面的检查都过了，插入时才发现已经有一条
      if (depositId && (await db.prepare("SELECT 1 FROM appeals WHERE deposit_id = ? AND status IN ('open', 'handling')").bind(depositId).first())) {
        return fail(c, 409, 'appeal_exists', '这笔押金已经有一条申诉在处理了')
      }
      return fail(c, 429, 'too_many_appeals', `同时最多 ${APPEAL_LIMITS.maxOpenPerUser} 条待处理申诉，24 小时最多提交 ${APPEAL_LIMITS.maxPerDay} 条`)
    }
    await db.batch(
      images.map((img) =>
        db
          .prepare('INSERT INTO appeal_images (id, appeal_id, mime, data, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), id, img.mime, img.data, img.bytes, t),
      ),
    )
    return c.json({ id }, 201)
  })

  // 我的申诉（不含截图）
  app.get('/appeals', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    c.header('cache-control', 'no-store')
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.kind, a.deposit_id, p.name AS product, d.amount_cents, a.content, a.status, a.resolution, a.refunded,
              a.image_count, a.created_at, a.handled_at
         FROM appeals a LEFT JOIN products p ON p.key = a.product_key LEFT JOIN relay_deposits d ON d.id = a.deposit_id
        WHERE a.user_id = ? ORDER BY a.created_at DESC LIMIT 50`,
    )
      .bind(user.id)
      .all()
    return c.json({ appeals: results.map((a) => ({ ...a, status: a.status === 'handling' ? 'open' : a.status })) })
  })

  // ---------- 管理员 ----------

  admin.get('/appeals', async (c) => {
    const page = pageOf(c.req)
    const status = c.req.query('status') ?? 'open'
    if (!['open', 'handled', 'all'].includes(status)) return fail(c, 400, 'bad_status', '申诉状态不对')
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.kind, a.deposit_id, a.content, a.status, a.resolution, a.refunded, a.refund_error, a.image_count,
              a.created_at, a.handled_at, u.username, u.linuxdo_id, h.username AS handled_by,
              p.name AS product, d.amount_cents, d.status AS deposit_status, d.trade_no, d.claim_id, d.paid_at, d.refunded_at,
              (SELECT json_group_array(i.id) FROM appeal_images i WHERE i.appeal_id = a.id) AS image_ids
         FROM appeals a JOIN users u ON u.id = a.user_id LEFT JOIN users h ON h.id = a.handled_by
         LEFT JOIN products p ON p.key = a.product_key LEFT JOIN relay_deposits d ON d.id = a.deposit_id
        WHERE (?1 = 'all' OR (?1 = 'open' AND a.status IN ('open', 'handling')) OR (?1 = 'handled' AND a.status IN ('approved', 'rejected')))
        ORDER BY a.created_at DESC, a.id DESC LIMIT ?2 OFFSET ?3`,
    )
      .bind(status, page.limit + 1, page.offset)
      .all<Record<string, unknown> & { image_ids: string }>()
    const { rows, has_more, next_offset } = paged(
      results.map((r) => ({ ...r, image_ids: JSON.parse(r.image_ids || '[]') as string[] })),
      page,
    )
    return c.json({ appeals: rows, has_more, next_offset })
  })

  admin.get('/appeals/:id/images/:img', async (c) => {
    const img = await c.env.DB.prepare('SELECT mime, data FROM appeal_images WHERE id = ? AND appeal_id = ?')
      .bind(c.req.param('img'), c.req.param('id'))
      .first<{ mime: string; data: string }>()
    if (!img) return c.body(null, 404)
    const bin = Uint8Array.from(atob(img.data), (ch) => ch.charCodeAt(0))
    return c.body(bin, 200, {
      'content-type': img.mime,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    })
  })

  admin.post('/appeals/:id/resolve', async (c) => {
    const b = await c.req.json<{ action?: unknown; resolution?: unknown; refund?: unknown }>().catch(() => null)
    const action = b?.action
    if (action !== 'approve' && action !== 'reject') return fail(c, 400, 'bad_action', '请选择通过或驳回')
    const resolution = typeof b?.resolution === 'string' ? b.resolution.trim() : ''
    if (resolution.length < 2 || resolution.length > 500) return fail(c, 400, 'bad_resolution', '处理说明需要 2–500 个字（用户会看到）')
    const refund = action === 'approve' && b?.refund === true
    const db = c.env.DB
    const id = c.req.param('id')
    const a = await db.prepare('SELECT id, deposit_id FROM appeals WHERE id = ?').bind(id).first<{ id: string; deposit_id: string | null }>()
    if (!a) return fail(c, 404, 'no_appeal', '申诉不存在')
    if (refund) {
      if (!a.deposit_id) return fail(c, 400, 'no_deposit', '这条申诉没有关联押金，不能退押金')
      if (!hooks.ldcConfigured(c.env)) return fail(c, 409, 'ldc_not_configured', '还没设置 LDC 商户凭证')
    }
    // 先占住，两个管理员同时点也只会处理（退款）一次。handled_at 先当占住的时间用；
    // 占住超过 10 分钟还没处理完（比如等 LDC 时进程被重启），当作没占住，可以重新处理
    const t0 = Date.now()
    const lock = await db
      .prepare(
        "UPDATE appeals SET status = 'handling', handled_at = ?1 WHERE id = ?2 AND (status = 'open' OR (status = 'handling' AND COALESCE(handled_at, 0) < ?1 - ?3))",
      )
      .bind(t0, id, STALE_HANDLING_MS)
      .run()
    if (!lock.meta.changes) return fail(c, 409, 'not_open', '这条申诉已经处理过了，或者正在处理')
    if (refund) {
      const r = await hooks.refundDeposit(c.env, a.deposit_id!, REFUNDABLE)
      // 上次占住后退款其实已经成功、只是没来得及记申诉结果：押金已是 refunded，就当这次退成了
      const already =
        !r.ok &&
        (await db.prepare("SELECT 1 FROM relay_deposits WHERE id = ? AND status = 'refunded'").bind(a.deposit_id).first()) !== null
      if (!r.ok && !already) {
        // 没退成：申诉回到待处理，截图留着，管理员可以再试或改成别的处理
        await db.prepare("UPDATE appeals SET status = 'open', refund_error = ?, handled_at = NULL WHERE id = ?").bind(r.error.slice(0, 300), id).run()
        return fail(c, 409, 'refund_failed', `押金没退成：${r.error}`)
      }
    }
    const me = c.get('user')!
    const t = Date.now()
    await db.batch([
      db
        .prepare(
          "UPDATE appeals SET status = ?, resolution = ?, refunded = ?, refund_error = NULL, handled_by = ?, handled_at = ? WHERE id = ? AND status = 'handling'",
        )
        .bind(action === 'approve' ? 'approved' : 'rejected', resolution, refund ? 1 : 0, me.id, t, id),
      // 处理完立刻删截图
      db.prepare('DELETE FROM appeal_images WHERE appeal_id = ?').bind(id),
    ])
    return c.json({ ok: true, refunded: refund })
  })
}
