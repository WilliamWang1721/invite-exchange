// 押金付款整条路径的回归测试：下单金额 → LDC 下单参数 → 经 Workers 前门转发的回调 → 验签 / 金额 → 记为已付 → 领码，
// 以及回调丢了时领码 / 再下单会先问 LDC 补记、退款按原单原额退。
// BASE=http://127.0.0.1:8798 node --experimental-strip-types test/deposit-flow.api.test.mjs
// 自己在 8800 端口起假 LDC，不会发出真的 LDC 收款或退款。
import http from 'node:http'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { handleApi, LDC_NOTIFY_PATH } from '../edge/index.ts'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const ORIGIN = new URL(BASE).origin
// 访客和 LDC 看到的对外地址；前门把 /api 转给 BASE（相当于 oracle）
const PUBLIC = 'https://exchange.example'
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

// ---------- 假 LINUX DO Credit ----------
const refundCalls = []
const orderQueries = []
const ldcPaid = new Map() // 单号 → LDC 记的金额
const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const send = (obj) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
    if (req.url.startsWith('/epay/api.php?') && req.method === 'GET') {
      const p = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
      if (p.act !== 'order' || p.pid !== 'ldc-test' || p.key !== 'ldc-secret') return send({ code: -1, msg: '凭证不对' })
      orderQueries.push(p.out_trade_no)
      const money = ldcPaid.get(p.out_trade_no)
      if (!money) return send({ code: -1, msg: '订单不存在' })
      // 故意用字符串的 code / status，和真实接口一样可能是字符串
      return send({ code: '1', status: '1', trade_no: `T-${p.out_trade_no}`, out_trade_no: p.out_trade_no, money })
    }
    if (req.url === '/epay/api.php' && req.method === 'POST') {
      const p = Object.fromEntries(new URLSearchParams(body))
      if (p.act !== 'refund' || p.pid !== 'ldc-test' || p.key !== 'ldc-secret') return send({ code: -1, msg: '凭证不对' })
      if (refundCalls.some((r) => r.trade_no === p.trade_no)) return send({ code: -1, msg: '已经退过' })
      refundCalls.push(p)
      return send({ code: '1', msg: '退款成功' })
    }
    if (req.url === '/lpay/distribute' && req.method === 'POST') {
      const b = JSON.parse(body)
      return send({ error_msg: '', data: { trade_no: `D-${b.out_trade_no}`, out_trade_no: b.out_trade_no } })
    }
    res.writeHead(404).end()
  })
})
await new Promise((r) => mock.listen(8800, '127.0.0.1', r))

// ---------- Workers 前门：用真的 edge/index.ts，把 /api 转给 BASE ----------
const cachePuts = []
const fakeCache = {
  store: new Map(),
  async match(req) {
    const hit = this.store.get(req.url)
    return hit ? hit.clone() : undefined
  },
  async put(req, res) {
    cachePuts.push(req.url)
    this.store.set(req.url, res.clone())
  },
  async delete(req) {
    return this.store.delete(req.url)
  },
}
const viaEdge = async (path, init = {}) => {
  const jobs = []
  const res = await handleApi(
    new Request(PUBLIC + path, init),
    { ORIGIN_URL: ORIGIN },
    { waitUntil: (p) => jobs.push(p) },
    fakeCache,
  )
  await Promise.all(jobs)
  return res
}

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

// LDC 付款成功后发的通知参数（金额可以改写成 LDC 的格式）
const notifyParams = (q, extra = {}) => {
  const n = { pid: q.pid, trade_no: `T-${q.out_trade_no}`, out_trade_no: q.out_trade_no, type: 'epay', name: q.name, money: q.money, trade_status: 'TRADE_SUCCESS', ...extra }
  delete n.sign
  n.sign_type = 'MD5'
  n.sign = extra.sign ?? epaySign(n, 'ldc-secret')
  return n
}
const notifyGet = (q, extra) => viaEdge(`${LDC_NOTIFY_PATH}?${new URLSearchParams(notifyParams(q, extra))}`)
// POST 表单，没有 Origin（LDC 服务器直接调）
const notifyPost = (q, extra) =>
  viaEdge(LDC_NOTIFY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(notifyParams(q, extra)).toString(),
  })

