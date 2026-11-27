// 标准 API：个人 API 令牌 + /api/v1 文档。
//
// 用法：用户在网页上（右上角菜单「API 令牌」）生成令牌，脚本或 AI 带上
//   Authorization: Bearer iex_xxxxx
// 调 /api/v1/...（和网页用的 /api/... 是同一套接口，/api/v1 是对外承诺稳定的写法）。
// 令牌的权限和这个用户登录网页时完全一样：管理员的令牌才能调管理接口，Exchange Trust、
// 「未登录不可查看」、限流等规则照常生效。另外几条只针对令牌的限制：
//   - 只读令牌（scope=read）只能 GET。
//   - 登录、Passkey、令牌管理、站点凭证、开发测试和付款回调这些接口只能在网页上用，令牌调用回 403。
//   - 会把钱发出去或决定押金去向的接口（接口目录里 money: true），令牌调用必须带 X-Confirm-Money: yes，否则 428。
//     付押金、打赏、信用押金只会建单并返回付款链接，钱要用户自己在 LINUX DO Credit 页面付，API 付不了款。
//   - 每个令牌每分钟最多 RATE_PER_MINUTE 次请求，超了 429。
//   - 写操作和被拒的请求记审计日志（api_token_logs，保留 90 天），用户能在网页上看到。
import type { Context, Hono } from 'hono'
import { API_OPS, isCookieOnly, needsMoneyConfirm, type ApiOp } from './api-catalog'
import { clientIp } from './client-ip'
import { pageOf, paged } from './paging'
import type { AppEnv } from './index'

export const TOKEN_PREFIX = 'iex_'
export const MAX_TOKENS = 10
export const RATE_PER_MINUTE = 120
export const LOG_DAYS = 90
const NAME_MAX = 40
const DAY = 24 * 60 * 60 * 1000
export const CONFIRM_HEADER = 'x-confirm-money'

export type TokenInfo = { id: number; scope: 'read' | 'write' }

type Ctx = Context<AppEnv>

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function newTokenString() {
  const b = crypto.getRandomValues(new Uint8Array(32))
  return TOKEN_PREFIX + btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fail(c: Ctx, status: 400 | 401 | 403 | 404 | 409 | 428 | 429, error: string, message: string) {
  return c.json({ error, message }, status)
}

/** Authorization: Bearer xxx 里的令牌；没带返回 null */
export function bearerOf(header: string | undefined | null): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
  return m ? m[1] : null
}

// ---------- 路由匹配：哪些接口令牌不能用，哪些要确认 ----------


/** 去掉开头的 /api，得到接口目录里的路径 */
// 用 Hono 解码过的路径（和路由匹配用的是同一个），免得 %2D 之类的编码绕过检查
function apiPath(c: Ctx) {
  const p = c.req.path
  return p.startsWith('/api/') ? p.slice(4) : p
}

// ---------- 鉴权 ----------

type TokenRow = {
  token_id: number
  scope: 'read' | 'write'
  expires_at: number | null
  id: number
  linuxdo_id: number
  username: string
  name: string | null
  avatar_url: string | null
  trust_level: number
}

/**
 * 带了 Bearer 令牌的请求：认出用户、检查令牌能不能调这个接口、限流。
 * 通过返回 { user, token }；不通过返回要直接回给调用方的错误响应。
 */
