// Exchange Trust 信用机制接口测试：BASE=http://127.0.0.1:8798 node test/trust.api.test.mjs
// 在 api.test.mjs 之后跑（同一个服务、同一个库），自己在 8800 端口起假 LDC，不会发出真的 LDC 收款或退款。
import http from 'node:http'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const ORIGIN = new URL(BASE).origin
let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
}

const epaySign = (params, secret) =>
  createHash('md5')
    .update(
      Object.keys(params)
        .filter((k) => params[k] !== '' && k !== 'sign' && k !== 'sign_type')
        .sort()
        .map((k) => `${k}=${params[k]}`)
        .join('&') + secret,
    )
    .digest('hex')

// ---------- 假 LINUX DO Credit：只记录退款请求 ----------
const refundCalls = []
// 假 LDC 上「已经付了」的单：单号 → LDC 记的金额（用来测补认漏单）
const ldcPaid = new Map()
const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const send = (obj) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
    if (req.url.startsWith('/epay/api.php?') && req.method === 'GET') {
      const p = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
      if (p.act !== 'order' || p.pid !== 'ldc-test' || p.key !== 'ldc-secret') return send({ code: -1, msg: '凭证不对' })
      const money = ldcPaid.get(p.out_trade_no)
      if (!money) return send({ code: -1, msg: '订单不存在' })
      return send({ code: 1, status: 1, trade_no: `T-${p.out_trade_no}`, out_trade_no: p.out_trade_no, money })
    }
    if (req.url === '/epay/api.php' && req.method === 'POST') {
      const p = Object.fromEntries(new URLSearchParams(body))
      if (p.act !== 'refund' || p.pid !== 'ldc-test' || p.key !== 'ldc-secret') return send({ code: -1, msg: '凭证不对' })
      if (refundCalls.some((r) => r.trade_no === p.trade_no)) return send({ code: -1, msg: '已经退过' })
      refundCalls.push(p)
      return send({ code: 1, msg: '退款成功' })
    }
    if (req.url === '/lpay/distribute' && req.method === 'POST') {
      const b = JSON.parse(body)
      return send({ error_msg: '', data: { trade_no: `D-${b.out_trade_no}`, out_trade_no: b.out_trade_no } })
    }
    res.writeHead(404).end()
  })
})
await new Promise((r) => mock.listen(8800, '127.0.0.1', r))

