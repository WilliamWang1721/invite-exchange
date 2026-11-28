// 用隔离的内存数据库验证真实路由；任何外部请求都记下并拒绝，防止模拟付款触达 LDC。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: "export { default as worker, runRefunds, runRelayHousekeeping, reconcilePendingPayments, serveQueue } from './worker/index'; export { runTrustJobs } from './worker/trust'; export { SqliteD1 } from './server/d1'; export { applyMigrations } from './server/migrate'",
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
})
const { worker, SqliteD1, applyMigrations, runRefunds, runRelayHousekeeping, runTrustJobs, reconcilePendingPayments, serveQueue } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const db = new SqliteD1(':memory:')
applyMigrations(db, 'migrations', () => {})
const env = { DB: db, DEV_LOGIN: '1', ADMIN_USERNAMES: 'admin', TEST_LOGIN_SECRET: 'test-pass', MIN_TRUST_LEVEL: '1', MAX_CLAIMS_PER_DAY: '50', MAX_SHARES_PER_DAY: '50' }
const pending = []
const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {}, props: {} }
const requests = []
const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => { requests.push(String(url)); throw new Error('模拟付款不应请求外部服务') }

class Client {
  cookie = ''
  async raw(path, method = 'GET', body) {
    const res = await worker.fetch(new Request(`http://localhost/api${path}`, {
      method, headers: { cookie: this.cookie, origin: 'http://localhost', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, ctx)
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('sid='))
    if (cookie) this.cookie = cookie.split(';')[0]
    return res
  }
  async json(path, method = 'GET', body) {
    const res = await this.raw(path, method, body)
    return { status: res.status, data: await res.json() }
  }
  async post(path, body) {
    const res = await this.json(path, 'POST', body)
    assert.equal(res.status, 200, JSON.stringify(res.data))
    return res.data
  }
  async login(name) {
    assert.equal((await this.raw(`/auth/dev-login?u=${name}&tl=2`)).status, 302)
    return this
  }
}
const row = (sql, ...args) => db.db.prepare(sql).get(...args)
const simulated = (r) => { assert.equal(r.simulated, true); assert.equal(r.url, null); return r }

try {
  const admin = await new Client().login('admin')
  const sharer = await new Client().login('sim_sharer')
  const real = await new Client().login('sim_real')
  const tester = new Client()
  await tester.post('/auth/test-login', { password: 'test-pass' })
  assert.equal((await tester.json('/me')).data.user.linuxdo_id, -2)
  assert.equal((await tester.json('/admin/settings')).status, 403)
  assert.equal((await admin.json('/admin/settings', 'PUT', { relay_enabled: true, relay_deposit_cents: 300, ldc_enabled: true, share_reward_cents: 100, claim_reward_cents: 50 })).status, 200)
  const { key } = await admin.post('/admin/products', { name: 'SimRelay', mode: 'single', relay_required: true })
  await sharer.post('/codes', { product_key: key, codes: 'SIM-RELAY' })

  // 无商户凭证也能付、退、重新付；重复退款不会改变状态。
  assert.equal((await tester.json('/claim', 'POST', { product_key: key })).status, 402)
  const first = simulated(await tester.post(`/products/${key}/deposit`))
  assert.equal(row('SELECT status FROM relay_deposits WHERE id = ?', first.id).status, 'paid')
  await tester.post(`/deposits/${first.id}/refund`)
  assert.equal(row('SELECT status FROM relay_deposits WHERE id = ?', first.id).status, 'refunded')
  assert.equal((await tester.json(`/deposits/${first.id}/refund`, 'POST')).status, 409)
  const dep = simulated(await tester.post(`/products/${key}/deposit`))
  const claim = (await tester.post('/claim', { product_key: key })).claim
  assert.equal(claim.code, 'SIM-RELAY')
  assert.equal(row('SELECT simulated, status FROM relay_deposits WHERE id = ?', dep.id).simulated, 1)
  assert.equal(row('SELECT COUNT(*) AS n FROM payouts WHERE claim_id = ?', claim.id).n, 0)
  assert.equal((await tester.json('/my/deposits')).data.deposits.find((d) => d.id === dep.id).simulated, 1)
  await tester.post('/codes', { product_key: key, codes: 'SIM-RETURN' })
  db.db.prepare("UPDATE relay_deposits SET status = 'refund_due', refund_due_at = 0 WHERE id = ?").run(dep.id)
  assert.equal((await runRefunds(env)).refunded, 1)
  assert.equal((await runRefunds(env)).refunded, 0)
  console.log('✓ 无 LDC 配置：模拟押金 → 领码 → 补码 → 退款；不产生真实奖励')

  const tipsBefore = row('SELECT COUNT(*) AS n FROM tips').n
  simulated(await tester.post('/tips', { target: 'platform', amount: '1.25' }))
  assert.equal((await tester.json('/tips', 'POST', { target: 'platform', amount: '0.01' })).status, 400)
  assert.equal((await tester.json('/tips', 'POST', { target: 'sharer', claim_id: claim.id })).data.error, 'tips_disabled')
  await sharer.post('/my/prefs', { accept_tips: true, tip_url: 'https://credit.linux.do/paying/online?token=contributor-test' })
  simulated(await tester.post('/tips', { target: 'sharer', claim_id: claim.id }))
  assert.equal((await tester.json('/tips', 'POST', { target: 'sharer', claim_id: 'someone-elses-claim' })).status, 404)
  assert.equal(row('SELECT COUNT(*) AS n FROM tips').n, tipsBefore)
  console.log('✓ 模拟服务商和贡献者打赏：保留金额、领取归属、接受打赏校验，不建收入订单')

  const stake = simulated(await tester.post('/trust/stakes', { amount_cents: 5000 }))
  let trust = (await tester.json('/trust/me')).data
  assert.equal(trust.stakes.find((s) => s.id === stake.id).simulated, 1)
  assert.equal(trust.trust.breakdown.stake, 10)
  await tester.post('/dev/trust/age-stakes')
  assert.equal((await runTrustJobs(env)).refunded, 1)
  assert.equal((await runTrustJobs(env)).refunded, 0)
  assert.equal((await tester.json('/trust/me')).data.trust.breakdown.stake, 0)
  const adminStake = simulated(await tester.post('/trust/stakes', { amount_cents: 100 }))
  await admin.post(`/admin/trust/stakes/${adminStake.id}/refund`)
  assert.equal(row('SELECT status FROM trust_stakes WHERE id = ?', adminStake.id).status, 'refunded')
  // 模拟加分不能变成对真实用户的协管权限。
  db.db.exec('UPDATE users SET xt_adjust = 100, xt_at = NULL WHERE linuxdo_id = -2')
  trust = (await tester.json('/trust/me')).data
  assert.equal(trust.effects.can_moderate, false)
  assert.equal((await tester.json('/trust/reviews')).status, 403)
  assert.equal((await tester.json('/trust/reviews/anything', 'POST', { opinion: 'fake' })).status, 403)
  db.db.exec('UPDATE users SET xt_adjust = 0, xt_at = NULL WHERE linuxdo_id = -2')
  console.log('✓ 模拟信用押金：加分、到期退、管理员提前退均不触达 LDC，也不开放协管')

  const queueKey = (await admin.post('/admin/products', { name: 'SimQueue', mode: 'single', relay_required: true })).key
  const realId = (await real.json('/me')).data.user.id
  for (const id of ['chain-a', 'chain-b']) {
    db.db.prepare(`INSERT INTO relay_deposits (id, user_id, product_key, amount_cents, status, created_at, updated_at)
      VALUES (?, ?, ?, 300, 'used', ?, ?)`).run(id, realId, queueKey, Date.now(), Date.now())
  }
  await admin.json(`/admin/relay-queue/products/${queueKey}`, 'PUT', { instant_weight: 1, queue_weight: 1 })
  const queued = simulated(await tester.post(`/products/${queueKey}/deposit`, { queue: true }))
  assert.equal(queued.queued, true)
  assert.equal(row('SELECT status FROM relay_deposits WHERE id = ?', queued.id).status, 'paid')
  // 混合真实/模拟订单且商户没配置时，模拟押金仍能自动退款，真实订单保留。
  db.db.prepare(`INSERT INTO relay_deposits (id, user_id, product_key, amount_cents, status, trade_no, created_at, updated_at)
    VALUES ('dep-real-mixed', ?, ?, 300, 'paid', 'real-trade', ?, ?)`).run(realId, queueKey, Date.now(), Date.now())
  db.db.exec("UPDATE relay_deposits SET chain_broken_at = 1 WHERE id IN ('chain-a', 'chain-b')")
  await runRelayHousekeeping(env)
  await runRelayHousekeeping(env, Date.now() + 2 * 3600_000)
  assert.equal(row('SELECT status FROM relay_deposits WHERE id = ?', queued.id).status, 'refunded')
  assert.equal((await tester.json('/my/queue')).data.notices.find((n) => n.simulated === 1)?.simulated, 1)
  assert.equal(row("SELECT status FROM relay_deposits WHERE id = 'dep-real-mixed'").status, 'paid')
  db.db.exec("UPDATE relay_deposits SET chain_broken_at = NULL WHERE id IN ('chain-a', 'chain-b')")
  console.log('✓ 模拟排队及断链自动退款，混合真实订单时仍保持资金隔离')

  for (const [path, body] of [[`/products/${key}/deposit`, { simulated: true }], ['/trust/stakes', { amount_cents: 100, simulated: true }], ['/tips', { target: 'platform', amount: 1, simulated: true }]]) {
    assert.equal((await real.json(path, 'POST', body)).data.error, 'ldc_not_configured')
  }
  env.LDC_CLIENT_ID = 'ldc-test'
  env.LDC_CLIENT_SECRET = 'ldc-secret'
  env.LDC_BASE = 'http://127.0.0.1:8800'
  const realDep = await real.post(`/products/${key}/deposit`, { simulated: true })
  const realStake = await real.post('/trust/stakes', { amount_cents: 100, simulated: true })
  const realTip = await real.post('/tips', { target: 'platform', amount: 1, simulated: true })
  for (const r of [realDep, realStake, realTip]) { assert.ok(r.url); assert.equal(r.simulated, undefined) }
  assert.equal(row('SELECT simulated FROM relay_deposits WHERE id = ?', realDep.id).simulated, 0)
  assert.equal(row('SELECT simulated FROM trust_stakes WHERE id = ?', realStake.id).simulated, 0)
  assert.equal((await admin.json('/admin/deposits/refundable')).data.deposits.some((d) => d.id === queued.id), false)

  // 已有商户配置时也只做本地结算；真实回调不能确认模拟订单。
  const configuredStake = simulated(await tester.post('/trust/stakes', { amount_cents: 100 }))
  const configuredDep = simulated(await tester.post(`/products/${queueKey}/deposit`, { queue: true }))
  for (const r of [configuredStake, configuredDep]) {
    const q = { pid: 'ldc-test', out_trade_no: r.id, trade_no: 'real-callback', money: (r.amount_cents / 100).toFixed(2), trade_status: 'TRADE_SUCCESS' }
    q.sign = createHash('md5').update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join('&') + 'ldc-secret').digest('hex')
    assert.equal((await tester.raw(`/ldc/notify?${new URLSearchParams(q)}`)).status, 400)
  }
  await admin.post(`/admin/trust/stakes/${configuredStake.id}/refund`)
  await admin.post(`/admin/deposits/${configuredDep.id}/refund`)
  // 旧的测试账号待付单也不能通过后台补认触达真实 LDC。
  db.db.prepare(`UPDATE relay_deposits SET status = 'pending', simulated = 0, created_at = ? WHERE id = ?`).run(Date.now() - 180000, configuredDep.id)
  assert.equal((await reconcilePendingPayments(env)).checked, 0)
  console.log('✓ 普通账号伪造 simulated 无效；真实回调拒绝模拟订单，补认跳过测试账号')

  const mixedKey = (await admin.post('/admin/products', { name: 'SimMixedRefund', mode: 'single', relay_required: true })).key
  await sharer.post('/codes', { product_key: mixedKey, codes: 'MIXED-SEED' })
  const mixedDep = await real.post(`/products/${mixedKey}/deposit`)
  db.db.prepare("UPDATE relay_deposits SET status = 'paid', trade_no = 'real-paid' WHERE id = ?").run(mixedDep.id)
  await real.post('/claim', { product_key: mixedKey })
  await real.post('/codes', { product_key: mixedKey, codes: 'MIXED-RELAY' })
  const testDep = simulated(await tester.post(`/products/${mixedKey}/deposit`))
  assert.equal((await tester.json('/claim', 'POST', { product_key: mixedKey })).status, 409)
  assert.equal(row('SELECT status FROM relay_deposits WHERE id = ?', mixedDep.id).status, 'used')
  assert.equal(row("SELECT status FROM codes WHERE code = 'MIXED-RELAY'").status, 'available')
  db.db.prepare('UPDATE relay_deposits SET queued = 1 WHERE id = ?').run(testDep.id)
  db.db.prepare('UPDATE products SET queue_slot = 100 WHERE key = ?').run(mixedKey)
  assert.equal(await serveQueue(env, mixedKey), 0)
  assert.equal(row('SELECT COUNT(*) AS n FROM relay_queue_offers WHERE deposit_id = ?', testDep.id).n, 0)

  // 真实用户领走测试账号的补码，也不能作为上游真实押金提前退款的证明。
  const due = Date.now() + 24 * 3600_000
  db.db.prepare(`INSERT INTO relay_deposits (id, user_id, product_key, amount_cents, status, trade_no, relay_code_id, refund_due_at, created_at, updated_at)
    VALUES ('real-proof', ?, ?, 300, 'refund_due', 'real-proof-trade', ?, ?, ?, ?)`).run(realId, key, row('SELECT code_id FROM claims WHERE id = ?', claim.id).code_id, due, Date.now(), Date.now())
  db.db.prepare("UPDATE relay_deposits SET status = 'paid', trade_no = 'real-paid' WHERE id = ?").run(realDep.id)
  await real.post('/claim', { product_key: key })
  assert.equal(row("SELECT refund_due_at FROM relay_deposits WHERE id = 'real-proof'").refund_due_at, due)
  assert.equal((await runRefunds(env)).refunded, 0)
  await tester.post(`/deposits/${testDep.id}/refund`)
  console.log('✓ 测试领取及排队不占用绑定真实押金的码；测试补码不解锁上游真实退款')

  // 模拟接力证明只即时退受影响的押金，不能顺带扫描无关真实到期单。
  const proofKey = (await admin.post('/admin/products', { name: 'SimProofScope', mode: 'single', relay_required: true })).key
  await sharer.post('/codes', { product_key: proofKey, codes: 'SIM-PROOF-SEED' })
  await real.post('/codes', { product_key: proofKey, codes: 'SIM-PROOF-RETURN' })
  const seedCode = row("SELECT id FROM codes WHERE code = 'SIM-PROOF-SEED'").id
  db.db.prepare(`INSERT INTO claims (id, code_id, product_key, sharer_id, user_id, code, claimed_at)
    VALUES ('sim-proof-claim', ?, ?, ?, ?, 'SIM-PROOF-SEED', ?)`).run(seedCode, proofKey, (await sharer.json('/me')).data.user.id, realId, Date.now())
  db.db.prepare(`INSERT INTO relay_deposits (id, user_id, product_key, amount_cents, status, trade_no, simulated, relay_code_id, refund_due_at, created_at, updated_at)
    VALUES ('sim-proof-dep', ?, ?, 300, 'refund_due', 'sim-proof', 1, ?, ?, ?, ?)`).run((await tester.json('/me')).data.user.id, proofKey, seedCode, due, Date.now(), Date.now())
  db.db.prepare("UPDATE relay_deposits SET refund_due_at = 0 WHERE id = 'real-proof'").run()
  simulated(await tester.post(`/products/${proofKey}/deposit`))
  await tester.post('/claim', { product_key: proofKey })
  await Promise.all(pending)
  assert.equal(row("SELECT status FROM relay_deposits WHERE id = 'sim-proof-dep'").status, 'refunded')
  assert.equal(row("SELECT status FROM relay_deposits WHERE id = 'real-proof'").status, 'refund_due')
  assert.deepEqual(requests, [])
  console.log('✓ 模拟接力触发即时退款时，只处理关联模拟订单，不扫描无关真实到期单')

  env.TEST_LOGIN_SECRET = ''
  for (const [path, body] of [[`/products/${queueKey}/deposit`, { queue: true }], ['/trust/stakes', { amount_cents: 100 }], ['/tips', { target: 'platform', amount: 1 }]]) {
    assert.equal((await tester.json(path, 'POST', body)).data.error, 'test_account')
  }
  await Promise.all(pending)
  assert.deepEqual(requests, [])
  console.log('✓ 关闭测试账号后旧会话不能模拟付款；整个模拟流程外部请求数为 0')
} finally {
  globalThis.fetch = originalFetch
  db.close()
}