export async function authenticateToken<U>(
  c: Ctx,
  raw: string,
  toUser: (row: Omit<TokenRow, 'token_id' | 'scope' | 'expires_at'>) => U,
): Promise<{ user: U; token: TokenInfo } | Response> {
  const db = c.env.DB
  const row = raw.startsWith(TOKEN_PREFIX)
    ? await db
        .prepare(
          `SELECT t.id AS token_id, t.scope, t.expires_at,
                  u.id, u.linuxdo_id, u.username, u.name, u.avatar_url, u.trust_level
             FROM api_tokens t JOIN users u ON u.id = t.user_id
            WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
        )
        .bind(await sha256(raw))
        .first<TokenRow>()
    : null
  const t = Date.now()
  if (!row || (row.expires_at !== null && row.expires_at <= t)) {
    return fail(c, 401, 'bad_token', 'API 令牌无效、已撤销或已过期')
  }
  const token: TokenInfo = { id: row.token_id, scope: row.scope }
  const ip = clientIp((k) => c.req.header(k))
  const minute = Math.floor(t / 60_000)
  const used = await db
    .prepare(
      `UPDATE api_tokens
          SET rate_count = CASE WHEN rate_window = ?1 THEN rate_count + 1 ELSE 1 END,
              rate_window = ?1, last_used_at = ?2, last_used_ip = ?3
        WHERE id = ?4 RETURNING rate_count`,
    )
    .bind(minute, t, ip, token.id)
    .first<{ rate_count: number }>()

  const method = c.req.method
  const p = apiPath(c)
  const deny = async (res: Response) => {
    await logCall(c, token, row.id, res.status)
    return res
  }
  if ((used?.rate_count ?? 0) > RATE_PER_MINUTE) {
    c.header('Retry-After', String(60 - Math.floor((t % 60_000) / 1000)))
    return deny(fail(c, 429, 'rate_limited', `这个令牌每分钟最多 ${RATE_PER_MINUTE} 次请求，稍后再试`))
  }
  if (isCookieOnly(method, p)) {
    return deny(fail(c, 403, 'token_not_allowed', '这个接口只能在网页上登录后使用，API 令牌不能调用'))
  }
  if (token.scope === 'read' && method !== 'GET' && method !== 'HEAD') {
    return deny(fail(c, 403, 'token_read_only', '这是只读令牌，只能查看，不能修改'))
  }
  if (needsMoneyConfirm(method, p) && (c.req.header(CONFIRM_HEADER) ?? '').toLowerCase() !== 'yes') {
    return deny(
      fail(c, 428, 'confirm_required', `这个操作会把钱发出去或决定押金去向，用令牌调用时要带请求头 X-Confirm-Money: yes 表示确认`),
    )
  }
  const { token_id: _a, scope: _b, expires_at: _c, ...u } = row
  return { user: toUser(u), token }
}

async function logCall(c: Ctx, token: TokenInfo, userId: number, status: number) {
  try {
    await c.env.DB.prepare(
      'INSERT INTO api_token_logs (token_id, user_id, method, path, status, ip, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(token.id, userId, c.req.method, apiPath(c).slice(0, 300), status, clientIp((k) => c.req.header(k)), Date.now())
      .run()
  } catch (e) {
    console.error('记录令牌调用失败', e)
  }
}

/** 请求处理完以后：令牌发起的写操作记一笔审计日志 */
export async function auditTokenCall(c: Ctx) {
  const token = c.get('apiToken')
  const user = c.get('user')
  if (!token || !user) return
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return
  await logCall(c, token, user.id, c.res.status)
}

export async function pruneTokenLogs(db: D1Database) {
  await db.prepare('DELETE FROM api_token_logs WHERE at < ?').bind(Date.now() - LOG_DAYS * DAY).run()
}

// ---------- 令牌管理（只能用会话 Cookie） ----------

export function mountApiTokens(app: Hono<AppEnv>) {
  app.get('/my/api-tokens', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const { results } = await c.env.DB.prepare(
      `SELECT id, name, prefix, scope, created_at, expires_at, last_used_at, last_used_ip
         FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC`,
    )
      .bind(user.id)
      .all()
    return c.json({ tokens: results, max: MAX_TOKENS, rate_per_minute: RATE_PER_MINUTE })
  })

  app.post('/my/api-tokens', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const b = await c.req.json<{ name?: unknown; scope?: unknown; expires_days?: unknown }>().catch(() => null)
    const name = typeof b?.name === 'string' ? b.name.trim() : ''
    if (!name) return fail(c, 400, 'bad_name', '给令牌起个名字，方便以后认出来')
    if ([...name].length > NAME_MAX) return fail(c, 400, 'bad_name', `名字最多 ${NAME_MAX} 个字`)
    const scope = b?.scope === undefined || b?.scope === 'write' ? 'write' : b?.scope === 'read' ? 'read' : null
    if (!scope) return fail(c, 400, 'bad_scope', 'scope 只能是 read 或 write')
    const days = b?.expires_days === undefined || b?.expires_days === null ? 0 : Number(b.expires_days)
    if (!Number.isInteger(days) || days < 0 || days > 365) return fail(c, 400, 'bad_expiry', '有效期要是 1–365 天，或者 0 表示不过期')
    const db = c.env.DB
    const t = Date.now()
    const token = newTokenString()
    const prefix = token.slice(0, TOKEN_PREFIX.length + 6)
    const expires = days ? t + days * DAY : null
    // 数上限和插入放在同一条语句里：两个请求同时来也不会超过上限
    const row = await db
      .prepare(
        `INSERT INTO api_tokens (user_id, name, token_hash, prefix, scope, created_at, expires_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
          WHERE (SELECT COUNT(*) FROM api_tokens
                  WHERE user_id = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?6)) < ?8
         RETURNING id`,
      )
      .bind(user.id, name, await sha256(token), prefix, scope, t, expires, MAX_TOKENS)
      .first<{ id: number }>()
    if (!row) return fail(c, 409, 'too_many_tokens', `每人最多 ${MAX_TOKENS} 个令牌，先撤销不用的`)
    return c.json({
      token,
      id: row.id,
      name,
      prefix,
      scope,
      created_at: t,
      expires_at: expires,
      last_used_at: null,
      last_used_ip: null,
    })
  })

  app.delete('/my/api-tokens/:id', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const r = await c.env.DB.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .bind(Date.now(), Number(c.req.param('id')), user.id)
      .run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有这个令牌')
    return c.json({ ok: true })
  })

  app.get('/my/api-tokens/logs', async (c) => {
    const user = c.get('user')
    if (!user) return fail(c, 401, 'login_required', '请先登录')
    const page = pageOf(c.req)
    const { results } = await c.env.DB.prepare(
      `SELECT l.id, l.token_id, t.name AS token_name, t.prefix, l.method, l.path, l.status, l.ip, l.at
         FROM api_token_logs l JOIN api_tokens t ON t.id = l.token_id
        WHERE l.user_id = ? ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    )
      .bind(user.id, page.limit + 1, page.offset)
      .all()
    const p = paged(results, page)
    return c.json({ logs: p.rows, has_more: p.has_more, next_offset: p.next_offset })
  })

  // ---------- /api/v1 的说明：OpenAPI、文档页、llms.txt ----------
  app.get('/v1', (c) => {
    const o = new URL(c.req.url).origin
    return c.json({
      version: 'v1',
      base_url: `${o}/api/v1`,
      openapi: `${o}/api/v1/openapi.json`,
      docs: `${o}/api/v1/docs`,
      llms: `${o}/api/v1/llms.txt`,
      auth: 'Authorization: Bearer <令牌>，令牌在网站右上角菜单「API 令牌」里生成',
    })
  })
  app.get('/v1/openapi.json', (c) => c.json(openApiSpec(new URL(c.req.url).origin), 200, { 'cache-control': 'public, max-age=300' }))
  app.get('/v1/llms.txt', (c) => c.text(llmsTxt(new URL(c.req.url).origin), 200, { 'cache-control': 'public, max-age=300' }))
  app.get('/v1/docs', (c) => c.html(docsHtml(new URL(c.req.url).origin), 200, { 'cache-control': 'public, max-age=300' }))
}

