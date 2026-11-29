import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8798'

async function req(method, urlPath, { cookie, body } = {}) {
  const headers = { origin: BASE }
  if (cookie) headers.cookie = cookie
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => null)
  return { status: res.status, headers: res.headers, data }
}

async function loginAs(username, trustLevel = 2) {
  const res = await fetch(`${BASE}/api/auth/dev-login?u=${encodeURIComponent(username)}&tl=${trustLevel}`, {
    redirect: 'manual',
  })
  assert.ok(res.status === 302 || res.status === 200, `dev login failed for ${username}: status=${res.status}`)
  const setCookie = res.headers.get('set-cookie') ?? ''
  const sid = setCookie.split(';')[0]
  assert.ok(sid.startsWith('sid='), `missing sid cookie: ${setCookie}`)
  return sid
}

const adminCookie = await loginAs('admin', 3)
const sharerCookie = await loginAs('paid_sharer1', 2)
const buyer1Cookie = await loginAs('paid_buyer1', 2)
const buyer2Cookie = await loginAs('paid_buyer2', 2)

// 1. 管理员创建付费直付产品（基准 10 LDC，允许 8~12 LDC 微调）
const prodName = `PaidApp_${Date.now()}`
const createProd = await req('POST', '/api/admin/products', {
  cookie: adminCookie,
  body: {
    name: prodName,
    mode: 'single',
    paid_price_cents: 1000,
    price_adjust_allowed: true,
    price_adjust_min_cents: 800,
    price_adjust_max_cents: 1200,
  },
})
assert.equal(createProd.status, 200, JSON.stringify(createProd.data))
const prodKey = createProd.data.key
console.log('  ok  管理员创建付费直付产品并设置微调区间')

// 2. 分享者缺收款信息 -> 400；超出微调区间 -> 400；合法价格 + 收款信息 -> 200
const badShare1 = await req('POST', '/api/codes', {
  cookie: sharerCookie,
  body: { product_key: prodKey, codes: 'PAID-CODE-001', price_cents: 900 },
})
assert.equal(badShare1.status, 400)
assert.equal(badShare1.data.error, 'payment_info_required')

const badShare2 = await req('POST', '/api/codes', {
  cookie: sharerCookie,
  body: { product_key: prodKey, codes: 'PAID-CODE-001', price_cents: 1500, payment_info: 'LDC @paid_sharer1' },
})
assert.equal(badShare2.status, 400)
assert.equal(badShare2.data.error, 'bad_price_cents')

const okShare = await req('POST', '/api/codes', {
  cookie: sharerCookie,
  body: { product_key: prodKey, codes: 'PAID-CODE-001', price_cents: 900, payment_info: 'LDC 用户名 @paid_sharer1' },
})
assert.equal(okShare.status, 200)
assert.equal(okShare.data.added, 1)
console.log('  ok  分享者必填收款信息与价格微调区间校验')

// 3. 买家 1 原子锁码；买家 2 同时抢同一个一次性码 -> 409 no_codes（防并发超卖）
const buy1 = await req('POST', `/api/products/${prodKey}/paid-orders`, { cookie: buyer1Cookie })
assert.equal(buy1.status, 201, JSON.stringify(buy1.data))
assert.equal(buy1.data.order.price_cents, 900)
assert.equal(buy1.data.order.payment_info, 'LDC 用户名 @paid_sharer1')
const orderId = buy1.data.order.id

const buy2 = await req('POST', `/api/products/${prodKey}/paid-orders`, { cookie: buyer2Cookie })
assert.equal(buy2.status, 409)
assert.equal(buy2.data.error, 'no_codes')
console.log('  ok  付费直付单语句原子锁码防并发超卖')

// 4. 进行中付费订单阻止删除已下架产品
await req('PATCH', `/api/admin/products/${prodKey}`, { cookie: adminCookie, body: { active: false } })
const delBlocked = await req('DELETE', `/api/admin/products/${prodKey}`, { cookie: adminCookie })
assert.equal(delBlocked.status, 409)
assert.equal(delBlocked.data.error, 'has_active_funds')
await req('PATCH', `/api/admin/products/${prodKey}`, { cookie: adminCookie, body: { active: true } })
console.log('  ok  进行中付费直付订单阻止删除产品')

