import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const call = async (cookie, path, method = 'GET', body) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { cookie, origin: new URL(BASE).origin, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, data: await r.json() }
}
const login = async (name) => {
  const r = await fetch(`${BASE}/api/auth/dev-login?u=${name}`, { redirect: 'manual' })
  return r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ')
}
const sql = async (query) => {
  if (process.env.DB_FILE) {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(process.env.DB_FILE)
    try { db.exec(query) } finally { db.close() }
  } else execFileSync('npx', ['wrangler', 'd1', 'execute', 'invite-exchange', '--local', '-c', 'test/wrangler.test.jsonc', '--persist-to', '.wrangler-test', '--command', query], { stdio: 'pipe' })
}
const admin = await login('admin'), sharer = await login('expiry_sharer'), taker = await login('expiry_taker'), waiter = await login('expiry_waiter')
await call(admin, '/admin/trust/settings', 'PUT', { enforce: false })
const future = Date.now() + 3600000
assert.equal((await call(admin, '/admin/products', 'POST', {name:'ExpiryOn', mode:'multi', max_uses:10, allow_code_expiry:true})).status, 200)
assert.equal((await call(admin, '/admin/products', 'POST', {name:'ExpiryOff', mode:'single'})).status, 200)
const share = (key, extra = {}) => call(sharer, '/codes', 'POST', {product_key:key, codes:'EXP-' + key, ...extra})
assert.equal((await share('expiryoff', {expires_at:future})).data.error, 'expiry_disabled')
for (const expires_at of [0, Date.now()-1000, 'tomorrow', String(future), {}, future+0.5, 8640000000000001]) {
  assert.equal((await share('expiryon', {expires_at})).data.error, 'bad_expiry')
}
assert.equal((await share('expiryoff')).status, 200)
assert.equal((await share('expiryon', {expires_at:future, uses:3})).status, 200)
assert.equal((await call(admin, '/admin/products/expiryon', 'PATCH', {description:'保留开关'})).status, 200)
let products = (await call(admin, '/admin/products')).data.products
assert.equal(products.find((p) => p.key === 'expiryon').allow_code_expiry, 1)
assert.equal(products.find((p) => p.key === 'expiryoff').allow_code_expiry, 0)
assert.equal((await call(admin, '/admin/products/expiryon', 'PATCH', {allow_code_expiry:'false'})).status, 400)
const got = await call(taker, '/claim', 'POST', {product_key:'expiryon'})
assert.equal(got.status, 200, JSON.stringify(got.data))
assert.equal(got.data.claim.expires_at, future)
assert.ok(got.data.claim.redeem_by <= future)
assert.equal((await call(taker, '/my/claimed')).data.claims.find((x) => x.product_key === 'expiryon').expires_at, future)
const shared = (await call(sharer, '/my/shared')).data.codes.find((x) => x.product_key === 'expiryon')
assert.equal(shared.expires_at, future)
await sql(`UPDATE codes SET expires_at = ${Date.now()-2000} WHERE id = '${shared.id}'`)
await call(admin, '/admin/products/expiryon', 'PATCH', {allow_code_expiry:false})
assert.equal((await call(waiter, '/claim', 'POST', {product_key:'expiryon'})).data.error, 'empty')
assert.equal((await call(sharer, `/codes/${shared.id}`, 'PATCH', {remaining:5})).data.error, 'code_expired')
assert.equal((await call('', '/products')).data.products.find((p) => p.key === 'expiryon').available, 0)
assert.equal((await call(sharer, '/my/shared')).data.summary.available, 1) // ExpiryOff 仍有效
assert.equal((await call(sharer, '/my/shared')).data.codes.find((x) => x.id === shared.id).expired, 1)
assert.equal((await call(taker, '/my/claimed')).data.claims.find((x) => x.product_key === 'expiryon').expires_at, future, '领取快照不受源记录后续变更影响')
// 过期库存不占用多人码的分享名额；关闭开关后仍可放入不设有效期的新码。
assert.equal((await share('expiryon', {codes:'EXP-REPLACEMENT'})).status, 200)
assert.equal((await share('expiryon', {codes:'EXP-DISABLED', expires_at:future})).data.error, 'expiry_disabled')
// 排队留码过期不惩罚领取人，不改变队尾顺序。
const uid = (await call(waiter, '/me')).data.user.id
const sid = (await call(sharer, '/me')).data.user.id
const t = Date.now()
await sql(`
INSERT INTO relay_deposits(id,user_id,product_key,amount_cents,status,queued,paid_at,created_at,updated_at)
 VALUES('exp-queue-dep',${uid},'expiryoff',100,'paid',1,${t},${t},${t});
INSERT INTO codes(id,sharer_id,product_key,code,status,created_at,expires_at)
 VALUES('exp-queue-code',${sid},'expiryoff','EXP-QUEUE','available',${t},${t-1000});
INSERT INTO relay_queue_offers(id,product_key,deposit_id,user_id,code_id,status,offered_at,expires_at,updated_at)
 VALUES('exp-queue-offer','expiryoff','exp-queue-dep',${uid},'exp-queue-code','offered',${t-2000},${t-1000},${t-2000});
`)
await call(waiter, '/my/queue')
const overview = await call(admin, `/admin/users/${uid}/records?kind=queue`)
assert.equal(overview.data.records.find((x) => x.id === 'exp-queue-offer').status, 'canceled')
const deps = await call(admin, `/admin/users/${uid}/records?kind=deposits`)
assert.equal(deps.data.records.find((x) => x.id === 'exp-queue-dep').queue_misses, 0)
// 真实队列选择：留码截止不能超过邀请码的有效期。
assert.equal((await call(admin, '/admin/products', 'POST', {name:'ExpiryQueue', mode:'single', relay_required:true, allow_code_expiry:true})).status, 200)
const cutoff = Date.now() + 300000
await sql(`
UPDATE products SET queue_slot = 50 WHERE key = 'expiryqueue';
INSERT INTO relay_deposits(id,user_id,product_key,amount_cents,status,queued,paid_at,created_at,updated_at)
 VALUES('exp-live-dep',${uid},'expiryqueue',100,'paid',1,${t},${t},${t});
INSERT INTO codes(id,sharer_id,product_key,code,status,created_at,expires_at) VALUES
 ('exp-live-a',${sid},'expiryqueue','EXP-LIVE-A','available',${t},${cutoff}),
 ('exp-live-b',${sid},'expiryqueue','EXP-LIVE-B','available',${t},${cutoff});
`)
const offer = (await call(waiter, '/my/queue')).data.offers.find((x) => x.product_key === 'expiryqueue')
assert.ok(offer)
assert.equal(offer.expires_at, cutoff)
await sql(`UPDATE codes SET expires_at = ${Date.now()-100} WHERE product_key = 'expiryqueue'`)
assert.notEqual((await call(waiter, `/queue-offers/${offer.id}/claim`, 'POST')).status, 200)
assert.equal((await call(admin, `/admin/users/${uid}/records?kind=deposits`)).data.records.find((x) => x.id === 'exp-live-dep').queue_misses, 0)
// 审核产品申请也能设开关。
const request = await call(sharer, '/product-requests', 'POST', {name:'ExpiryApproval', mode:'single'})
assert.equal(request.status, 200)
assert.equal((await call(admin, `/admin/product-requests/${request.data.id}/approve`, 'POST', {name:'ExpiryApproval',mode:'single',allow_code_expiry:true})).status, 200)
assert.equal((await call(admin, '/admin/products')).data.products.find((p) => p.key === 'expiryapproval').allow_code_expiry, 1)
console.log('✓ 邀请码有效期：分产品开关、非法/过去时间、默认不限期、领取快照、过期拒领、库存排除、开关保留、过期分享名额、队列不误罚')