try {
  const boss = await new Client().devLogin('admin')
  await boss.json('/api/admin/settings', 'PUT', { relay_enabled: true, hold_hours: 0 })
  const mk = await boss.json('/api/admin/products', 'POST', { name: 'DepFlow', mode: 'single', relay_required: true, deposit_cents: 300 })
  assert.equal(mk.status, 200, JSON.stringify(mk.data))
  const key = (await boss.json('/api/products')).data.products.find((p) => p.name === 'DepFlow').key
  const sharer = await new Client().devLogin('df_sharer')
  let n = 0
  const fresh = async (name) => {
    const r = await sharer.json('/api/codes', 'POST', { product_key: key, codes: `DF-${name}-${++n}` })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    return new Client().devLogin(name)
  }
  const order = async (cl) => {
    const r = await cl.json(`/api/products/${key}/deposit`, 'POST')
    assert.equal(r.status, 200, JSON.stringify(r.data))
    return { res: r.data, q: Object.fromEntries(new URL(r.data.url).searchParams) }
  }
  const myDep = async (cl, id) => (await cl.json('/api/my/deposits')).data.deposits.find((d) => d.id === id)
  const claim = (cl) => cl.json('/api/claim', 'POST', { product_key: key })

  console.log('下单：金额和 LDC 下单参数')
  {
    const u = await fresh('df_amount')
    const listed = (await u.json('/api/products')).data.products.find((p) => p.key === key)
    assert.equal(listed.deposit_cents, 300)
    const { res, q } = await order(u)
    assert.equal(res.amount_cents, 300)
    assert.equal(q.money, '3.00')
    assert.equal(q.out_trade_no, res.id)
    assert.equal(q.pid, 'ldc-test')
    assert.equal(q.type, 'epay')
    assert.equal(q.sign_type, 'MD5')
    assert.equal(q.sign, epaySign(q, 'ldc-secret'))
    assert.equal(q.notify_url, `${ORIGIN}${LDC_NOTIFY_PATH}`)
    assert.ok(new URL(res.url).pathname.endsWith('/epay/pay/submit.php'))
    ok('广场显示的押金 = 押金单金额 = 付款链接里的 money，签名和回调地址都对')
  }

  console.log('经 Workers 前门转发的 LDC 回调')
  {
    const u = await fresh('df_get')
    const { res, q } = await order(u)
    const r = await notifyGet(q)
    assert.equal(r.status, 200)
    assert.equal(await r.text(), 'success')
    assert.equal((await myDep(u, res.id)).status, 'paid')
    // 先有访客缓存，再付款：登录用户必须拿到自己的已付状态。
    await viaEdge('/api/products')
    const products = await viaEdge('/api/products', { headers: { cookie: u.cookie() } })
    assert.match(products.headers.get('cache-control') ?? '', /no-store/)
    assert.equal((await products.json()).products.find((p) => p.key === key).has_deposit, 1)
    assert.match((await u.raw('/api/my/deposits')).headers.get('cache-control') ?? '', /no-store/)
    const c = await claim(u)
    assert.equal(c.status, 200, JSON.stringify(c.data))
    assert.equal(c.data.claim.deposit_cents, 300)
    assert.equal((await myDep(u, res.id)).status, 'used')
    const mine = await u.raw('/api/my/claimed')
    assert.match(mine.headers.get('cache-control') ?? '', /no-store/)
    assert.ok((await mine.json()).claims.some((x) => x.id === c.data.claim.id && x.code === c.data.claim.code))
    const after = (await u.json('/api/products')).data.products.find((p) => p.key === key)
    assert.equal(after.has_deposit, 0)
    assert.equal(after.i_claimed, 1)
    ok('GET 回调经前门到源站：验签通过、记为已付，然后能领到码')

    // 同一笔回调重发（LDC 没收到 success 会重试）：照样回 success，不重复处理
    const again = await notifyGet(q)
    assert.equal(await again.text(), 'success')
    assert.equal((await myDep(u, res.id)).status, 'used')
    assert.ok(!cachePuts.some((url) => url.includes(LDC_NOTIFY_PATH)))
    ok('同一笔回调重发照样回 success、状态不变；回调从不进前门缓存')
  }
  {
    const u = await fresh('df_post')
    const { res, q } = await order(u)
    const r = await notifyPost(q, { money: '3' })
    assert.equal(await r.text(), 'success')
    assert.equal((await myDep(u, res.id)).status, 'paid')
    ok('POST 表单回调（没有 Origin）也认，金额 "3" 和 "3.00" 是同一笔')
  }
  {
    const u = await fresh('df_bad')
    const { res, q } = await order(u)
    const cases = [
      ['签名不对', { sign: 'x'.repeat(32) }],
      ['商户号不对', { pid: 'someone-else' }],
      ['金额不对', { money: '0.01' }],
      ['没付成功', { trade_status: 'WAIT_BUYER_PAY' }],
    ]
    for (const [, extra] of cases) {
      const r = await notifyGet(q, extra)
      assert.equal(r.status, 400)
      assert.equal(await r.text(), 'fail')
    }
    const unknown = await notifyGet({ ...q, out_trade_no: 'dep-not-exist' })
    assert.equal(unknown.status, 400)
    // 仍是待付款：不出现在「我的押金」里，领码要押金
    assert.equal(await myDep(u, res.id), undefined)
    assert.equal((await claim(u)).status, 402)
    ok('签名、商户号、金额、付款状态、单号任一不对都拒绝（回 fail），押金单不动')
  }

  console.log('回调丢了：领码和再下单先问 LDC')
  {
    const u = await fresh('df_lost')
    const { res } = await order(u)
    ldcPaid.set(res.id, '3.00')
    const before = refundCalls.length
    const c = await claim(u)
    assert.equal(c.status, 200, JSON.stringify(c.data))
    assert.equal(c.data.claim.deposit_cents, 300)
    assert.equal((await myDep(u, res.id)).status, 'used')
    assert.ok(orderQueries.includes(res.id))
    assert.equal(refundCalls.length, before)
    ok('付了钱但回调没到：点领取时按单号问 LDC，确认付了就记上并领到码')
  }
  {
    const u = await fresh('df_reorder')
    const { res } = await order(u)
    ldcPaid.set(res.id, '3')
    const again = await u.json(`/api/products/${key}/deposit`, 'POST')
    assert.equal(again.status, 409)
    assert.equal(again.data.error, 'has_deposit')
    assert.equal((await myDep(u, res.id)).status, 'paid')
    ok('付了钱但回调没到：再点付押金不会再开一张单，而是认下已付的那张')
  }
  {
    const u = await fresh('df_mismatch')
    const { res } = await order(u)
    ldcPaid.set(res.id, '2.00')
    const c = await claim(u)
    assert.equal(c.status, 402)
    assert.equal(c.data.error, 'deposit_required')
    assert.equal(await myDep(u, res.id), undefined)
    ok('LDC 记的金额和下单金额对不上：不自动记为已付（交给管理员看补认列表）')
  }
  {
    const u = await fresh('df_unpaid')
    await order(u)
    const c = await claim(u)
    assert.equal(c.status, 402)
    ok('真没付：问过 LDC 查不到，照样要求先付押金')
  }

  console.log('退款：按原单原额')
  {
    const u = await fresh('df_refund')
    const { res, q } = await order(u)
    assert.equal(await (await notifyGet(q)).text(), 'success')
    const r = await u.json(`/api/deposits/${res.id}/refund`, 'POST')
    assert.equal(r.status, 200, JSON.stringify(r.data))
    const call = refundCalls.find((x) => x.trade_no === `T-${res.id}`)
    assert.ok(call)
    assert.equal(call.money, '3.00')
    assert.equal((await myDep(u, res.id)).status, 'refunded')
    const twice = await u.json(`/api/deposits/${res.id}/refund`, 'POST')
    assert.equal(twice.status, 409)
    assert.equal(refundCalls.filter((x) => x.trade_no === `T-${res.id}`).length, 1)
    ok('退押金用 LDC 单号、下单金额退一次；LDC 回 code "1"（字符串）也算成功；不会退第二次')
  }

  console.log(`\n押金付款路径：${passed} 项通过`)
} finally {
  mock.close()
}