/** /api/v1/xxx 改写成 /api/xxx（文档类的几个地址除外），两套地址是同一份接口 */
export const V1_META = new Set(['/api/v1', '/api/v1/', '/api/v1/openapi.json', '/api/v1/docs', '/api/v1/llms.txt'])
export function rewriteV1(req: Request): Request {
  const u = new URL(req.url)
  if (!u.pathname.startsWith('/api/v1/') || V1_META.has(u.pathname)) return req
  u.pathname = '/api' + u.pathname.slice('/api/v1'.length)
  return new Request(u.toString(), req)
}

// ---------- 文档生成 ----------

export const publicOps = () => API_OPS.filter((o) => !o.cookieOnly)

const AUTH_TEXT: Record<ApiOp['auth'], string> = {
  none: '不需要登录',
  optional: '登录与否返回的内容不同',
  user: '需要登录（令牌）',
  admin: '需要管理员身份',
}

function opNotes(o: ApiOp) {
  const notes = [AUTH_TEXT[o.auth]]
  if (o.method !== 'get') notes.push('写操作：只读令牌不能调用')
  if (o.money) notes.push('会把钱发出去或决定押金去向：令牌调用必须带请求头 X-Confirm-Money: yes，否则 428 confirm_required')
  if (o.createsPayment) notes.push('只建付款单并返回付款链接 url；钱要用户自己打开链接在 LINUX DO Credit 页面付，API 不能替用户付款')
  if (o.paged) notes.push('分页：limit（1–200，默认 50）、offset；返回 has_more、next_offset')
  return notes
}