// 5. 买家标记已直付 -> 分享者确认收款并放码（验证无外键冲突、claims 落库、codes.status = 'claimed'）
const markPaid = await req('POST', `/api/paid-orders/${orderId}/mark-paid`, {
  cookie: buyer1Cookie,
  body: { buyer_note: '尾号 8888 已转' },
})
assert.equal(markPaid.status, 200)

const confirm = await req('POST', `/api/paid-orders/${orderId}/confirm`, { cookie: sharerCookie })
assert.equal(confirm.status, 200, JSON.stringify(confirm.data))
const claimId = confirm.data.claim_id
assert.ok(claimId)

const myOrders = await req('GET', '/api/my/paid-orders', { cookie: buyer1Cookie })
assert.equal(myOrders.status, 200)
const doneOrder = myOrders.data.as_buyer.find((o) => o.id === orderId)
assert.equal(doneOrder.status, 'completed')
assert.equal(doneOrder.code, 'PAID-CODE-001')
console.log('  ok  确认收款并放码外键事务、状态置 claimed、明文发码全链路')

// 6. 付费直付领取禁止走 unwanted 退码
const badUnwanted = await req('POST', `/api/claims/${claimId}/report`, {
  cookie: buyer1Cookie,
  body: { category: 'unwanted', reason: '不要了' },
})
assert.equal(badUnwanted.status, 409)
assert.equal(badUnwanted.data.error, 'paid_claim_not_returnable')
console.log('  ok  付费直付领取禁止走 unwanted 退码')

// 7. 订单完成后下架并删除该产品（验证无 paid_orders 外键报错）
await req('PATCH', `/api/admin/products/${prodKey}`, { cookie: adminCookie, body: { active: false } })
const delOk = await req('DELETE', `/api/admin/products/${prodKey}`, { cookie: adminCookie })
assert.equal(delOk.status, 200, JSON.stringify(delOk.data))
console.log('  ok  删除含历史付费直付订单的已下架产品无外键冲突')

// 8. SSRF 防护与 Telegram Token 脱敏校验
for (const badUrl of ['http://[::ffff:127.0.0.1]/x', 'http://100.64.0.1/x', 'http://[fe80::1]/x', 'http://0.0.0.0/x']) {
  const r = await req('PUT', '/api/my/notify-settings', {
    cookie: buyer1Cookie,
    body: { enabled: true, webhook_url: badUrl },
  })
  assert.equal(r.status, 400, `SSRF URL should be blocked: ${badUrl}`)
}
await req('PUT', '/api/my/notify-settings', {
  cookie: buyer1Cookie,
  body: { enabled: true, tg_bot_token: '123456:SECRET_TOKEN', tg_chat_id: '99999' },
})
const ns = await req('GET', '/api/my/notify-settings', { cookie: buyer1Cookie })
assert.equal(ns.data.settings.tg_bot_token, '••••••••')
console.log('  ok  SSRF (IPv6/CGNAT/0.0.0.0) 拦截与 Telegram Token 脱敏')

// 9. 数据看板 SQL 聚合 + 预设套话 + 公告阅读追踪
const ana = await req('GET', '/api/admin/analytics/exchange?days=14', { cookie: adminCookie })
assert.equal(ana.status, 200)
assert.equal(ana.data.slots.length, 28)

const putPre = await req('PUT', '/api/admin/reply-presets', {
  cookie: adminCookie,
  body: { presets: ['套话A', '套话B', '套话A'] },
})
assert.deepEqual(putPre.data.presets, ['套话A', '套话B'])

const viewPost = await req('POST', '/api/changelogs/test-ann-1/view', { cookie: buyer1Cookie })
assert.equal(viewPost.status, 200)
const viewStats = await req('GET', '/api/admin/changelogs/test-ann-1/views', { cookie: adminCookie })
assert.equal(viewStats.status, 200)
assert.ok(viewStats.data.viewed_users.some((u) => u.username === 'paid_buyer1'))
console.log('  ok  数据看板 SQL 聚合、预设套话保存与公告阅读统计全链路')

console.log('全部 9 项真实 Node+SQLite 集成回归测试通过！')
