import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const origin = new URL(BASE).origin
const send = async (cookie, path, method = 'GET', body, extra = {}) => {
  const r = await fetch(BASE + '/api' + path, {
    method, headers: { cookie, origin, 'content-type': 'application/json', ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  return { status: r.status, data: (() => { try { return JSON.parse(text) } catch { return text } })() }
}
const login = async (name) => {
  const r = await fetch(`${BASE}/api/auth/dev-login?u=${name}`, { redirect: 'manual' })
  assert.equal(r.status, 302)
  return r.headers.getSetCookie().map((s) => s.split(';')[0]).join('; ')
}

const user = await login('feedback_user')
const other = await login('feedback_other')
const admin = await login('admin')
const body = { kind: 'bug', title: '  领取按钮没有反应  ', content: '  打开广场点击领取按钮后一直没有反应。  ' }
assert.equal((await send('', '/feedback', 'POST', body)).status, 401)
assert.equal((await send(user, '/feedback', 'POST', body, { origin: 'https://evil.example' })).status, 403)
for (const bad of [null, {}, { ...body, kind: 'other' }, { ...body, title: 12 }, { ...body, title: ' ' },
  { ...body, title: 'a'.repeat(101) }, { ...body, content: [] }, { ...body, content: '太短' }, { ...body, content: 'a'.repeat(2001) }]) {
  assert.equal((await send(user, '/feedback', 'POST', bad)).status, 400)
}
assert.equal((await send(user, '/feedback', 'POST', { ...body, content: 'a'.repeat(17000) })).status, 413)
console.log('✓ 反馈校验登录、同源、分类、标题、内容及请求体大小')

const made = await send(user, '/feedback', 'POST', body)
assert.equal(made.status, 201, JSON.stringify(made.data))
const id = made.data.id
const suggestion = await send(other, '/feedback', 'POST', { kind: 'suggestion', title: '希望改善分享体验', content: '建议在分享后给出更清楚的成功提示。' })
assert.equal(suggestion.status, 201)
for (const who of ['', user, other]) {
  assert.ok([401, 403].includes((await send(who, '/admin/feedback')).status))
  assert.ok([401, 403].includes((await send(who, `/admin/feedback/${id}/resolve`, 'POST')).status))
}
const first = await send(admin, '/admin/feedback?limit=1')
assert.equal(first.status, 200)
assert.equal(first.data.feedback.length, 1)
assert.equal(first.data.has_more, true)
const second = await send(admin, '/admin/feedback?limit=1&offset=1')
assert.equal(second.data.feedback.length, 1)
assert.notEqual(first.data.feedback[0].id, second.data.feedback[0].id)
const all = (await send(admin, '/admin/feedback?status=all')).data.feedback
const item = all.find((f) => f.id === id)
assert.equal(item.username, 'feedback_user')
assert.equal(item.title, body.title.trim())
assert.equal(item.content, body.content.trim())
assert.equal(item.status, 'open')
assert.equal(item.resolved_at, null)
assert.equal((await send(admin, '/admin/feedback?status=bad')).status, 400)
assert.equal((await send(admin, `/admin/feedback/${id}/resolve`, 'POST')).status, 200)
assert.equal((await send(admin, `/admin/feedback/${id}/resolve`, 'POST')).status, 404)
assert.equal((await send(admin, '/admin/feedback/missing/resolve', 'POST')).status, 404)
assert.ok(!(await send(admin, '/admin/feedback')).data.feedback.some((f) => f.id === id))
assert.ok((await send(admin, '/admin/feedback?status=resolved')).data.feedback.find((f) => f.id === id).resolved_at)
console.log('✓ 错误和建议均保存；仅管理员可分页查看、标记处理；重复处理不覆盖记录')

for (let i = 0; i < 3; i++) assert.equal((await send(user, '/feedback', 'POST', body)).status, 201)
const burst = await Promise.all(Array.from({ length: 3 }, () => send(user, '/feedback', 'POST', body)))
assert.deepEqual(burst.map((r) => r.status).sort(), [201, 429, 429])
assert.equal((await send(other, '/feedback', 'POST', body)).status, 201)
console.log('✓ 24 小时最多 5 条，处理后仍计数，并发不会突破限制，用户之间不共享额度')