const opId = (o: ApiOp) =>
  o.method +
  o.path
    .split('/')
    .filter(Boolean)
    .map((s) => s.replace(/[{}]/g, '').replace(/[^a-zA-Z0-9]+(.)?/g, (_m, ch: string | undefined) => (ch ? ch.toUpperCase() : '')))
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('')

export const API_INTRO = [
  '邀请码交换站的标准 API。网页能做的事都能通过它做，权限和你登录网页时一样（管理员令牌才能用管理接口）。',
  '鉴权：在网站右上角菜单「API 令牌」里生成令牌，请求时带 Authorization: Bearer <令牌>。令牌只在生成时显示一次，可以随时撤销。',
  '只读令牌只能 GET。每个令牌每分钟最多 ' + RATE_PER_MINUTE + ' 次请求，超了返回 429。',
  '登录、Passkey、令牌管理、站点凭证这些接口只能在网页上用，令牌调用返回 403 token_not_allowed。',
  '会把钱发出去的操作（退押金、发奖励等）要带请求头 X-Confirm-Money: yes；付押金、打赏只返回付款链接，必须由用户本人打开付款。',
  '出错时返回 JSON { error, message }：error 是英文错误码，message 是中文说明。金额字段带 _cents 的单位是分（1 LDC = 100 分）。',
  '令牌的写操作和被拒的请求会记录下来，用户可以在「API 令牌」里查看。',
].join('\n\n')

export function openApiSpec(origin: string) {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const o of publicOps()) {
    const params = (o.params ?? []).map((p) => ({
      name: p.name,
      in: p.in,
      required: p.in === 'path' ? true : Boolean(p.required),
      description: p.description,
      schema: { type: p.type, ...(p.enum ? { enum: p.enum } : {}) },
    }))
    const body = o.body?.length
      ? {
          required: Boolean(o.bodyRequired) || o.body.some((f) => f.required),
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: Object.fromEntries(
                  o.body.map((f) => [
                    f.name,
                    {
                      type: f.type,
                      description: f.description,
                      ...(f.enum ? { enum: f.enum } : {}),
                      ...(f.type === 'array' ? { items: { type: f.items ?? 'string' } } : {}),
                    },
                  ]),
                ),
                required: o.body.filter((f) => f.required).map((f) => f.name),
              },
            },
          },
        }
      : undefined
    const responses: Record<string, unknown> = {
      '200': {
        description: o.returns,
        content: o.path.startsWith('/avatars/')
          ? { 'image/*': { schema: { type: 'string', format: 'binary' } } }
          : { 'application/json': { schema: { type: 'object' } } },
      },
      default: { description: '出错', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    }
    paths[o.path] ??= {}
    paths[o.path][o.method] = {
      operationId: opId(o),
      tags: [o.tag],
      summary: o.summary,
      description: [o.description, ...opNotes(o)].filter(Boolean).join('\n\n'),
      // 不需要登录：不要求令牌；登录与否结果不同：带不带令牌都行
      ...(o.auth === 'none' ? { security: [] } : o.auth === 'optional' ? { security: [{ bearer: [] }, {}] } : {}),
      ...(params.length ? { parameters: params } : {}),
      ...(body ? { requestBody: body } : {}),
      responses,
      'x-auth': o.auth,
      ...(o.money ? { 'x-money': true } : {}),
      ...(o.createsPayment ? { 'x-creates-payment': true } : {}),
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: '邀请码交换 API', version: 'v1', description: API_INTRO },
    servers: [{ url: `${origin}/api/v1` }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: '在网站右上角菜单「API 令牌」里生成，形如 iex_xxx' } },
      schemas: {
        Error: {
          type: 'object',
          properties: { error: { type: 'string', description: '英文错误码' }, message: { type: 'string', description: '中文说明' } },
          required: ['error', 'message'],
        },
      },
    },
    security: [{ bearer: [] }],
    tags: [...new Set(publicOps().map((o) => o.tag))].map((name) => ({ name })),
    paths,
  }
}