class Client {
  jar = {}
  cookie() {
    return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ')
  }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';')
      const i = kv.indexOf('=')
      const k = kv.slice(0, i)
      const v = kv.slice(i + 1)
      if (/Max-Age=0/i.test(c) || v === '') delete this.jar[k]
      else this.jar[k] = v
    }
  }
  async raw(path, init = {}) {
    const res = await fetch(BASE + path, { redirect: 'manual', ...init, headers: { cookie: this.cookie(), ...(init.headers ?? {}) } })
    this.store(res)
    return res
  }
  async json(path, method = 'GET', body) {
    const res = await this.raw(path, {
      method,
      headers: method === 'GET' ? {} : { origin: ORIGIN, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }
  async devLogin(u, tl = 2) {
    const res = await this.raw(`/api/auth/dev-login?u=${encodeURIComponent(u)}&tl=${tl}`)
    assert.equal(res.status, 302)
    return this
  }
}

const notify = (q, extra = {}) => {
  const n = { pid: q.pid, trade_no: `T-${q.out_trade_no}`, out_trade_no: q.out_trade_no, type: 'epay', name: q.name, money: q.money, trade_status: 'TRADE_SUCCESS', ...extra }
  n.sign_type = 'MD5'
  n.sign = extra.sign ?? epaySign(n, 'ldc-secret')
  return fetch(`${BASE}/api/ldc/notify?${new URLSearchParams(n)}`)
}

try {
  const boss = await new Client().devLogin('admin')
  const me = (cl) => cl.json('/api/trust/me').then((r) => r.data)
  const idOf = async (cl) => (await cl.json('/api/me')).data.user.id
  const adjust = (id, n, note = '') => boss.json(`/api/admin/trust/users/${id}`, 'PUT', { adjust: n, note })

  // 让信用等级生效（api.test.mjs 里为了测原来的规则把它关掉了）
  assert.equal((await boss.json('/api/admin/trust/settings', 'PUT', { enforce: true })).data.enforce, true)

  console.log('Exchange Trust 信用分')
  {
    assert.equal((await new Client().json('/api/trust/me')).status, 401)
    const a = await new Client().devLogin('xt_new', 2)
    const t = await me(a)
    assert.equal(t.trust.breakdown.community, 45)
    assert.equal(t.trust.score, 45)
    assert.equal(t.trust.name, '普通')
    assert.equal(t.enforced, true)
    assert.equal(t.levels.length, 5)
    assert.equal(t.stake_period_days, 5)
    ok('新用户只看 LinuxDO 等级：TL2 = 45 分「普通」，能看到分数构成和各等级')

    const t0 = await me(await new Client().devLogin('xt_tl0', 0))
    assert.equal(t0.trust.score, 20)
    assert.equal(t0.trust.name, '观察')
    const t4 = await me(await new Client().devLogin('xt_tl4', 4))
    assert.equal(t4.trust.score, 65)
    assert.equal(t4.trust.name, '良好')
    ok('社区信用：TL0 是「观察」，TL4 是「良好」')

    assert.equal((await a.json('/api/admin/trust/users')).status, 403)
    assert.equal((await a.json('/api/trust/reviews')).status, 403)
    ok('普通用户看不到信用管理接口，也不能协管')
  }

  console.log('分享和接力补码')
  let relayKey
  {
    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: true, relay_deposit_cents: 300, hold_hours: 0 })
    const made = await boss.json('/api/admin/products', 'POST', { name: 'TrustRelay', mode: 'single', relay_required: true })
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const plain = await boss.json('/api/admin/products', 'POST', { name: 'TrustPlain', mode: 'single' })
    assert.equal(plain.status, 200, JSON.stringify(plain.data))
    const find = async (cl, name) => (await cl.json('/api/products')).data.products.find((p) => p.name === name)

    const sharer = await new Client().devLogin('xt_sharer')
    const plainKey = (await find(sharer, 'TrustPlain')).key
    relayKey = (await find(sharer, 'TrustRelay')).key
    assert.equal((await sharer.json('/api/codes', 'POST', { product_key: plainKey, codes: 'XTP-1\nXTP-2' })).status, 200)
    for (const u of ['xt_taker1', 'xt_taker2']) {
      const taker = await new Client().devLogin(u)
      assert.equal((await taker.json('/api/claim', 'POST', { product_key: plainKey })).status, 200)
    }
    const s = await me(sharer)
    assert.equal(s.trust.breakdown.shares, 2)
    assert.equal(s.trust.score, 47)
    ok('分享的码被正常领走：每个 +1')

    // 接力：领到后马上放回 → +3
    const fast = await new Client().devLogin('xt_fast')
    const slow = await new Client().devLogin('xt_slow')
    const never = await new Client().devLogin('xt_never')
    assert.equal(
      (await sharer.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-0\nXTR-1\nXTR-2' })).status,
      200,
    )
    const payDeposit = async (cl) => {
      const r = await cl.json(`/api/products/${relayKey}/deposit`, 'POST')
      assert.equal(r.status, 200, JSON.stringify(r.data))
      const q = Object.fromEntries(new URL(r.data.url).searchParams)
      assert.equal(await (await notify(q)).text(), 'success')
    }
    for (const cl of [fast, slow, never]) {
      await payDeposit(cl)
      const c = await cl.json('/api/claim', 'POST', { product_key: relayKey })
      assert.equal(c.status, 200, JSON.stringify(c.data))
    }
    assert.equal((await fast.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-FAST' })).data.relayed, 1)
    const f = await me(fast)
    assert.equal(f.trust.details.relays.prompt, 1)
    assert.equal(f.trust.breakdown.relays, 3)
    assert.equal(f.trust.score, 48)
    ok('领了接力码 6 小时内补上：+3')

    // 领了 30 小时后才补 → 48 小时内 +1
    assert.equal((await slow.json('/api/dev/trust/age-claims', 'POST', { hours: 30 })).data.aged, 1)
    assert.equal((await slow.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-SLOW' })).data.relayed, 1)
    const sl = await me(slow)
    assert.equal(sl.trust.details.relays.slow, 1)
    assert.equal(sl.trust.breakdown.relays, 1)
    ok('24 到 48 小时内补上：+1')

    // 领了 50 小时还没补 → -8，等级最高「普通」
    assert.equal((await me(never)).trust.details.relays.pending, 1)
    await never.json('/api/dev/trust/age-claims', 'POST', { hours: 50 })
    const nv = await me(never)
    assert.equal(nv.trust.details.relays.overdue, 1)
    assert.equal(nv.trust.breakdown.relays, -8)
    assert.equal(nv.trust.score, 37)
    const nid = await idOf(never)
    const up = await adjust(nid, 60, '测试封顶')
    assert.equal(up.data.trust.score, 97)
    assert.equal(up.data.trust.name, '普通')
    assert.equal(up.data.trust.details.capped, true)
    ok('48 小时还没补：-8，补上之前最高只到「普通」')

    // 超时后补上 → 超时补 -3，封顶解除
    assert.equal((await never.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-LATE' })).data.relayed, 1)
    const lt = await me(never)
    assert.equal(lt.trust.details.relays.late, 1)
    assert.equal(lt.trust.breakdown.relays, -3)
    assert.equal(lt.trust.name, '优秀')
    await adjust(nid, 0)
    ok('超过 48 小时才补：-3，补上后不再封顶')
  }

  console.log('信用押金（假 LDC，不会真的收款退款）')
  {
    const st = await new Client().devLogin('xt_stake')
    assert.equal((await st.json('/api/trust/stakes', 'POST', { amount_cents: 50 })).data.error, 'bad_amount')
    const r = await st.json('/api/trust/stakes', 'POST', { amount_cents: 5000 })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    const u = new URL(r.data.url)
    assert.equal(u.pathname, '/epay/pay/submit.php')
    const q = Object.fromEntries(u.searchParams)
    assert.equal(q.money, '50.00')
    assert.equal(q.sign, epaySign(q, 'ldc-secret'))
    assert.ok(q.out_trade_no.startsWith('stk-'))
    assert.ok(q.return_url.endsWith('/#trust'))
    assert.equal((await me(st)).stakes.length, 0)
    assert.equal((await notify(q, { sign: 'bad' })).status, 400)
    assert.equal((await notify(q, { money: '0.50' })).status, 400)
    assert.equal(await (await notify(q)).text(), 'success')
    assert.equal(await (await notify(q)).text(), 'success')
    const t = await me(st)
    assert.equal(t.stakes.length, 1)
    assert.equal(t.stakes[0].status, 'paid')
    assert.ok(t.stakes[0].release_at > Date.now() + 4.9 * 24 * 3600 * 1000)
    assert.equal(t.trust.breakdown.stake, 10)
    assert.equal(t.trust.score, 55)
    ok('交 50 LDC 信用押金：签名和金额对上才算交了，+10 分，5 天后到期')

    const before = refundCalls.length
    assert.equal((await boss.json('/api/admin/trust/run', 'POST')).data.refunded, 0)
    assert.equal(refundCalls.length, before)
    ok('没到期的不退')

    await st.json('/api/dev/trust/age-stakes', 'POST')
    const run = await boss.json('/api/admin/trust/run', 'POST')
    assert.equal(run.data.refunded, 1, JSON.stringify(run.data))
    assert.equal(refundCalls.length, before + 1)
    assert.equal(refundCalls.at(-1).trade_no, `T-${q.out_trade_no}`)
    assert.equal(refundCalls.at(-1).money, '50.00')
    const after = await me(st)
    assert.equal(after.stakes[0].status, 'refunded')
    assert.equal(after.trust.breakdown.stake, 0)
    assert.equal(after.trust.score, 45)
    assert.equal((await boss.json('/api/admin/trust/run', 'POST')).data.refunded, 0)
    ok('到期自动原路退回（假 LDC），退回后加分取消、等级回到原来，不会因为押金降级')

    // 有超时没补的接力码：到期也先不退
    const owe = await new Client().devLogin('xt_owe')
    const dep = await owe.json(`/api/products/${relayKey}/deposit`, 'POST')
    await notify(Object.fromEntries(new URL(dep.data.url).searchParams))
    const sharer = await new Client().devLogin('xt_sharer')
    await sharer.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-OWE' })
    assert.equal((await owe.json('/api/claim', 'POST', { product_key: relayKey })).status, 200)
    await owe.json('/api/dev/trust/age-claims', 'POST', { hours: 50 })
    const sr = await owe.json('/api/trust/stakes', 'POST', { amount_cents: 1000 })
    const sq = Object.fromEntries(new URL(sr.data.url).searchParams)
    await notify(sq)
    await owe.json('/api/dev/trust/age-stakes', 'POST')
    const held = await boss.json('/api/admin/trust/run', 'POST')
    assert.equal(held.data.held, 1, JSON.stringify(held.data))
    const hs = (await me(owe)).stakes[0]
    assert.equal(hs.status, 'paid')
    assert.ok(hs.error)
    await owe.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-OWE-BACK' })
    assert.equal((await boss.json('/api/admin/trust/run', 'POST')).data.refunded, 1)
    assert.equal((await me(owe)).stakes[0].status, 'refunded')
    ok('有 48 小时没补的接力码时押金先不退，补上后自动退')

    // 管理员没收：只改状态，不调 LDC
    const fx = await new Client().devLogin('xt_forfeit')
    const fr = await fx.json('/api/trust/stakes', 'POST', { amount_cents: 1000 })
    const fq = Object.fromEntries(new URL(fr.data.url).searchParams)
    await notify(fq)
    const sid = (await me(fx)).stakes[0].id
    const n = refundCalls.length
    assert.equal((await boss.json(`/api/admin/trust/stakes/${sid}/forfeit`, 'POST')).status, 200)
    assert.equal(refundCalls.length, n)
    assert.equal((await me(fx)).stakes[0].status, 'forfeited')
    assert.equal((await me(fx)).trust.breakdown.stake, 0)
    assert.equal((await boss.json(`/api/admin/trust/stakes/${sid}/refund`, 'POST')).status, 409)
    ok('管理员可以没收押金，没收后不加分也不能再退')
  }

  console.log('权益和惩罚')
  {
    const bad = await new Client().devLogin('xt_bad')
    const bid = await idOf(bad)
    const down = await adjust(bid, -40, '测试受限')
    assert.equal(down.data.trust.name, '受限')
    const meBad = await me(bad)
    assert.equal(meBad.trust.details.adjust_note, '测试受限')
    assert.equal(meBad.effects.can_share, false)
    const sh = await bad.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-BAD' })
    assert.equal(sh.status, 403)
    assert.equal(sh.data.error, 'trust_restricted')
    const cl = await bad.json('/api/claim', 'POST', { product_key: relayKey })
    assert.equal(cl.status, 403)
    assert.equal(cl.data.error, 'trust_restricted')
    ok('「受限」不能分享、不能领取，用户能看到管理员的备注')

    await adjust(bid, -15)
    const lim = (await bad.json('/api/me')).data.limits
    assert.equal(lim.maxClaimsPerDay, 2)
    assert.equal(lim.maxSharesPerDay, 15)
    assert.equal((await me(bad)).trust.name, '观察')
    ok('「观察」每天能分享、能领的数量减半')

    const top = await new Client().devLogin('xt_top')
    await adjust(await idOf(top), 40)
    assert.equal((await me(top)).trust.name, '优秀')
    const p = (await top.json('/api/products')).data.products.find((x) => x.key === relayKey)
    assert.ok(!p.deposit_cents, JSON.stringify(p))
    await new Client().devLogin('xt_sharer').then((s) => s.json('/api/codes', 'POST', { product_key: relayKey, codes: 'XTR-TOP' }))
    const c = await top.json('/api/claim', 'POST', { product_key: relayKey })
    assert.equal(c.status, 200, JSON.stringify(c.data))
    assert.ok(!c.data.claim.deposit_cents)
    ok('「优秀」免接力押金，直接能领')

    const good = await new Client().devLogin('xt_good')
    await adjust(await idOf(good), 20)
    const gp = (await good.json('/api/products')).data.products.find((x) => x.key === relayKey)
    assert.equal(gp.deposit_cents, 200)
    ok('「良好」接力押金减半，向上取整到整 LDC（3 LDC → 2 LDC，不出现 1.5）')

    assert.equal((await top.json('/api/trust/reviews')).status, 200)
    assert.equal((await me(top)).effects.can_moderate, true)
    ok('「优秀」可以参与协管')

    // 关掉生效：只展示，所有人按「普通」
    assert.equal((await boss.json('/api/admin/trust/settings', 'PUT', { enforce: false })).data.enforce, false)
    const off = await me(bad)
    assert.equal(off.enforced, false)
    assert.equal(off.effects.name, '普通')
    assert.equal((await bad.json('/api/me')).data.limits.maxClaimsPerDay, 5)
    assert.equal((await boss.json('/api/admin/trust/settings', 'PUT', { enforce: true })).data.enforce, true)
    ok('管理员关掉「等级生效」后，所有人按「普通」对待')
  }

  console.log('押金金额以下单时为准（线上 bug 回归）')
  {
    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: true, relay_deposit_cents: 300, hold_hours: 0 })
    const mk = await boss.json('/api/admin/products', 'POST', { name: 'TrustFrac', mode: 'single', relay_required: true, deposit_cents: 250 })
    assert.equal(mk.status, 200, JSON.stringify(mk.data))
    const fracKey = (await boss.json('/api/products')).data.products.find((p) => p.name === 'TrustFrac').key
    const sharer = await new Client().devLogin('xt_sharer')
    const fresh = async (name) => {
      await sharer.json('/api/codes', 'POST', { product_key: fracKey, codes: `XTF-${name}` })
      return new Client().devLogin(name)
    }
    const order = async (cl) => {
      const r = await cl.json(`/api/products/${fracKey}/deposit`, 'POST')
      assert.equal(r.status, 200, JSON.stringify(r.data))
      return Object.fromEntries(new URL(r.data.url).searchParams)
    }
    const myDep = async (cl) => (await cl.json('/api/my/deposits')).data.deposits.find((d) => d.product === 'TrustFrac')

    // LDC 回调金额写成 "2.5"，下单是 "2.50"：同一笔，要认
    const u1 = await fresh('xt_fmt')
    const q1 = await order(u1)
    assert.equal(q1.money, '2.50')
    assert.equal(await (await notify(q1, { money: '2.5' })).text(), 'success')
    assert.equal((await myDep(u1)).status, 'paid')
    const c1 = await u1.json('/api/claim', 'POST', { product_key: fracKey })
    assert.equal(c1.status, 200, JSON.stringify(c1.data))
    assert.equal(c1.data.claim.deposit_cents, 250)
    ok('LDC 回调金额 "2.5" 和下单 "2.50" 算同一笔，付了就能领')

    // 付了押金后信用等级变了：还是用这张已付的单领，不会要求重付或变成白付
    const u2 = await fresh('xt_lvl')
    await notify(await order(u2))
    await adjust(await idOf(u2), 40)
    assert.equal((await me(u2)).trust.name, '优秀')
    const c2 = await u2.json('/api/claim', 'POST', { product_key: fracKey })
    assert.equal(c2.status, 200, JSON.stringify(c2.data))
    assert.equal(c2.data.claim.deposit_cents, 250)
    assert.equal((await myDep(u2)).status, 'used')
    ok('付押金后信用等级变化（比如升到免押金）：照样用这笔押金领，押金跟着接力走、之后照常退')

    // 回调当时没认下、LDC 那边其实收了钱：补认后能领
    const u4 = await fresh('xt_lost')
    const q4 = await order(u4)
    assert.equal((await notify(q4, { sign: 'bad' })).status, 400)
    ldcPaid.set(q4.out_trade_no, '2.5')
    const st = await u4.json('/api/trust/stakes', 'POST', { amount_cents: 1000 })
    ldcPaid.set(Object.fromEntries(new URL(st.data.url).searchParams).out_trade_no, '10')
    // 金额对不上的：只列出来，不补记
    const u5 = await fresh('xt_odd')
    const q5 = await order(u5)
    assert.equal((await notify(q5, { money: '2.00' })).status, 400)
    ldcPaid.set(q5.out_trade_no, '2.00')
    await u4.json('/api/dev/trust/age-orders', 'POST')
    await u5.json('/api/dev/trust/age-orders', 'POST')
    assert.equal((await u4.json('/api/admin/deposits/reconcile', 'POST', {})).status, 403)
    const dry = await boss.json('/api/admin/deposits/reconcile', 'POST', { dry_run: true })
    assert.equal(dry.status, 200, JSON.stringify(dry.data))
    assert.equal(dry.data.found.filter((f) => f.username === 'xt_lost' && !f.mismatch).length, 2)
    assert.equal(dry.data.found.filter((f) => f.username === 'xt_odd' && f.mismatch).length, 1)
    assert.equal(dry.data.settled, 0)
    assert.equal(await myDep(u4), undefined)
    const before = refundCalls.length
    const fix = await boss.json('/api/admin/deposits/reconcile', 'POST', {})
    assert.equal(fix.data.settled, 2, JSON.stringify(fix.data))
    assert.equal(refundCalls.length, before)
    assert.equal((await myDep(u4)).status, 'paid')
    assert.equal((await me(u4)).stakes[0].status, 'paid')
    assert.equal(await myDep(u5), undefined)
    assert.equal((await u4.json('/api/claim', 'POST', { product_key: fracKey })).status, 200)
    const again = await boss.json('/api/admin/deposits/reconcile', 'POST', {})
    assert.deepEqual(again.data.found.map((f) => f.username), ['xt_odd'])
    ok('付了钱但回调没认下的单：管理员能先列出来，补认后能领码；金额对不上的只列出不补记；不发起任何退款')

    // 善后：补记的人收到「已补记」通知，金额不符的人收到「待核对」通知；管理员看到告警和回调看护
    const n4 = (await u4.json('/api/my/queue')).data.notices
    assert.ok(n4.some((n) => n.kind === 'late_paid'), JSON.stringify(n4))
    const n5 = (await u5.json('/api/my/queue')).data.notices
    assert.ok(n5.some((n) => n.kind === 'paid_mismatch'), JSON.stringify(n5))
    const rq = (await boss.json('/api/admin/relay-queue')).data
    const kinds = rq.alerts.map((a) => a.kind)
    assert.ok(kinds.includes('ldc_notify_missed'), JSON.stringify(kinds))
    assert.ok(kinds.includes('ldc_amount_mismatch'))
    assert.ok(kinds.includes('ldc_notify_rejected'))
    assert.ok(rq.payment.last_notify_at > 0 && rq.payment.last_reject_at > 0, JSON.stringify(rq.payment))
    // 补记的押金在「我的押金」里不显示成自动退款
    const md = (await u4.json('/api/my/deposits')).data.deposits
    assert.ok(JSON.stringify(md).includes('"auto_refund":null'))
    ok('善后：补记的用户收到「已补记，可以领码」通知，金额不符的收到「待核对」通知；管理员看到付款回调告警和最近收到回调的时间')

    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: false, hold_hours: 24 })
  }

  console.log('奖励、假码和协管')
  {
    const plainKey = (await boss.json('/api/products')).data.products.find((p) => p.name === 'TrustPlain').key
    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: true, share_reward_cents: 100, claim_reward_cents: 50, hold_hours: 24 })
    const half = await new Client().devLogin('xt_half')
    await adjust(await idOf(half), -15)
    assert.equal((await me(half)).trust.name, '观察')
    assert.equal((await half.json('/api/codes', 'POST', { product_key: plainKey, codes: 'XTP-HALF' })).status, 200)
    const hc = await new Client().devLogin('xt_half_taker')
    assert.equal((await hc.json('/api/claim', 'POST', { product_key: plainKey })).data.claim.code, 'XTP-HALF')
    const hid = (await half.json('/api/my/shared')).data.codes.find((c) => c.code === 'XTP-HALF').id
    const pays = (await boss.json('/api/admin/payouts')).data.payouts.filter((p) => p.code_id === hid)
    assert.deepEqual(pays.map((p) => p.amount_cents).sort((a, b) => a - b), [25, 50])
    ok('「观察」的贡献奖励按一半记')

    // 假码：领取人反馈，协管给意见，管理员确认后分享者 -15
    const faker = await new Client().devLogin('xt_faker')
    assert.equal((await faker.json('/api/codes', 'POST', { product_key: plainKey, codes: 'XTP-FAKE' })).status, 200)
    const victim = await new Client().devLogin('xt_victim')
    const vc = (await victim.json('/api/claim', 'POST', { product_key: plainKey })).data.claim
    assert.equal(vc.code, 'XTP-FAKE')
    assert.equal((await victim.json(`/api/claims/${vc.id}/report`, 'POST', { reason: '提示无效' })).status, 200)
    const top = await new Client().devLogin('xt_top')
    const list = (await top.json('/api/trust/reviews')).data.reports
    const rv = list.find((r) => r.reason === '提示无效')
    assert.ok(rv, JSON.stringify(list))
    assert.ok(!('code' in rv) && !('sharer_username' in rv))
    assert.equal((await top.json(`/api/trust/reviews/${rv.id}`, 'POST', { opinion: 'fake', note: '看着像' })).status, 200)
    assert.equal((await faker.json(`/api/trust/reviews/${rv.id}`, 'POST', { opinion: 'ok' })).status, 403)
    const adminRv = (await boss.json('/api/admin/trust/reviews')).data.reviews.find((r) => r.report_id === rv.id)
    assert.equal(adminRv.opinion, 'fake')
    assert.equal(adminRv.username, 'xt_top')
    ok('「优秀」用户能看到隐去码和名字的反馈并给意见，管理员能看到')

    assert.equal((await me(faker)).trust.breakdown.fakes, 0)
    assert.equal((await boss.json(`/api/admin/reports/${rv.id}/resolve`, 'POST', { action: 'confirm' })).status, 200)
    const fk = await me(faker)
    assert.equal(fk.trust.details.admin_fakes, 1)
    assert.equal(fk.trust.breakdown.fakes, -15)
    assert.equal(fk.trust.name, '观察')
    ok('分享的码被管理员确认是假码：-15，掉到「观察」')

    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: false })
  }

  console.log('管理后台')
  {
    const list = await boss.json('/api/admin/trust/users?q=xt_&sort=low')
    assert.equal(list.status, 200)
    assert.ok(list.data.users.length >= 8)
    assert.ok(list.data.users.every((u) => u.username.startsWith('xt_')))
    const scores = list.data.users.map((u) => u.xt_score).filter((s) => s !== null)
    assert.deepEqual(scores, [...scores].sort((a, b) => a - b))
    assert.equal((await boss.json('/api/admin/trust/users/1', 'PUT', { adjust: 101 })).status, 400)
    const re = await boss.json('/api/admin/trust/recompute', 'POST')
    assert.equal(re.status, 200)
    assert.equal(typeof re.data.recomputed, 'number')
    assert.equal((await boss.json('/api/admin/trust/stakes?status=refunded')).data.stakes.length >= 2, true)
    const tp1 = (await boss.json('/api/admin/trust/users?q=xt_&sort=low&limit=3')).data
    assert.equal(tp1.users.length, 3)
    assert.equal(tp1.has_more, true)
    const tp2 = (await boss.json(`/api/admin/trust/users?q=xt_&sort=low&limit=3&offset=${tp1.next_offset}`)).data
    const tAll = (await boss.json('/api/admin/trust/users?q=xt_&sort=low')).data.users
    assert.deepEqual([...tp1.users, ...tp2.users].map((u) => u.id), tAll.slice(0, 3 + tp2.users.length).map((u) => u.id))
    assert.equal((await boss.json('/api/admin/trust/stakes?limit=1')).data.stakes.length, 1)
    assert.equal(typeof (await boss.json('/api/admin/trust/reviews?limit=1')).data.has_more, 'boolean')
    ok('管理员能搜、按分排序、调整（-100 到 100）、批量重算、看押金')

    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: false, hold_hours: 24 })
  }

  console.log(`\n信用测试全部通过：${passed} 项`)
} catch (e) {
  console.error('\n信用测试失败：', e)
  process.exitCode = 1
} finally {
  mock.close()
}