export function llmsTxt(origin: string) {
  const lines = [
    '# 邀请码交换 API (v1)',
    '',
    `> 基础地址 ${origin}/api/v1 ；完整 OpenAPI：${origin}/api/v1/openapi.json ；文档页：${origin}/api/v1/docs`,
    '',
    API_INTRO,
    '',
  ]
  let tag = ''
  for (const o of publicOps()) {
    if (o.tag !== tag) {
      tag = o.tag
      lines.push('', `## ${tag}`, '')
    }
    const flags = [o.auth === 'admin' ? '管理员' : o.auth === 'user' ? '需登录' : '', o.money ? '需 X-Confirm-Money' : '', o.createsPayment ? '返回付款链接' : '']
      .filter(Boolean)
      .join('，')
    lines.push(`- ${o.method.toUpperCase()} ${o.path}：${o.summary}${flags ? `（${flags}）` : ''}。${o.returns}`)
  }
  return lines.join('\n') + '\n'
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

export function docsHtml(origin: string) {
  const groups = new Map<string, ApiOp[]>()
  for (const o of publicOps()) groups.set(o.tag, [...(groups.get(o.tag) ?? []), o])
  const opHtml = (o: ApiOp) => {
    const params = [
      ...(o.params ?? []).map((p) => `<li><code>${esc(p.name)}</code>（${p.in === 'path' ? '路径' : '查询'}${p.required || p.in === 'path' ? '，必填' : ''}，${p.type}）${esc(p.description)}</li>`),
      ...(o.body ?? []).map((f) => `<li><code>${esc(f.name)}</code>（请求体${f.required ? '，必填' : ''}，${f.type}${f.enum ? '：' + f.enum.map(esc).join(' / ') : ''}）${esc(f.description)}</li>`),
    ]
    return `<details><summary><span class="m m-${o.method}">${o.method.toUpperCase()}</span> <code>${esc(o.path)}</code> ${esc(o.summary)}</summary>
${o.description ? `<p>${esc(o.description)}</p>` : ''}<ul class="notes">${opNotes(o).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
${params.length ? `<ul>${params.join('')}</ul>` : ''}<p class="ret">返回：${esc(o.returns)}</p></details>`
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>邀请码交换 API 文档</title><style>
body{font:15px/1.6 system-ui,-apple-system,"PingFang SC",sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}
@media(prefers-color-scheme:dark){body{color:#ddd;background:#111}code{background:#222!important}details{border-color:#333!important}}
h1{font-size:1.6rem}h2{margin-top:2rem;font-size:1.2rem}code{background:#f2f2f2;padding:0 .3em;border-radius:4px}
details{border:1px solid #e5e5e5;border-radius:8px;padding:.5rem .8rem;margin:.4rem 0}summary{cursor:pointer}
.m{display:inline-block;min-width:4.2em;font-weight:600;font-size:.8em}.m-get{color:#16a34a}.m-post{color:#2563eb}.m-put,.m-patch{color:#d97706}.m-delete{color:#dc2626}
.notes{color:#888;font-size:.9em}.ret{font-size:.9em}.intro p{margin:.5rem 0}</style></head><body>
<h1>邀请码交换 API（v1）</h1>
<p>基础地址 <code>${esc(origin)}/api/v1</code> · <a href="${esc(origin)}/api/v1/openapi.json">openapi.json</a> · <a href="${esc(origin)}/api/v1/llms.txt">llms.txt</a></p>
<div class="intro">${API_INTRO.split('\n\n').map((p) => `<p>${esc(p)}</p>`).join('')}</div>
<p>示例：</p><pre><code>curl -H "Authorization: Bearer iex_你的令牌" ${esc(origin)}/api/v1/me</code></pre>
${[...groups].map(([tag, ops]) => `<h2>${esc(tag)}</h2>${ops.map(opHtml).join('\n')}`).join('\n')}
</body></html>`
}
