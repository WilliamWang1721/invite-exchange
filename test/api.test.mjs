// 本地接口测试：node test/api.test.mjs
// 先跑：npx wrangler dev -c test/wrangler.test.jsonc --port 8799 --var LINUXDO_BASE:http://127.0.0.1:8800
// 脚本会自己在 8800 端口起一个假的 LinuxDO OAuth 服务。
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

// ---------- 假 LinuxDO ----------
const fakeUsers = {
  'code-good': { id: 1001, username: 'oauth_user', name: 'OAuth 用户', trust_level: 2, active: true, silenced: false, avatar_template: '/user_avatar/linux.do/oauth_user/{size}/1.png' },
  'code-silenced': { id: 1002, username: 'bad_user', trust_level: 2, active: true, silenced: true },
}
const tokens = {}
// 假 LINUX DO Credit：只记录请求，不会发出真的 LDC
const ldcCalls = []
const ldcSeen = new Set()
const ldcOrders = new Map() // out_trade_no → { trade_no, money }
let ldcLoseNext = 0 // 记下这笔但不回应（模拟到账了、回应丢了）
let ldcQueryFailNext = 0
const refundCalls = []
// 这些 LDC 单号退款时假装失败，测重试
const refundFail = new Set()
// 和 worker 里一样的易支付签名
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
const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (req.url === '/lpay/distribute' && req.method === 'POST') {
      const send = (status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
      if (req.headers.authorization !== 'Basic ' + Buffer.from('ldc-test:ldc-secret').toString('base64')) {
        return send(401, { error_msg: '凭证不对' })
      }
      const b = JSON.parse(body)
      if (ldcSeen.has(b.out_trade_no)) return send(400, { error_msg: '订单号重复' })
      if (b.username === 'poor') return send(400, { error_msg: '用户不存在' })
      ldcSeen.add(b.out_trade_no)
      ldcCalls.push(b)
      const trade_no = String(9000 + ldcCalls.length)
      ldcOrders.set(b.out_trade_no, { trade_no, money: Number(b.amount).toFixed(2) })
      if (ldcLoseNext > 0) {
        ldcLoseNext--
        return req.socket.destroy()
      }
      return send(200, { error_msg: '', data: { trade_no, out_trade_no: b.out_trade_no } })
    }
    if (req.url.startsWith('/epay/api.php?') && req.method === 'GET') {
      const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
      const send = (status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
      if (q.act !== 'order' || q.pid !== 'ldc-test' || q.key !== 'ldc-secret') return send(400, { code: -1, msg: '凭证不对' })
      if (ldcQueryFailNext > 0) {
        ldcQueryFailNext--
        return send(500, { code: -1, msg: 'LDC 维护中' })
      }
      const o = ldcOrders.get(q.out_trade_no)
      if (!o) return send(404, { code: -1, msg: '订单不存在' })
      return send(200, { code: 1, msg: '查询订单号成功！', trade_no: o.trade_no, out_trade_no: q.out_trade_no, money: o.money, status: 1 })
    }
    if (req.url === '/epay/api.php' && req.method === 'POST') {
      const p = Object.fromEntries(new URLSearchParams(body))
      const send = (obj) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
      if (p.act !== 'refund' || p.pid !== 'ldc-test' || p.key !== 'ldc-secret') return send({ code: -1, msg: '凭证不对' })
      if (refundCalls.some((r) => r.trade_no === p.trade_no)) return send({ code: -1, msg: '已经退过' })
      if (refundFail.has(p.trade_no)) return send({ code: -1, msg: 'LDC 余额不足' })
      refundCalls.push(p)
      return send({ code: 1, msg: '退款成功' })
    }
    if (req.url === '/oauth2/token' && req.method === 'POST') {
      const p = new URLSearchParams(body)
      const auth = req.headers.authorization
      const expected = 'Basic ' + Buffer.from('test-client:test-secret').toString('base64')
      if (auth !== expected || p.get('grant_type') !== 'authorization_code' || !fakeUsers[p.get('code')]) {
        res.writeHead(400).end('{}')
        return
      }
      const t = 'tok-' + p.get('code')
      tokens[t] = fakeUsers[p.get('code')]
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: t }))
      return
    }
    if (req.url === '/api/user') {
      const t = (req.headers.authorization ?? '').replace('Bearer ', '')
      if (!tokens[t]) return res.writeHead(401).end('{}')
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(tokens[t]))
      return
    }
    res.writeHead(404).end()
  })
})
await new Promise((r) => mock.listen(8800, '127.0.0.1', r))

// ---------- 带 Cookie 的客户端 ----------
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
    const res = await fetch(BASE + path, {
      redirect: 'manual',
      ...init,
      headers: { cookie: this.cookie(), ...(init.headers ?? {}) },
    })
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

try {
  assert.equal((await new Client().json('/api/products')).data.totals.users, 0)
  ok('没有注册用户时，广场注册用户数为 0')
  console.log('LinuxDO OAuth')
  {
    const c = new Client()
    const r = await c.raw('/api/auth/login')
    assert.equal(r.status, 302)
    const loc = new URL(r.headers.get('location'))
    assert.equal(loc.origin + loc.pathname, 'http://127.0.0.1:8800/oauth2/authorize')
    assert.equal(loc.searchParams.get('client_id'), 'test-client')
    assert.equal(loc.searchParams.get('response_type'), 'code')
    assert.equal(loc.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback`)
    const state = loc.searchParams.get('state')
    assert.ok(state && c.jar.oauth_state === state)
    ok('登录跳转到 LinuxDO，带 client_id / redirect_uri / state')

    const bad = await c.raw(`/api/auth/callback?code=code-good&state=wrong`)
    assert.match(bad.headers.get('location'), /login_error=state/)
    ok('state 不对时拒绝登录')

    await c.raw('/api/auth/login')
    const st = c.jar.oauth_state
    const cb = await c.raw(`/api/auth/callback?code=code-good&state=${st}`)
    assert.equal(cb.headers.get('location'), '/')
    const me = await c.json('/api/me')
    assert.equal(me.data.user.username, 'oauth_user')
    assert.equal(me.data.user.trust_level, 2)
    assert.equal(me.data.user.avatar_url, 'https://linux.do/user_avatar/linux.do/oauth_user/96/1.png')
    ok('换 token、取用户、建会话都成功')

    const c2 = new Client()
    await c2.raw('/api/auth/login')
    const cb2 = await c2.raw(`/api/auth/callback?code=code-silenced&state=${c2.jar.oauth_state}`)
    assert.match(cb2.headers.get('location'), /login_error=blocked/)
    ok('被禁言的 LinuxDO 账号不能登录')

    const out = await c.json('/api/auth/logout', 'POST')
    assert.equal(out.status, 200)
    assert.equal((await c.json('/api/me')).data.user, null)
    ok('退出登录后会话失效')
  }

  const alice = await new Client().devLogin('alice')
  const bob = await new Client().devLogin('bob')
  const newbie = await new Client().devLogin('newbie', 0)
  const boss = await new Client().devLogin('admin')
  // 这套测原来的分享、领取、押金规则，先关掉信用等级；信用机制在 test/trust.api.test.mjs 里测
  assert.equal((await boss.json('/api/admin/trust/settings', 'PUT', { enforce: false })).status, 200)

  console.log('注册用户统计')
  {
    const count = async (client = new Client()) => (await client.json('/api/products')).data.totals.users
    const before = await count()
    assert.equal(before, 5)
    const newcomer = await new Client().devLogin('registered_count')
    await newcomer.json('/api/auth/logout', 'POST')
    assert.equal(await count(), before + 1)
    await newcomer.devLogin('registered_count')
    await newcomer.json('/api/auth/logout', 'POST')
    assert.equal(await count(), before + 1)
    assert.equal(await count(boss), before + 1)
    ok('新用户计数增加，重复登录不重复计数；登录和未登录都能看到')
  }

  console.log('管理员和产品')
  {
    assert.equal((await alice.json('/api/me')).data.user.is_admin, false)
    assert.equal((await boss.json('/api/me')).data.user.is_admin, true)
    ok('ADMIN_USERNAMES 里的账号是管理员，其他人不是')

    assert.equal((await new Client().json('/api/admin/products', 'POST', { name: 'X' })).status, 401)
    const denied = await alice.json('/api/admin/products', 'POST', { name: 'Muse', mode: 'multi', max_uses: 3 })
    assert.equal(denied.status, 403)
    assert.equal((await alice.json('/api/admin/codes')).status, 403)
    assert.equal((await alice.json('/api/admin/users')).status, 403)
    ok('普通用户不能建产品，也看不到管理接口')

    const noProduct = await alice.json('/api/codes', 'POST', { product_key: 'muse', codes: 'X' })
    assert.equal(noProduct.status, 404)
    assert.equal(noProduct.data.error, 'no_product')
    ok('用户不能分享到不存在的产品，也不会自动新建产品')

    const mk = (b) => boss.json('/api/admin/products', 'POST', b)
    assert.equal((await mk({ name: ' Muse ', mode: 'multi', max_uses: 3, description: '每人一个码，可以给 3 人用' })).status, 200)
    assert.equal(
      (await mk({ name: 'ChatterFly', mode: 'single', max_codes_per_user: 3, code_pattern: 'CF-[A-Z0-9]{4}' })).status,
      200,
    )
    assert.equal((await mk({ name: '小豆', mode: 'single' })).status, 200)
    assert.equal((await mk({ name: 'muse', mode: 'single' })).data.error, 'exists')
    assert.equal((await mk({ name: 'Bad', mode: 'single', code_pattern: '([' })).data.error, 'bad_pattern')
    assert.equal((await mk({ name: 'Bad', mode: 'multi', max_uses: 0 })).data.error, 'bad_max_uses')
    ok('管理员能建两种模式的产品；重名、坏正则、次数不对都会被拒')

    const list = (await new Client().json('/api/products')).data.products
    const muse = list.find((p) => p.key === 'muse')
    assert.equal(muse.name, 'Muse')
    assert.equal(muse.mode, 'multi')
    assert.equal(muse.max_uses, 3)
    assert.equal(muse.available, 0)
    ok('管理员建好的产品立刻出现在广场上，还没有码')
  }

  console.log('一次性码（ChatterFly 这类）')
  {
    const anon = new Client()
    assert.equal((await anon.json('/api/codes', 'POST', { product_key: 'chatterfly', codes: 'CF-AAAA' })).status, 401)
    ok('没登录不能分享')

    const noOrigin = await alice.raw('/api/codes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product_key: 'chatterfly', codes: 'CF-AAAA' }),
    })
    assert.equal(noOrigin.status, 403)
    ok('跨站请求（没有同源 Origin）被拒绝')

    const badFmt = await alice.json('/api/codes', 'POST', { product_key: 'chatterfly', codes: 'CF-AAAA\nhello' })
    assert.equal(badFmt.data.error, 'bad_format')
    ok('不符合产品格式的码放不进去')

    const r = await alice.json('/api/codes', 'POST', {
      product_key: 'chatterfly',
      codes: 'CF-0001\nCF-0002\nCF-0002\n\nCF-0003',
      note: '选中国区',
    })
    assert.equal(r.status, 200)
    assert.equal(r.data.added, 3)
    ok('一次分享多个码，重复行自动去掉')

    const over = await alice.json('/api/codes', 'POST', { product_key: 'chatterfly', codes: 'CF-0004' })
    assert.equal(over.data.error, 'code_limit')
    ok('每人最多放 3 个码，第 4 个被拒')

    const dup = await bob.json('/api/codes', 'POST', { product_key: 'chatterfly', codes: 'CF-0001\nCF-B001' })
    assert.equal(dup.data.added, 1)
    assert.equal(dup.data.duplicates, 1)
    ok('每个码唯一：别人已经放过的码不能重复放')

    const list = await new Client().json('/api/products')
    const cf = list.data.products.find((p) => p.key === 'chatterfly')
    assert.equal(cf.available, 4)
    assert.ok(!JSON.stringify(list.data).includes('CF-0001'))
    ok('广场只显示产品名和数量，看不到码本身')

    const low = await newbie.json('/api/claim', 'POST', { product_key: 'chatterfly' })
    assert.equal(low.status, 403)
    assert.equal(low.data.error, 'trust_level')
    ok('信任等级不够不能领')

    const got = await bob.json('/api/claim', 'POST', { product_key: 'chatterfly' })
    assert.equal(got.status, 200)
    assert.match(got.data.claim.code, /^CF-000[123]$/)
    assert.equal(got.data.claim.sharer_username, 'alice')
    ok('bob 领到的是 alice 的码，不会领到自己的')
    const bobCode = got.data.claim.code

    const again = await bob.json('/api/claim', 'POST', { product_key: 'chatterfly' })
    assert.equal(again.data.error, 'already_claimed')
    ok('同一个产品每人只能领一个')

    const shared = await alice.json('/api/my/shared')
    const row = shared.data.codes.find((c) => c.code === bobCode)
    assert.equal(row.status, 'claimed')
    assert.equal(row.used, 1)
    const who = shared.data.claimers.find((x) => x.code_id === row.id)
    assert.equal(who.username, 'bob')
    assert.equal(shared.data.summary.claimed, 1)
    ok('一次性码被领走就用完了，分享者能看到是谁领的')

    const claimed = await bob.json('/api/my/claimed')
    const cl = claimed.data.claims[0]
    assert.equal(cl.code, bobCode)
    assert.equal(cl.sharer_username, 'alice')
    assert.equal(cl.note, '选中国区')
    assert.equal((await bob.json(`/api/claims/${cl.id}/thanks`, 'POST')).status, 200)
    assert.equal((await bob.json(`/api/claims/${cl.id}/thanks`, 'POST')).status, 409)
    const shared2 = await alice.json('/api/my/shared')
    assert.equal(shared2.data.summary.thanks, 1)
    ok('领取人可以感谢一次，分享者看到感谢数 +1')

    const carol = await new Client().devLogin('carol')
    assert.equal((await carol.json(`/api/claims/${cl.id}/thanks`, 'POST')).status, 409)
    ok('别人不能替领取人点感谢')

    const avail = shared2.data.codes.find((c) => c.status === 'available')
    assert.equal((await bob.json(`/api/codes/${avail.id}`, 'DELETE')).status, 409)
    assert.equal((await alice.json(`/api/codes/${avail.id}`, 'DELETE')).status, 200)
    assert.equal((await alice.json(`/api/codes/${row.id}`, 'DELETE')).status, 409)
    ok('只能撤回自己还在池里的码，已用完的不能撤回')

    const room = await alice.json('/api/codes', 'POST', { product_key: 'chatterfly', codes: 'CF-0004' })
    assert.equal(room.data.added, 1)
    ok('撤回之后名额空出来，可以再放一个')
  }

  console.log('多人可用码（Muse 这类）')
  {
    const two = await alice.json('/api/codes', 'POST', { product_key: 'muse', codes: 'MUSE-A\nMUSE-A2' })
    assert.equal(two.data.error, 'one_code')
    const tooMany = await alice.json('/api/codes', 'POST', { product_key: 'muse', codes: 'MUSE-A', uses: 4 })
    assert.equal(tooMany.data.error, 'bad_uses')
    ok('每人只能放一个码，可用次数不能超过产品上限')

    assert.equal((await alice.json('/api/codes', 'POST', { product_key: 'muse', codes: 'MUSE-A' })).data.added, 1)
    assert.equal((await bob.json('/api/codes', 'POST', { product_key: 'muse', codes: 'MUSE-B', uses: 2 })).data.added, 1)
    const second = await alice.json('/api/codes', 'POST', { product_key: 'muse', codes: 'MUSE-A3' })
    assert.equal(second.data.error, 'has_code')
    ok('分享过一个码之后不能再放第二个')

    let muse = (await new Client().json('/api/products')).data.products.find((p) => p.key === 'muse')
    assert.equal(muse.available, 5)
    assert.equal(muse.available_codes, 2)
    ok('广场显示剩余可用次数（3 + 2 = 5）')

    const users = await Promise.all(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((u) => new Client().devLogin(u)))
    const codes = []
    for (const u of users.slice(0, 4)) {
      const r = await u.json('/api/claim', 'POST', { product_key: 'muse' })
      assert.equal(r.status, 200)
      codes.push(r.data.claim.code)
    }
    assert.equal(codes.filter((x) => x === 'MUSE-A').length, 2)
    assert.equal(codes.filter((x) => x === 'MUSE-B').length, 2)
    ok('随机轮流发：4 个人领，两个分享者各被用 2 次')

    const sharedA = await alice.json('/api/my/shared')
    const a = sharedA.data.codes.find((c) => c.code === 'MUSE-A')
    assert.equal(a.max_uses - a.used, 1)
    assert.equal(a.status, 'available')
    assert.equal(sharedA.data.claimers.filter((x) => x.code_id === a.id).length, 2)
    const sharedB = await bob.json('/api/my/shared')
    const b = sharedB.data.codes.find((c) => c.code === 'MUSE-B')
    assert.equal(b.status, 'claimed')
    ok('分享者看到剩余次数和每个用了码的人；用满的码自动标为用完')

    const r5 = await users[4].json('/api/claim', 'POST', { product_key: 'muse' })
    assert.equal(r5.data.claim.code, 'MUSE-A')
    const r6 = await users[5].json('/api/claim', 'POST', { product_key: 'muse' })
    assert.equal(r6.data.error, 'empty')
    ok('次数用完后不再发出')

    assert.equal((await bob.json(`/api/codes/${b.id}`, 'PATCH', { remaining: 1 })).status, 200)
    assert.equal((await bob.json(`/api/codes/${b.id}`, 'PATCH', { remaining: 99 })).data.error, 'bad_uses')
    assert.equal((await alice.json(`/api/codes/${b.id}`, 'PATCH', { remaining: 1 })).status, 404)
    muse = (await new Client().json('/api/products')).data.products.find((p) => p.key === 'muse')
    assert.equal(muse.available, 1) // 产品上限 3，bob 已被用 2 次，最多还能剩 1 次
    const r7 = await users[5].json('/api/claim', 'POST', { product_key: 'muse' })
    assert.equal(r7.data.claim.code, 'MUSE-B')
    ok('分享者可以改剩余次数（不超过产品上限），改完又能被领')

    const one = (await alice.json('/api/my/shared')).data.codes.find((c) => c.code === 'MUSE-A')
    assert.equal((await alice.json(`/api/codes/${one.id}`, 'PATCH', { remaining: 0 })).status, 200)
    const cfList = await alice.json('/api/my/shared')
    assert.equal(cfList.data.codes.find((c) => c.id === one.id).status, 'claimed')
    ok('剩余次数改成 0 就不再发出')

    const multiWd = await boss.json('/api/admin/products', 'POST', { name: 'Gamma', mode: 'multi', max_uses: 5 })
    assert.equal(multiWd.status, 200)
    await alice.json('/api/codes', 'POST', { product_key: 'gamma', codes: 'GAMMA-1' })
    const g = await users[0].json('/api/claim', 'POST', { product_key: 'gamma' })
    const gid = (await alice.json('/api/my/shared')).data.codes.find((c) => c.code === 'GAMMA-1').id
    assert.equal((await alice.json(`/api/codes/${gid}`, 'DELETE')).status, 200)
    const still = (await users[0].json('/api/my/claimed')).data.claims.find((c) => c.id === g.data.claim.id)
    assert.equal(still.code, 'GAMMA-1')
    ok('多人码用了一部分也能撤回，已经领到的人还能看到码')
  }

  console.log('管理员视图')
  {
    const all = await boss.json('/api/admin/codes')
    assert.equal(all.status, 200)
    assert.ok(all.data.codes.some((c) => c.code === 'MUSE-B' && c.sharer_username === 'bob'))
    const onlyAlice = await boss.json('/api/admin/codes?q=alice')
    assert.ok(onlyAlice.data.codes.length > 0 && onlyAlice.data.codes.every((c) => c.sharer_username === 'alice'))
    ok('管理员能看到所有人分享的码，并按用户或码搜索')

    const us = await boss.json('/api/admin/users')
    const al = us.data.users.find((u) => u.username === 'alice')
    assert.ok(al.codes >= 1 && al.given >= 1)
    assert.equal(us.data.users.find((u) => u.username === 'admin').is_admin, true)
    ok('管理员能看到所有注册用户和他们的分享、领取数')

    const target = all.data.codes.find((c) => c.code === 'CF-B001')
    assert.equal((await boss.json(`/api/admin/codes/${target.id}`, 'DELETE')).status, 200)
    assert.ok(!(await boss.json('/api/admin/codes')).data.codes.some((c) => c.code === 'CF-B001'))
    ok('管理员可以下架任何人的码')

    // 分页：一页几条、翻页不重复不漏、最多 200 条
    const p1 = (await boss.json('/api/admin/codes?limit=2&offset=0')).data
    assert.equal(p1.codes.length, 2)
    assert.equal(p1.has_more, true)
    assert.equal(p1.next_offset, 2)
    const walked = []
    for (let off = 0; ; ) {
      const r = (await boss.json(`/api/admin/codes?limit=3&offset=${off}`)).data
      walked.push(...r.codes)
      if (!r.has_more) break
      off = r.next_offset
    }
    const whole = (await boss.json('/api/admin/codes?limit=200')).data
    assert.equal(whole.has_more, false)
    assert.deepEqual(walked.map((c) => c.id), whole.codes.map((c) => c.id))
    assert.ok((await boss.json('/api/admin/codes?limit=99999&offset=-5')).data.codes.length <= 200)
    const u1 = (await boss.json('/api/admin/users?limit=1')).data
    assert.equal(u1.users.length, 1)
    assert.equal(u1.has_more, true)
    const ua = (await boss.json('/api/admin/users?q=lic')).data.users
    assert.ok(ua.some((u) => u.username === 'alice') && ua.every((u) => u.username.includes('lic') || (u.name ?? '').includes('lic')))
    const lite = (await boss.json('/api/admin/products?lite=1')).data.products
    assert.ok(lite.length > 0 && lite.every((p) => p.key && p.name && p.codes === undefined))
    assert.equal((await alice.json('/api/admin/summary')).status, 403)
    const sum = (await boss.json('/api/admin/summary')).data
    assert.equal(typeof sum.open_reports, 'number')
    assert.equal(typeof sum.pending_requests, 'number')
    ok('管理后台列表分页（翻页不重复不漏）、用户能搜、产品名轻量接口、标签数字只数个数')

    assert.equal((await boss.json('/api/admin/products/xiaodou', 'PATCH', { active: false })).status, 404)
    assert.equal((await boss.json('/api/admin/products/小豆', 'PATCH', { active: false })).status, 200)
    assert.ok(!(await new Client().json('/api/products')).data.products.some((p) => p.key === '小豆'))
    assert.equal((await alice.json('/api/codes', 'POST', { product_key: '小豆', codes: 'X' })).data.error, 'no_product')
    assert.equal((await boss.json('/api/admin/products/小豆', 'PATCH', { active: true })).status, 200)
    ok('管理员可以下架产品，下架后广场不显示、不能分享')

    const locked = await boss.json('/api/admin/products/muse', 'PATCH', { mode: 'single' })
    assert.equal(locked.data.error, 'mode_locked')
    assert.equal((await boss.json('/api/admin/products/muse', 'PATCH', { description: '新说明' })).status, 200)
    ok('已有码的产品不能改模式，其他设置可以改')
  }

  console.log('并发：20 个人同时抢')
  {
    const sharer = await new Client().devLogin('sharer')
    await sharer.json('/api/codes', 'POST', { product_key: '小豆', codes: ['XD-1', 'XD-2', 'XD-3', 'XD-4', 'XD-5'].join('\n') })
    const people = await Promise.all(Array.from({ length: 20 }, (_, i) => new Client().devLogin(`racer${i}`)))
    const results = await Promise.all(people.map((p) => p.json('/api/claim', 'POST', { product_key: '小豆' })))
    const wins = results.filter((r) => r.status === 200).map((r) => r.data.claim.code)
    assert.equal(wins.length, 5)
    assert.equal(new Set(wins).size, 5)
    assert.ok(results.filter((r) => r.status !== 200).every((r) => r.data.error === 'empty'))
    ok('一次性码：正好 5 人领到，5 个码互不相同，其余 15 人提示已领完')

    await boss.json('/api/admin/products', 'POST', { name: 'Delta', mode: 'multi', max_uses: 5 })
    await sharer.json('/api/codes', 'POST', { product_key: 'delta', codes: 'DELTA-1' })
    const r2 = await Promise.all(people.map((p) => p.json('/api/claim', 'POST', { product_key: 'delta' })))
    assert.equal(r2.filter((r) => r.status === 200).length, 5)
    const d = (await sharer.json('/api/my/shared')).data.codes.find((c) => c.code === 'DELTA-1')
    assert.equal(d.used, 5)
    assert.equal(d.status, 'claimed')
    ok('多人码：可用 5 次，20 人同时抢正好 5 人拿到，不会超发')
  }

  console.log('防刷')
  {
    for (const n of ['Bulk', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6']) {
      await boss.json('/api/admin/products', 'POST', { name: n, mode: 'single' })
    }
    const sh = await new Client().devLogin('bulk')
    const codes = Array.from({ length: 20 }, (_, i) => `B-${i}`).join('\n')
    const big = await sh.json('/api/codes', 'POST', { product_key: 'bulk', codes: codes + '\nB-extra' })
    assert.equal(big.data.error, 'too_many')
    ok('一次最多放 20 个')
    for (const n of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) {
      await sh.json('/api/codes', 'POST', { product_key: n, codes: `${n}-a\n${n}-b` })
    }
    const lim = await sh.json('/api/codes', 'POST', { product_key: 'bulk', codes })
    assert.equal(lim.data.error, 'share_limit')
    ok('24 小时分享上限生效')

    const grabber = await new Client().devLogin('grabber')
    const got = []
    for (const n of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) {
      got.push(await grabber.json('/api/claim', 'POST', { product_key: n }))
    }
    assert.equal(got.filter((r) => r.status === 200).length, 5)
    assert.equal(got[5].data.error, 'claim_limit')
    ok('24 小时领取上限（5 个）生效')
  }

  console.log('LDC 奖励（假 LDC 服务，不会真的发）')
  {
    assert.equal((await alice.json('/api/admin/settings')).status, 403)
    const st = (await boss.json('/api/admin/settings')).data
    assert.equal(st.settings.ldc_enabled, false)
    assert.equal(st.ldc_configured, true)
    ok('LDC 默认关闭；只有管理员能看设置')

    await boss.json('/api/admin/products', 'POST', { name: 'Echo', mode: 'single' })
    await boss.json('/api/admin/products', 'POST', { name: 'Fox', mode: 'multi', max_uses: 3 })
    const giver = await new Client().devLogin('giver')
    const takers = await Promise.all(Array.from({ length: 10 }, (_, i) => new Client().devLogin(`taker${i}`)))
    const claim = async (who, key) => {
      const r = await who.json('/api/claim', 'POST', { product_key: key })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      return r.data.claim
    }
    const codeId = async (who, code) => (await who.json('/api/my/shared')).data.codes.find((c) => c.code === code).id
    const payouts = async (status = 'all') => (await boss.json(`/api/admin/payouts?status=${status}`)).data.payouts
    const run = async () => (await boss.json('/api/admin/payouts/run', 'POST')).data

    await giver.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-1' })
    await claim(takers[0], 'echo')
    assert.equal((await payouts()).length, 0)
    assert.equal((await new Client().json('/api/products')).data.products.find((p) => p.key === 'echo').share_reward_cents, 0)
    ok('关闭时领取不产生奖励，广场也不显示奖励')

    assert.equal((await boss.json('/api/admin/settings', 'PUT', { claim_reward_cents: -1 })).data.error, 'bad_amount')
    const put = await boss.json('/api/admin/settings', 'PUT', {
      ldc_enabled: true,
      share_reward_cents: 100,
      claim_reward_cents: 50,
      daily_cap_cents: 1000,
      hold_hours: 0,
    })
    assert.equal(put.status, 200)
    assert.equal((await boss.json('/api/admin/products/echo', 'PATCH', { claim_reward_cents: 'x' })).data.error, 'bad_reward')
    assert.equal((await boss.json('/api/admin/products/echo', 'PATCH', { claim_reward_cents: 20 })).status, 200)
    const sq = (await new Client().json('/api/products')).data.products
    assert.deepEqual(
      [sq.find((p) => p.key === 'echo'), sq.find((p) => p.key === 'fox')].map((p) => [p.share_reward_cents, p.claim_reward_cents]),
      [
        [100, 20],
        [100, 50],
      ],
    )
    ok('管理员能开启 LDC、设全站金额，单个产品可以覆盖；广场显示实际奖励')

    await giver.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-2' })
    await giver.json('/api/codes', 'POST', { product_key: 'fox', codes: 'FOX-1', uses: 3 })
    await claim(takers[1], 'echo')
    await claim(takers[2], 'fox')
    await claim(takers[3], 'fox')
    const fox1 = await codeId(giver, 'FOX-1')
    const ps = await payouts()
    assert.equal(ps.length, 5)
    assert.equal(ps.filter((p) => p.id === `share-${fox1}`).length, 1)
    assert.ok(ps.every((p) => p.status === 'pending' && p.sharer_username === 'giver'))
    ok('一次性码：贡献 + 领取各一笔；多人码：贡献奖励只记一次，每次领取一笔')

    const r1 = await run()
    assert.equal(r1.sent, 5)
    assert.equal(ldcCalls.length, 5)
    assert.ok(ldcCalls.every((b) => b.username === 'giver' && typeof b.user_id === 'number' && b.out_trade_no))
    assert.deepEqual(ldcCalls.map((b) => b.amount).sort(), [0.2, 0.5, 0.5, 1, 1])
    assert.equal((await run()).sent, 0)
    assert.equal(ldcCalls.length, 5)
    const mine = (await giver.json('/api/my/shared')).data
    assert.equal(mine.summary.rewarded_cents, 320)
    assert.equal(mine.payouts.filter((p) => p.status === 'sent').length, 5)
    ok('到期奖励通过 LDC 分发接口发给分享者；再跑一次不会重复发；分享者能看到收到多少')

    const poor = await new Client().devLogin('poor')
    await poor.json('/api/codes', 'POST', { product_key: 'fox', codes: 'FOX-P', uses: 1 })
    await claim(takers[4], 'fox')
    const r2 = await run()
    assert.equal(r2.failed, 2, JSON.stringify(r2))
    const failed = await payouts('failed')
    assert.equal(failed.length, 2)
    assert.equal(failed[0].error, '用户不存在')
    assert.equal((await boss.json(`/api/admin/payouts/${failed[0].id}/retry`, 'POST')).status, 200)
    assert.equal((await run()).failed, 1)
    assert.equal((await boss.json(`/api/admin/payouts/${failed[1].id}/cancel`, 'POST')).status, 200)
    assert.equal((await boss.json(`/api/admin/payouts/${failed[1].id}/retry`, 'POST')).data.error, 'not_retryable')
    ok('LDC 拒绝时记为失败并显示原因，管理员可以重试或取消')

    await boss.json('/api/admin/settings', 'PUT', { daily_cap_cents: 320 })
    await giver.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-3' })
    await claim(takers[5], 'echo')
    const r3 = await run()
    assert.equal(r3.sent, 0)
    assert.equal(r3.waiting, 2)
    await boss.json('/api/admin/settings', 'PUT', { daily_cap_cents: 1000 })
    assert.equal((await run()).sent, 2)
    ok('超过全站 24 小时上限的先不发，调高上限后补发')

    await boss.json('/api/admin/settings', 'PUT', { hold_hours: 24 })
    await giver.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-4' })
    const c7 = await claim(takers[6], 'echo')
    assert.equal((await run()).sent, 0)
    const echo4 = await codeId(giver, 'ECHO-4')
    assert.equal((await payouts('pending')).filter((p) => p.code_id === echo4).length, 2)
    ok('观察期内不发')

    assert.equal((await takers[1].json(`/api/claims/${c7.id}/report`, 'POST', {})).status, 404)
    assert.equal((await takers[6].json(`/api/claims/${c7.id}/report`, 'POST', { reason: '提示邀请码无效' })).status, 200)
    assert.equal((await takers[6].json(`/api/claims/${c7.id}/report`, 'POST', {})).data.error, 'already_reported')
    assert.equal((await payouts('held')).filter((p) => p.code_id === echo4).length, 2)
    const shared = (await giver.json('/api/my/shared')).data.codes.find((c) => c.id === echo4)
    assert.equal(shared.reports_open, 1)
    ok('只有领取人能反馈无效；反馈后这个码的奖励被扣下，分享者能看到有反馈')

    const reports = (await boss.json('/api/admin/reports')).data.reports
    const openBefore = (await boss.json('/api/admin/summary')).data.open_reports
    assert.equal(openBefore, reports.length)
    const rep = reports.find((r) => r.code_id === echo4)
    assert.equal(rep.reason, '提示邀请码无效')
    assert.equal(rep.held_cents, 120)
    assert.equal((await alice.json(`/api/admin/reports/${rep.id}/resolve`, 'POST', { action: 'confirm' })).status, 403)
    assert.equal((await boss.json(`/api/admin/reports/${rep.id}/resolve`, 'POST', { action: 'confirm' })).status, 200)
    assert.equal((await boss.json('/api/admin/summary')).data.open_reports, openBefore - 1)
    {
      const lean = (await boss.json('/api/admin/settings?stats=0')).data
      assert.ok(lean.settings && lean.stats === undefined)
      assert.ok((await boss.json('/api/admin/payouts?limit=1')).data.stats)
      assert.equal((await boss.json('/api/admin/payouts?limit=1&offset=1')).data.stats, undefined)
    }
    assert.equal((await payouts('canceled')).filter((p) => p.code_id === echo4).length, 2)
    const myc = (await takers[6].json('/api/my/claimed')).data.claims.find((x) => x.id === c7.id)
    assert.ok(myc.void_at)
    assert.equal(myc.report_status, 'confirmed')
    assert.ok(!(await giver.json('/api/my/shared')).data.codes.some((c) => c.id === echo4))
    await giver.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-5' })
    assert.equal((await claim(takers[6], 'echo')).code, 'ECHO-5')
    ok('管理员确认无效：撤下码、取消奖励、领取作废，反馈人可以再领一个')

    const c8 = await claim(takers[7], 'fox')
    assert.equal(c8.code, 'FOX-1')
    await takers[7].json(`/api/claims/${c8.id}/report`, 'POST', { reason: '不确定' })
    const rep2 = (await boss.json('/api/admin/reports')).data.reports.find((r) => r.claim_id === c8.id)
    assert.equal((await boss.json(`/api/admin/reports/${rep2.id}/resolve`, 'POST', { action: 'dismiss' })).status, 200)
    assert.equal((await payouts('pending')).filter((p) => p.code_id === fox1).length, 1)
    ok('管理员驳回反馈：扣下的奖励恢复待发')

    assert.equal((await boss.json(`/api/admin/codes/${fox1}`, 'DELETE')).status, 200)
    assert.equal((await payouts('pending')).filter((p) => p.code_id === fox1).length, 0)
    ok('管理员撤下码时，没发的奖励一起取消')

    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: false, hold_hours: 0 })
    const before = ldcCalls.length
    await giver.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-6' })
    await claim(takers[8], 'echo')
    assert.equal((await run()).enabled, false)
    assert.equal(ldcCalls.length, before)
    ok('关闭后既不记新奖励也不发')
  }

  console.log('测试账号')
  {
    const anon = new Client()
    const usersBefore = (await anon.json('/api/products')).data.totals.users
    assert.equal((await anon.json('/api/me')).data.test_login, true)
    const bad = await anon.json('/api/auth/test-login', 'POST', { password: 'nope' })
    assert.equal(bad.status, 403)
    assert.equal((await anon.json('/api/me')).data.user, null)
    ok('密码不对不能登录测试账号')

    const tu = new Client()
    assert.equal((await tu.json('/api/auth/test-login', 'POST', { password: 'test-pass' })).status, 200)
    const me2 = (await tu.json('/api/me')).data.user
    assert.equal(me2.username, '测试用户')
    assert.equal(me2.is_admin, false)
    assert.equal((await tu.json('/api/admin/settings')).status, 403)
    assert.equal((await tu.json('/api/admin/users')).status, 403)
    // 以前的 account: 'admin' 参数不再有用，还是普通测试用户
    const ta = new Client()
    await ta.json('/api/auth/test-login', 'POST', { password: 'test-pass', account: 'admin' })
    const me = (await ta.json('/api/me')).data.user
    assert.equal(me.username, '测试用户')
    assert.equal(me.is_admin, false)
    assert.equal((await anon.json('/api/products')).data.totals.users, usersBefore)
    ok('内置测试账号不计入注册用户数')
    ok('测试账号只有一个普通用户，进不了管理页')

    const users = (await boss.json('/api/admin/users')).data.users
    assert.ok(users.find((u) => u.username === '测试用户').is_test)
    assert.ok(!users.some((u) => u.username === '测试管理员'))
    ok('管理页的用户列表标出测试账号')

    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: true, hold_hours: 0 })
    await tu.json('/api/codes', 'POST', { product_key: 'echo', codes: 'ECHO-T' })
    const t9 = await new Client().devLogin('taker9')
    assert.equal((await t9.json('/api/claim', 'POST', { product_key: 'echo' })).data.claim.code, 'ECHO-T')
    const tid = (await tu.json('/api/my/shared')).data.codes.find((c) => c.code === 'ECHO-T').id
    assert.equal((await boss.json('/api/admin/payouts')).data.payouts.filter((p) => p.code_id === tid).length, 0)
    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: false })
    ok('测试账号分享的码被领取，不会记 LDC 奖励')
  }

  console.log('立即发放（跳过观察期）')
  {
    await boss.json('/api/admin/products', 'POST', { name: 'Quick', mode: 'single' })
    await boss.json('/api/admin/settings', 'PUT', {
      ldc_enabled: true,
      share_reward_cents: 100,
      claim_reward_cents: 0,
      daily_cap_cents: 1_000_000,
      hold_hours: 24,
    })
    const vip = await new Client().devLogin('vip')
    const other = await new Client().devLogin('other-sharer')
    const vipId = (await vip.json('/api/me')).data.user.id
    const shareRes = await vip.json('/api/codes', 'POST', { product_key: 'quick', codes: 'G-1\nG-2\nG-3' })
    assert.equal(shareRes.status, 200, JSON.stringify(shareRes.data))
    for (let i = 0; i < 3; i++) {
      const r = await (await new Client().devLogin(`gtaker${i}`)).json('/api/claim', 'POST', { product_key: 'quick' })
      assert.equal(r.status, 200, JSON.stringify(r.data))
    }
    await other.json('/api/codes', 'POST', { product_key: 'quick', codes: 'G-9' })
    await (await new Client().devLogin('gtaker9')).json('/api/claim', 'POST', { product_key: 'quick' })
    const list = async () =>
      (await boss.json('/api/admin/payouts')).data.payouts.filter((p) => p.product === 'Quick')
    const vipPayouts = (await list()).filter((p) => p.sharer_username === 'vip')
    assert.equal(vipPayouts.length, 3)
    assert.ok(vipPayouts.every((p) => p.status === 'pending' && p.due_at > Date.now() + 23 * 3600 * 1000))
    const before = ldcCalls.length
    await boss.json('/api/admin/payouts/run', 'POST')
    assert.equal(ldcCalls.length, before)
    ok('观察期 24 小时内，普通发放不会发')

    assert.equal((await vip.json(`/api/admin/payouts/${vipPayouts[0].id}/send-now`, 'POST')).status, 403)
    const one = await boss.json(`/api/admin/payouts/${vipPayouts[0].id}/send-now`, 'POST')
    assert.equal(one.status, 200)
    assert.equal(one.data.sent, 1)
    assert.equal(ldcCalls.length, before + 1)
    assert.equal(ldcCalls.at(-1).out_trade_no, vipPayouts[0].id)
    assert.equal((await boss.json(`/api/admin/payouts/${vipPayouts[0].id}/send-now`, 'POST')).status, 409)
    ok('管理员对单笔立即发放：马上发出，只发这一笔，发过的不能再发')

    const users = (await boss.json('/api/admin/users')).data.users
    const vu = users.find((u) => u.username === 'vip')
    assert.equal(vu.unpaid_cents, 200)
    assert.equal(vu.sent_cents, 100)
    const all = await boss.json(`/api/admin/users/${vipId}/send-now`, 'POST')
    assert.equal(all.status, 200)
    assert.equal(all.data.sent, 2)
    assert.equal(ldcCalls.length, before + 3)
    assert.ok(ldcCalls.slice(before).every((b) => b.username === 'vip'))
    const otherP = (await list()).find((p) => p.sharer_username === 'other-sharer')
    assert.equal(otherP.status, 'pending')
    assert.equal((await boss.json(`/api/admin/users/${vipId}/send-now`, 'POST')).status, 404)
    ok('管理员对某个用户立即发放：发完他所有待发的奖励，别人的不受影响')

    // 有人反馈无效的不能立即发
    const gclaim = (await (await new Client().devLogin('gtaker9')).json('/api/my/claimed')).data.claims[0]
    const g9 = await new Client().devLogin('gtaker9')
    await g9.json(`/api/claims/${gclaim.id}/report`, 'POST', { reason: '不能用' })
    const held = await boss.json(`/api/admin/payouts/${otherP.id}/send-now`, 'POST')
    assert.equal(held.status, 409)
    assert.equal(held.data.error, 'held')
    ok('有人反馈无效、被扣下的奖励不能立即发')

    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: false })
    const off = await boss.json(`/api/admin/users/${vipId}/send-now`, 'POST')
    assert.equal(off.status, 409)
    assert.equal(off.data.error, 'ldc_disabled')
    ok('LDC 奖励关闭时不能立即发放')
  }

  console.log('LDC 回应丢失、重复单（假 LDC 服务）')
  {
    await boss.json('/api/admin/products', 'POST', { name: 'Lost', mode: 'single' })
    await boss.json('/api/admin/settings', 'PUT', {
      ldc_enabled: true,
      share_reward_cents: 100,
      claim_reward_cents: 0,
      daily_cap_cents: 1_000_000,
      hold_hours: 0,
    })
    const sharer = await new Client().devLogin('lost-sharer')
    await sharer.json('/api/codes', 'POST', { product_key: 'lost', codes: 'L-1' })
    const r1 = await (await new Client().devLogin('ltaker0')).json('/api/claim', 'POST', { product_key: 'lost' })
    assert.equal(r1.status, 200, JSON.stringify(r1.data))
    const mine = async () => (await boss.json('/api/admin/payouts')).data.payouts.filter((p) => p.product === 'Lost')
    const before = ldcCalls.length
    ldcLoseNext = 1
    const run1 = (await boss.json('/api/admin/payouts/run', 'POST')).data
    assert.equal(run1.sent, 1, JSON.stringify(run1))
    const p1 = (await mine())[0]
    assert.equal(p1.status, 'sent')
    assert.equal(p1.trade_no, ldcOrders.get(p1.id).trade_no)
    assert.equal(ldcCalls.length, before + 1)
    ok('奖励到账但 LDC 回应丢了：查单确认已到账，记为已发')

    await sharer.json('/api/codes', 'POST', { product_key: 'lost', codes: 'L-2' })
    const r2 = await (await new Client().devLogin('ltaker1')).json('/api/claim', 'POST', { product_key: 'lost' })
    assert.equal(r2.status, 200, JSON.stringify(r2.data))
    ldcLoseNext = 1
    ldcQueryFailNext = 1
    assert.equal((await boss.json('/api/admin/payouts/run', 'POST')).data.failed, 1)
    const p2 = (await mine()).find((p) => p.status === 'failed')
    assert.ok(p2 && /连不上 LDC/.test(p2.error), JSON.stringify(p2))
    assert.equal(ldcCalls.length, before + 2)
    assert.equal((await boss.json(`/api/admin/payouts/${p2.id}/retry`, 'POST')).status, 200)
    assert.equal((await boss.json('/api/admin/payouts/run', 'POST')).data.sent, 1)
    assert.equal((await mine()).find((p) => p.id === p2.id).status, 'sent')
    assert.equal(ldcCalls.length, before + 2)
    assert.equal(ldcCalls.filter((b) => b.out_trade_no === p2.id).length, 1)
    ok('重试时 LDC 回重复单：查单确认已到账就记为已发，钱只发了一次')

    await boss.json('/api/admin/settings', 'PUT', { ldc_enabled: false })
  }

  console.log('申请新产品')
  {
    const pr = await new Client().devLogin('requester')
    const pr2 = await new Client().devLogin('requester2')
    assert.equal((await new Client().json('/api/product-requests', 'POST', { name: 'Zed' })).status, 401)
    assert.equal((await pr.json('/api/product-requests', 'POST', { name: '' })).status, 400)
    const dup = await pr.json('/api/product-requests', 'POST', { name: 'echo' })
    assert.equal(dup.status, 409)
    assert.equal(dup.data.error, 'exists')
    ok('没登录不能申请；广场上已有的产品不能再申请')

    const a = await pr.json('/api/product-requests', 'POST', {
      name: ' Zed  AI ',
      mode: 'multi',
      max_uses: 10,
      description: '注册时填码，双方都加额度',
    })
    assert.equal(a.status, 200)
    const same = await pr2.json('/api/product-requests', 'POST', { name: 'zed ai' })
    assert.equal(same.status, 409)
    assert.equal(same.data.error, 'already_requested')
    ok('提交申请；同一个产品同时只能有一条待审核')

    await pr.json('/api/product-requests', 'POST', { name: 'Req B' })
    await pr.json('/api/product-requests', 'POST', { name: 'Req C' })
    const over = await pr.json('/api/product-requests', 'POST', { name: 'Req D' })
    assert.equal(over.status, 429)
    ok('每人同时最多 3 条待审核')

    const mine = (await pr.json('/api/my/product-requests')).data.requests
    assert.equal(mine.length, 3)
    assert.equal(mine.find((r) => r.id === a.data.id).name, 'Zed AI')
    const c = mine.find((r) => r.name === 'Req C')
    assert.equal((await pr2.json(`/api/product-requests/${c.id}`, 'DELETE')).status, 404)
    assert.equal((await pr.json(`/api/product-requests/${c.id}`, 'DELETE')).status, 200)
    assert.equal((await pr.json('/api/product-requests', 'POST', { name: 'Req D' })).status, 200)
    ok('申请人能看到自己的申请，能撤回，别人撤不了')

    assert.equal((await pr.json('/api/admin/product-requests')).status, 403)
    const pending = (await boss.json('/api/admin/product-requests')).data.requests
    assert.ok(pending.some((r) => r.id === a.data.id && r.username === 'requester'))
    assert.equal((await pr.json(`/api/admin/product-requests/${a.data.id}/approve`, 'POST', {})).status, 403)
    ok('只有管理员能看和审核申请')

    const ok1 = await boss.json(`/api/admin/product-requests/${a.data.id}/approve`, 'POST', {
      admin_note: '已上架',
      share_reward_cents: 200,
    })
    assert.equal(ok1.status, 200)
    const prods = (await pr.json('/api/products')).data.products
    const zed = prods.find((p) => p.key === ok1.data.key)
    assert.equal(zed.name, 'Zed AI')
    assert.equal(zed.mode, 'multi')
    assert.equal(zed.max_uses, 10)
    const again = await boss.json(`/api/admin/product-requests/${a.data.id}/approve`, 'POST', {})
    assert.equal(again.status, 404)
    const mine2 = (await pr.json('/api/my/product-requests')).data.requests
    const done = mine2.find((r) => r.id === a.data.id)
    assert.equal(done.status, 'approved')
    assert.equal(done.admin_note, '已上架')
    ok('管理员通过：按申请建好产品（多人可用、10 次），可以改设置，申请人看到已通过')

    const b = mine2.find((r) => r.name === 'Req B')
    assert.equal((await boss.json(`/api/admin/product-requests/${b.id}/reject`, 'POST', { note: '太冷门' })).status, 200)
    const rej = (await pr.json('/api/my/product-requests')).data.requests.find((r) => r.id === b.id)
    assert.equal(rej.status, 'rejected')
    assert.equal(rej.admin_note, '太冷门')
    assert.ok(!(await pr.json('/api/products')).data.products.some((p) => p.name === 'Req B'))
    assert.equal((await pr2.json('/api/product-requests', 'POST', { name: 'Req B' })).status, 200)
    ok('管理员拒绝：不建产品，申请人看到理由；拒绝后别人可以再申请')
  }

  console.log('接力押金（假 LDC 服务，不会真的扣款退款）')
  {
    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: true, relay_deposit_cents: 300, hold_hours: 0 })
    assert.equal((await boss.json('/api/admin/products', 'POST', { name: 'Relay', mode: 'single', relay_required: true })).status, 200)
    const s0 = await new Client().devLogin('relay0')
    const r1 = await new Client().devLogin('relay1')
    const r2 = await new Client().devLogin('relay2')
    const r3 = await new Client().devLogin('relay3')
    const r4 = await new Client().devLogin('relay4')
    const key = (await r1.json('/api/products')).data.products.find((p) => p.name === 'Relay').key
    assert.equal((await s0.json('/api/codes', 'POST', { product_key: key, codes: 'RELAY-0' })).status, 200)
    const prod = (await r1.json('/api/products')).data.products.find((p) => p.key === key)
    assert.equal(prod.deposit_cents, 300)
    assert.equal(prod.has_deposit, 0)
    const noDep = await r1.json('/api/claim', 'POST', { product_key: key })
    assert.equal(noDep.status, 402)
    assert.equal(noDep.data.error, 'deposit_required')
    assert.equal((await r1.json('/api/products/quick/deposit', 'POST')).status, 409)
    ok('要接力的产品：没付押金不能领，不要接力的产品不收押金')

    // 付押金：拿到 LDC 付款链接，模拟 LDC 回调
    const pay = async (cl) => {
      const r = await cl.json(`/api/products/${key}/deposit`, 'POST')
      assert.equal(r.status, 200, JSON.stringify(r.data))
      const u = new URL(r.data.url)
      assert.equal(u.pathname, '/epay/pay/submit.php')
      const q = Object.fromEntries(u.searchParams)
      assert.equal(q.money, '3.00')
      assert.equal(q.pid, 'ldc-test')
      assert.equal(q.sign, epaySign(q, 'ldc-secret'))
      return q
    }
    const notify = (q, extra = {}) => {
      const n = { pid: q.pid, trade_no: `T-${q.out_trade_no}`, out_trade_no: q.out_trade_no, type: 'epay', name: q.name, money: q.money, trade_status: 'TRADE_SUCCESS', ...extra }
      n.sign_type = 'MD5'
      n.sign = extra.sign ?? epaySign(n, 'ldc-secret')
      return fetch(`${BASE}/api/ldc/notify?${new URLSearchParams(n)}`)
    }
    const q1 = await pay(r1)
    assert.equal((await notify(q1, { sign: 'bad' })).status, 400)
    assert.equal((await notify(q1, { money: '0.01' })).status, 400)
    assert.equal((await r1.json('/api/claim', 'POST', { product_key: key })).status, 402)
    const okN = await notify(q1)
    assert.equal(okN.status, 200)
    assert.equal(await okN.text(), 'success')
    assert.equal(await (await notify(q1)).text(), 'success')
    assert.equal((await r1.json('/api/my/deposits')).data.deposits.length, 1)
    assert.equal((await r1.json(`/api/products/${key}/deposit`, 'POST')).data.error, 'has_deposit')
    ok('付押金：签名正确、金额对得上才记为已付，重复回调不重复记')

    const c1 = await r1.json('/api/claim', 'POST', { product_key: key })
    assert.equal(c1.status, 200, JSON.stringify(c1.data))
    assert.equal(c1.data.claim.deposit_cents, 300)
    let mine = (await r1.json('/api/my/claimed')).data.claims.find((x) => x.product_key === key || x.code === 'RELAY-0')
    assert.equal(mine.deposit_status, 'used')
    assert.equal(mine.relayed, 0)
    const waiting = (await r2.json('/api/products')).data.products.find((p) => p.key === key)
    assert.equal(waiting.available, 0)
    assert.equal(waiting.waiting_relays, 1)
    const sh1 = await r1.json('/api/codes', 'POST', { product_key: key, codes: 'RELAY-1' })
    assert.equal(sh1.data.relayed, 1)
    ok('付了押金就能领；领到后放回自己的码，记为接力')

    assert.equal((await r2.json('/api/products')).data.products.find((p) => p.key === key).waiting_relays, 0)
    const before = refundCalls.length
    await boss.json('/api/admin/deposits/run', 'POST')
    assert.equal(refundCalls.length, before)
    await notify(await pay(r2))
    const c2 = await r2.json('/api/claim', 'POST', { product_key: key })
    assert.equal(c2.data.claim.code, 'RELAY-1')
    assert.equal((await r1.json('/api/my/deposits')).data.deposits[0].status, 'refund_due')
    const run = await boss.json('/api/admin/deposits/run', 'POST')
    assert.equal(run.data.refunded, 1)
    assert.equal(refundCalls.length, before + 1)
    assert.equal(refundCalls.at(-1).trade_no, `T-${q1.out_trade_no}`)
    assert.equal(refundCalls.at(-1).money, '3.00')
    assert.equal((await r1.json('/api/my/deposits')).data.deposits[0].status, 'refunded')
    assert.equal((await boss.json('/api/admin/deposits/run', 'POST')).data.refunded, 0)
    ok('放回的码被别人领走、过了观察期：押金原路退回，只退一次')

    // 没用上的押金自己退；撤回接力码后押金不退
    const sh2 = await r2.json('/api/codes', 'POST', { product_key: key, codes: 'RELAY-2' })
    assert.equal(sh2.data.relayed, 1)
    await notify(await pay(r3))
    const d3 = (await r3.json('/api/my/deposits')).data.deposits[0]
    assert.equal((await r2.json(`/api/deposits/${d3.id}/refund`, 'POST')).status, 404)
    assert.equal((await r3.json(`/api/deposits/${d3.id}/refund`, 'POST')).status, 200)
    assert.equal((await r3.json('/api/my/deposits')).data.deposits[0].status, 'refunded')
    const d2 = (await r2.json('/api/my/deposits')).data.deposits[0]
    assert.equal((await r2.json(`/api/deposits/${d2.id}/refund`, 'POST')).data.error, 'not_refundable')
    const code2 = (await r2.json('/api/my/shared')).data.codes.find((x) => x.code === 'RELAY-2')
    assert.equal((await r2.json(`/api/codes/${code2.id}`, 'DELETE')).status, 200)
    assert.equal((await r2.json('/api/my/deposits')).data.deposits[0].relayed, 0)
    ok('没用上的押金可以自己退；撤回接力码后要重新放回才能退')

    // 接力的码被确认无效：领的人押金回到已付，接力的人要重新放回
    assert.equal((await r2.json('/api/codes', 'POST', { product_key: key, codes: 'RELAY-3' })).data.relayed, 1)
    await notify(await pay(r4))
    const c4 = await r4.json('/api/claim', 'POST', { product_key: key })
    assert.equal(c4.data.claim.code, 'RELAY-3')
    assert.equal((await r2.json('/api/my/deposits')).data.deposits[0].status, 'refund_due')
    assert.equal((await r4.json(`/api/claims/${c4.data.claim.id}/report`, 'POST', { reason: '不能用' })).status, 200)
    const beforeR = refundCalls.length
    await boss.json('/api/admin/deposits/run', 'POST')
    assert.equal(refundCalls.length, beforeR)
    const rep = (await boss.json('/api/admin/reports')).data.reports.find((x) => x.claim_id === c4.data.claim.id || x.code === 'RELAY-3')
    assert.equal((await boss.json(`/api/admin/reports/${rep.id}/resolve`, 'POST', { action: 'confirm' })).status, 200)
    const dep2 = (await r2.json('/api/my/deposits')).data.deposits[0]
    assert.equal(dep2.status, 'used')
    assert.equal(dep2.relayed, 0)
    assert.equal((await r4.json('/api/my/deposits')).data.deposits[0].status, 'paid')
    // 领到假码的人排到排队最前面：下一个轮到排队的码先给 TA
    assert.equal((await r4.json('/api/my/deposits')).data.deposits[0].queued, 1)
    ok('有人反馈接力码无效、管理员确认后：押金不退，接力的人要重新放回；领到无效码的人押金回到已付')

    const adm = (await boss.json('/api/admin/deposits')).data.deposits
    assert.ok(adm.length >= 4)
    assert.equal((await alice.json('/api/admin/deposits')).status, 403)
    assert.equal((await boss.json(`/api/admin/deposits/${dep2.id}/forfeit`, 'POST')).status, 200)
    assert.equal((await r2.json('/api/my/deposits')).data.deposits[0].status, 'forfeited')
    const d4 = (await r4.json('/api/my/deposits')).data.deposits[0]
    assert.equal((await boss.json(`/api/admin/deposits/${d4.id}/refund`, 'POST')).status, 200)
    assert.equal((await r4.json('/api/my/deposits')).data.deposits[0].status, 'refunded')
    ok('管理员能看所有押金、手动退回或没收')

    // 接力链：A 的码被 B 领走（押金等观察期），B 放回的码又被 C 领走 → A 的押金马上退
    await boss.json('/api/admin/settings', 'PUT', { hold_hours: 24 })
    const chain = await mkChainProduct()
    async function mkChainProduct() {
      const r = await boss.json('/api/admin/products', 'POST', { name: 'Chain', mode: 'single', relay_required: true })
      return r.data.key
    }
    const ca = await new Client().devLogin('chainA')
    const cb = await new Client().devLogin('chainB')
    const cc = await new Client().devLogin('chainC')
    const seed = await new Client().devLogin('chain-seed')
    await seed.json('/api/codes', 'POST', { product_key: chain, codes: 'CHAIN-0' })
    const payFor = async (cl) => {
      const r = await cl.json(`/api/products/${chain}/deposit`, 'POST')
      const q = Object.fromEntries(new URL(r.data.url).searchParams)
      await notify(q)
      return q
    }
    const qa = await payFor(ca)
    assert.equal((await ca.json('/api/claim', 'POST', { product_key: chain })).data.claim.code, 'CHAIN-0')
    await ca.json('/api/codes', 'POST', { product_key: chain, codes: 'CHAIN-A' })
    await payFor(cb)
    assert.equal((await cb.json('/api/claim', 'POST', { product_key: chain })).data.claim.code, 'CHAIN-A')
    await cb.json('/api/codes', 'POST', { product_key: chain, codes: 'CHAIN-B' })
    const depA = async () => (await ca.json('/api/my/deposits')).data.deposits[0]
    assert.equal((await depA()).status, 'refund_due')
    assert.ok((await depA()).refund_due_at > Date.now() + 23 * 3600 * 1000)
    assert.equal((await boss.json('/api/admin/deposits/run', 'POST')).data.refunded, 0)
    await payFor(cc)
    assert.equal((await cc.json('/api/claim', 'POST', { product_key: chain })).data.claim.code, 'CHAIN-B')
    let a = await depA()
    for (let i = 0; i < 20 && a.status !== 'refunded'; i++) {
      await new Promise((r) => setTimeout(r, 100))
      a = await depA()
    }
    if (a.status !== 'refunded') await boss.json('/api/admin/deposits/run', 'POST')
    assert.equal((await depA()).status, 'refunded')
    assert.ok(refundCalls.some((r) => r.trade_no === `T-${qa.out_trade_no}`))
    const depB = (await cb.json('/api/my/deposits')).data.deposits[0]
    assert.equal(depB.status, 'refund_due')
    assert.ok(depB.refund_due_at > Date.now() + 23 * 3600 * 1000)
    ok('接力链：B 放回的码被 C 领走，证明 A 的码有效，A 的押金不等观察期马上退；B 的还要等')
    await boss.json('/api/admin/settings', 'PUT', { hold_hours: 0 })

    // 每个产品自己的押金、最低等级、分档押金
    const mkp = (b) => boss.json('/api/admin/products', 'POST', b)
    assert.equal((await mkp({ name: 'Bad1', relay_required: true, deposit_cents: 0 })).data.error, 'bad_deposit')
    assert.equal((await mkp({ name: 'Bad2', min_trust_level: 5 })).data.error, 'bad_trust_level')
    assert.equal((await mkp({ name: 'Bad3', deposit_tiers: [{ level: 3, cents: 1 }, { level: 3, cents: 0 }] })).data.error, 'bad_tiers')
    const tiered = await mkp({
      name: 'Tiered',
      relay_required: true,
      deposit_cents: 800,
      min_trust_level: 2,
      deposit_tiers: [{ level: 4, cents: 0 }, { level: 3, cents: 400 }],
    })
    assert.equal(tiered.status, 200, JSON.stringify(tiered.data))
    const tk = tiered.data.key
    const ap = (await boss.json('/api/admin/products')).data.products.find((p) => p.key === tk)
    assert.equal(ap.deposit_cents, 800)
    assert.equal(ap.min_trust_level, 2)
    assert.deepEqual(ap.deposit_tiers, [{ level: 3, cents: 400 }, { level: 4, cents: 0 }])
    const tsh = await new Client().devLogin('tier-sharer', 2)
    assert.equal((await tsh.json('/api/codes', 'POST', { product_key: tk, codes: 'TIER-A\nTIER-B\nTIER-C' })).status, 200)
    const t1 = await new Client().devLogin('tier1', 1)
    const t2 = await new Client().devLogin('tier2', 2)
    const t3 = await new Client().devLogin('tier3', 3)
    const t4 = await new Client().devLogin('tier4', 4)
    const view = async (cl) => (await cl.json('/api/products')).data.products.find((p) => p.key === tk)
    const v1 = await view(t1)
    assert.equal(v1.min_trust_level, 2)
    assert.equal(v1.deposit_base_cents, 800)
    assert.equal((await t1.json('/api/claim', 'POST', { product_key: tk })).data.error, 'trust_level')
    assert.equal((await t1.json(`/api/products/${tk}/deposit`, 'POST')).data.error, 'trust_level')
    assert.equal((await view(t2)).deposit_cents, 800)
    assert.equal((await view(t3)).deposit_cents, 400)
    assert.equal((await view(t4)).deposit_cents, null)
    assert.equal((await view(new Client())).deposit_cents, 800)
    ok('产品单独的最低等级：等级不够不能领也不能付押金')

    assert.equal((await t2.json('/api/claim', 'POST', { product_key: tk })).data.error, 'deposit_required')
    const r2pay = await t2.json(`/api/products/${tk}/deposit`, 'POST')
    assert.equal(new URL(r2pay.data.url).searchParams.get('money'), '8.00')
    const r3pay = await t3.json(`/api/products/${tk}/deposit`, 'POST')
    const q3 = Object.fromEntries(new URL(r3pay.data.url).searchParams)
    assert.equal(q3.money, '4.00')
    await notify(q3)
    assert.equal((await t3.json('/api/claim', 'POST', { product_key: tk })).data.claim.deposit_cents, 400)
    assert.equal((await t4.json(`/api/products/${tk}/deposit`, 'POST')).data.error, 'no_deposit_needed')
    const c4t = await t4.json('/api/claim', 'POST', { product_key: tk })
    assert.equal(c4t.status, 200)
    assert.equal(c4t.data.claim.deposit_cents, null)
    ok('分档押金：产品自己的押金 8，3 级减到 4，4 级免押金直接领')

    // 产品的最低等级可以比全站低
    const open = await mkp({ name: 'OpenLow', min_trust_level: 0 })
    await tsh.json('/api/codes', 'POST', { product_key: open.data.key, codes: 'OPEN-1' })
    assert.equal((await newbie.json('/api/claim', 'POST', { product_key: open.data.key })).status, 200)
    assert.equal((await newbie.json('/api/claim', 'POST', { product_key: tk })).data.error, 'trust_level')
    assert.equal((await boss.json(`/api/admin/products/${tk}`, 'PATCH', { deposit_tiers: [], deposit_cents: null })).status, 200)
    assert.equal((await view(t4)).deposit_cents, 300)
    ok('产品最低等级可以低于全站；清掉分档和产品押金后回到全站押金')

    // 预约排队：没码时多付押金排队；按「即时 : 排队」比例轮流；排到后限时领取
    assert.equal((await boss.json('/api/admin/settings', 'PUT', { queue_premium_cents: 0 })).data.error, 'bad_queue_premium')
    assert.equal((await boss.json('/api/admin/settings', 'PUT', { queue_premium_cents: 200 })).status, 200)
    const qk = (await mkp({ name: 'Queue', relay_required: true })).data.key
    const qseed = await new Client().devLogin('q-seed')
    const [qd1, qd2, qd3, qd4, qA, qB] = await Promise.all(
      ['q-d1', 'q-d2', 'q-d3', 'q-d4', 'q-a', 'q-b'].map((n) => new Client().devLogin(n)),
    )
    const qview = async (cl) => (await cl.json('/api/products')).data.products.find((p) => p.key === qk)
    const direct = async (cl, ...codes) => {
      const r = await cl.json(`/api/products/${qk}/deposit`, 'POST')
      assert.equal(r.status, 200, JSON.stringify(r.data))
      await notify(Object.fromEntries(new URL(r.data.url).searchParams))
      const c = await cl.json('/api/claim', 'POST', { product_key: qk })
      assert.equal(c.status, 200, JSON.stringify(c.data))
      assert.ok(codes.includes(c.data.claim.code), c.data.claim.code)
      return c.data.claim.code
    }
    const join = async (cl) => {
      const r = await cl.json(`/api/products/${qk}/deposit`, 'POST', { queue: true })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      assert.equal(r.data.queued, true)
      const q = Object.fromEntries(new URL(r.data.url).searchParams)
      assert.equal(q.money, '5.00')
      assert.match(q.name, /排队/)
      await notify(q)
    }

    // 只有 1 条接力链：不开排队
    await qseed.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-0' })
    assert.equal((await qA.json(`/api/products/${qk}/deposit`, 'POST', { queue: true })).data.error, 'not_empty')
    assert.equal((await qA.json('/api/products/quick/deposit', 'POST', { queue: true })).data.error, 'no_queue')
    await direct(qd1, 'Q-0')
    let qv = await qview(qA)
    assert.equal(qv.relay_chains, 1)
    assert.deepEqual(qv.queue_lanes, { chains: 1, instant: 1, queue: 0 })
    const closed = await qA.json(`/api/products/${qk}/deposit`, 'POST', { queue: true })
    assert.equal(closed.data.error, 'queue_closed')
    assert.match(closed.data.message, /只有 1 条接力链/)
    ok('只有 1 条接力链时不开排队')

    // 2 条链：自动 1 : 1
    await qseed.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-0B' })
    await direct(qd2, 'Q-0B')
    qv = await qview(qA)
    assert.equal(qv.available, 0)
    assert.equal(qv.relay_chains, 2)
    assert.deepEqual(qv.queue_lanes, { chains: 2, instant: 1, queue: 1 })
    assert.deepEqual(qv.queue_ratio, { instant: 2, queue: 1 })
    assert.equal(qv.queue_deposit_cents, 500)
    assert.equal((await qA.json(`/api/products/${qk}/deposit`, 'POST')).data.error, 'empty')
    await join(qA)
    await join(qB)
    qv = await qview(qB)
    assert.equal(qv.queue_count, 2)
    assert.equal(qv.my_queue_pos, 2)
    assert.equal((await qview(qA)).my_queue_pos, 1)
    assert.equal((await qA.json(`/api/products/${qk}/deposit`, 'POST', { queue: true })).data.error, 'has_deposit')
    const myq = (await qA.json('/api/my/queue')).data
    assert.equal(myq.waiting.length, 1)
    assert.equal(myq.waiting[0].position, 1)
    assert.equal(myq.offers.length, 0)
    assert.equal(myq.served.length, 0)
    assert.equal(myq.offer_minutes, 30)
    ok('2 条接力链时排队和即时 1 : 1；没码时付「押金 + 排队加价」进队，看得到自己排第几')

    // 1 : 1：第 1 个放回的码给现领，第 2 个留给排第一的人（不直接发，等 TA 点领取）
    await qd1.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-1' })
    assert.equal((await qA.json('/api/my/queue')).data.offers.length, 0)
    await direct(qd3, 'Q-1')
    await qd3.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-2' })
    const offered = (await qA.json('/api/my/queue')).data
    assert.equal(offered.waiting.length, 0)
    assert.equal(offered.offers.length, 1)
    assert.ok(!('code' in offered.offers[0]))
    assert.ok(offered.offers[0].expires_at - offered.offers[0].offered_at === 30 * 60 * 1000)
    // 留给排队的人的码，别人看不到、领不了
    assert.equal((await qview(qd4)).available, 0)
    assert.equal((await qd4.json(`/api/products/${qk}/deposit`, 'POST')).data.error, 'empty')
    assert.equal((await qB.json(`/api/queue-offers/${offered.offers[0].id}/claim`, 'POST')).status, 404)
    const took = await qA.json(`/api/queue-offers/${offered.offers[0].id}/claim`, 'POST')
    assert.equal(took.status, 200, JSON.stringify(took.data))
    assert.equal(took.data.claim.code, 'Q-2')
    assert.equal(took.data.redeem_extra_minutes, 15)
    // 排队领到的码：兑换时限 = 全站 30 分钟 + 排队多给的 15 分钟
    assert.equal(took.data.claim.redeem_by - took.data.claim.claimed_at, (30 + 15) * 60_000)
    assert.equal((await qA.json(`/api/queue-offers/${offered.offers[0].id}/claim`, 'POST')).data.error, 'offer_closed')
    const served = (await qA.json('/api/my/queue')).data
    assert.equal(served.served.length, 1)
    assert.equal(served.served[0].code, 'Q-2')
    const qaDep = (await qA.json('/api/my/deposits')).data.deposits[0]
    assert.equal(qaDep.queued, 1)
    assert.equal(qaDep.status, 'used')
    assert.equal((await qview(qB)).my_queue_pos, 1)
    assert.equal((await qview(qB)).queue_count, 1)
    ok('排队发码：1 : 1 时放回的码一个给现领、一个留给排第一的人；别人领不走，TA 点领取才拿到码')

    // 排到了超时没领：第 1 次排回队尾、码转给下一位；第 2 次移出队列，押金还在可以自己退
    await qd2.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-3' })
    await direct(qd4, 'Q-3')
    await qA.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-A' })
    const bOffer = (await qB.json('/api/my/queue')).data.offers
    assert.equal(bOffer.length, 1)
    const t0 = Date.now()
    const run1 = await boss.json('/api/admin/relay-queue/run', 'POST', { at: t0 + 31 * 60 * 1000 })
    assert.equal(run1.status, 200, JSON.stringify(run1.data))
    assert.equal(run1.data.expired, 1)
    assert.equal(run1.data.offered, 1)
    const b1 = (await qB.json('/api/my/queue')).data
    assert.equal(b1.offers.length, 1)
    assert.notEqual(b1.offers[0].id, bOffer[0].id)
    assert.equal(b1.missed.length, 1)
    assert.equal(b1.missed[0].still_queued, 1)
    assert.equal((await qB.json(`/api/queue-offers/${bOffer[0].id}/claim`, 'POST')).data.error, 'offer_expired')
    const run2 = await boss.json('/api/admin/relay-queue/run', 'POST', { at: t0 + 62 * 60 * 1000 })
    assert.equal(run2.data.expired, 1)
    assert.equal(run2.data.offered, 0)
    const b2 = (await qB.json('/api/my/queue')).data
    assert.equal(b2.offers.length, 0)
    assert.equal(b2.waiting.length, 0)
    assert.equal(b2.missed[0].still_queued, 0)
    qv = await qview(qB)
    assert.equal(qv.queue_count, 0)
    assert.equal(qv.available, 1)
    const qbDep = (await qB.json('/api/my/deposits')).data.deposits[0]
    assert.equal(qbDep.status, 'paid')
    assert.equal(qbDep.queued, 0)
    assert.equal((await qB.json(`/api/deposits/${qbDep.id}/refund`, 'POST')).status, 200)
    assert.equal((await qview(qB)).my_queue_pos, null)
    ok('排到了超时没领：第 1 次码转给下一位、自己排回队尾；第 2 次移出队列，押金可以自己退')

    // 管理员调比例：4 条链设 2 : 1 → 3 条即时 1 条排队；排队填 0 = 不开排队
    assert.equal((await boss.json(`/api/admin/relay-queue/products/${qk}`, 'PUT', { instant_weight: 0, queue_weight: 1 })).data.error, 'bad_ratio')
    const setR = await boss.json(`/api/admin/relay-queue/products/${qk}`, 'PUT', { instant_weight: 1, queue_weight: 0 })
    assert.equal(setR.status, 200)
    assert.equal(setR.data.lanes.queue, 0)
    assert.equal((await qview(qB)).queue_lanes.queue, 0)
    await boss.json(`/api/admin/relay-queue/products/${qk}`, 'PUT', { instant_weight: 2, queue_weight: 1 })
    const rq = (await boss.json('/api/admin/relay-queue')).data
    const rqp = rq.products.find((p) => p.key === qk)
    assert.equal(rqp.instant_weight, 2)
    assert.equal(rq.settings.queue_offer_minutes, 30)
    assert.equal((await boss.json('/api/admin/relay-queue/settings', 'PUT', { queue_offer_minutes: 1 })).data.error, 'bad_queue_offer_minutes')
    assert.equal((await boss.json('/api/admin/relay-queue/settings', 'PUT', { queue_offer_minutes: 45 })).data.settings.queue_offer_minutes, 45)
    await boss.json('/api/admin/relay-queue/settings', 'PUT', { queue_offer_minutes: 30 })
    assert.equal((await qA.json('/api/admin/relay-queue')).status, 403)
    ok('管理员按产品调「即时 : 排队」比例（排队填 0 不开排队），能改排队时限')

    // 断链：领了接力码 24 小时没放回 → 不算链、告警；放回后自动恢复
    const chainsBefore = (await qview(qd4)).relay_chains
    const run3 = await boss.json('/api/admin/relay-queue/run', 'POST', { at: Date.now() + 25 * 3600 * 1000 })
    assert.ok(run3.data.broken >= 1, JSON.stringify(run3.data))
    assert.equal((await qview(qd4)).relay_chains, chainsBefore - 1)
    let alerts = (await boss.json('/api/admin/relay-queue')).data.alerts
    const brokenAlert = alerts.find((a) => a.kind === 'chain_broken' && a.product_key === qk)
    assert.ok(brokenAlert, JSON.stringify(alerts))
    assert.match(brokenAlert.detail, /q-d4/)
    assert.equal((await qd4.json('/api/my/deposits')).data.deposits[0].status, 'used')
    await qd4.json('/api/codes', 'POST', { product_key: qk, codes: 'Q-4' })
    assert.equal((await qview(qd4)).relay_chains, chainsBefore)
    await boss.json('/api/admin/relay-queue/run', 'POST')
    alerts = (await boss.json('/api/admin/relay-queue')).data.alerts
    assert.ok(!alerts.some((a) => a.id === brokenAlert.id))
    ok('断链兜底：领了码 24 小时不放回算断链、比例按剩下的链重算、管理员收到告警；放回后链和告警自动恢复')

    // 接力链图：只给头像不给名字
    const ch = await qA.json(`/api/products/${qk}/chains`)
    assert.equal(ch.status, 200)
    assert.ok(ch.data.chains.length >= 1)
    const raw = JSON.stringify(ch.data)
    for (const name of ['q-seed', 'q-d1', 'q-a', 'username']) assert.ok(!raw.includes(name), name)
    assert.equal((await new Client().json(`/api/products/${qk}/chains`)).status, 200)
    assert.equal((await fetch(`${BASE}/api/avatars/nope`)).status, 404)
    ok('接力链图：只给头像，不带名字')

    // 链全断：一个产品一条接力链都没了 → 先通知管理员，60 分钟内没恢复就把没用上的押金全部自动退回，并给每个人站内通知
    {
      const dk = (await mkp({ name: 'DeadChain', relay_required: true })).data.key
      const dseed = await new Client().devLogin('dead-seed')
      const [x1, x2, x3, x6] = await Promise.all(['dead-1', 'dead-2', 'dead-3', 'dead-6'].map((n) => new Client().devLogin(n)))
      const pay = async (cl, body) => {
        const r = await cl.json(`/api/products/${dk}/deposit`, 'POST', body)
        assert.equal(r.status, 200, JSON.stringify(r.data))
        const q = Object.fromEntries(new URL(r.data.url).searchParams)
        await notify(q)
        return q
      }
      await dseed.json('/api/codes', 'POST', { product_key: dk, codes: 'D-0\nD-0B' })
      const q6 = await pay(x6) // 付了押金准备现领，但一直没领
      for (const cl of [x1, x2]) {
        await pay(cl)
        assert.equal((await cl.json('/api/claim', 'POST', { product_key: dk })).status, 200)
      }
      const q3 = await pay(x3, { queue: true })
      const dv = (await x3.json('/api/products')).data.products.find((p) => p.key === dk)
      assert.equal(dv.relay_chains, 2)
      assert.equal(dv.my_queue_pos, 1)

      const t1 = Date.now() + 25 * 3600 * 1000
      const rA = await boss.json('/api/admin/relay-queue/run', 'POST', { at: t1 })
      assert.ok(rA.data.broken >= 2, JSON.stringify(rA.data))
      assert.ok(rA.data.dead_products >= 1)
      let dead = (await boss.json('/api/admin/relay-queue')).data.alerts.find((a) => a.kind === 'chains_dead' && a.product_key === dk)
      assert.ok(dead)
      assert.match(dead.detail, /2 笔押金没用上.*60 分钟内没恢复会自动全部退回/)
      assert.equal((await x3.json('/api/my/deposits')).data.deposits[0].status, 'paid')
      // 还在等恢复：再跑一次不退、发现时间不变
      await boss.json('/api/admin/relay-queue/run', 'POST', { at: t1 + 30 * 60 * 1000 })
      assert.equal((await x3.json('/api/my/deposits')).data.deposits[0].status, 'paid')

      const before = refundCalls.length
      const rB = await boss.json('/api/admin/relay-queue/run', 'POST', { at: t1 + 61 * 60 * 1000 })
      assert.ok(rB.data.dead_refunded >= 2, JSON.stringify(rB.data))
      assert.ok(refundCalls.length >= before + 2)
      for (const [cl, q] of [[x3, q3], [x6, q6]]) {
        assert.ok(refundCalls.some((r) => r.trade_no === `T-${q.out_trade_no}`))
        const dep = (await cl.json('/api/my/deposits')).data.deposits[0]
        assert.equal(dep.status, 'refunded')
        assert.equal(dep.auto_refund, 'chains_dead')
        const n = (await cl.json('/api/my/queue')).data.notices
        assert.equal(n.length, 1)
        assert.equal(n[0].kind, 'chains_dead')
        assert.equal(n[0].product, 'DeadChain')
        assert.equal(n[0].deposit_status, 'refunded')
        assert.equal(n[0].amount_cents, Number(q.money) * 100)
        assert.equal((await cl.json(`/api/my/notices/${n[0].id}/read`, 'POST')).status, 200)
        assert.equal((await cl.json('/api/my/queue')).data.notices.length, 0)
      }
      // 断链的人押金不退（还是「已用」，没收与否由管理员决定）
      for (const cl of [x1, x2]) assert.equal((await cl.json('/api/my/deposits')).data.deposits[0].status, 'used')
      const rq2 = (await boss.json('/api/admin/relay-queue')).data
      assert.ok(!rq2.alerts.some((a) => a.kind === 'chains_dead' && a.product_key === dk))
      dead = rq2.handled.find((a) => a.kind === 'chains_dead' && a.product_key === dk)
      assert.match(dead.detail, /已自动给 2 人退押金，共 (\d+(\.\d+)?) LDC/)
      // 再跑不会重复退
      const n2 = refundCalls.length
      await boss.json('/api/admin/relay-queue/run', 'POST', { at: t1 + 2 * 3600 * 1000 })
      assert.equal(refundCalls.length, n2)
      ok('链全断：先通知管理员，60 分钟没恢复就自动退回排队和没用上的押金，每人一条站内通知；断链的人押金不动、不会重复退')

      // 退款失败：自动重试，不需要管理员
      const ik = (await mkp({ name: 'IdleDep', relay_required: true })).data.key
      await dseed.json('/api/codes', 'POST', { product_key: ik, codes: 'I-0' })
      const x7 = await new Client().devLogin('dead-7')
      const r7 = await x7.json(`/api/products/${ik}/deposit`, 'POST')
      const q7 = Object.fromEntries(new URL(r7.data.url).searchParams)
      await notify(q7)
      refundFail.add(`T-${q7.out_trade_no}`)
      const t7 = Date.now() + 73 * 3600 * 1000
      const rC = await boss.json('/api/admin/relay-queue/run', 'POST', { at: t7 })
      assert.ok(rC.data.idle_refunded >= 1, JSON.stringify(rC.data))
      let d7 = (await x7.json('/api/my/deposits')).data.deposits[0]
      assert.equal(d7.status, 'refund_failed')
      assert.equal(d7.auto_refund, 'idle')
      const n7 = (await x7.json('/api/my/queue')).data.notices
      assert.equal(n7[0].kind, 'idle')
      assert.equal(n7[0].deposit_status, 'refund_failed')
      refundFail.delete(`T-${q7.out_trade_no}`)
      await boss.json('/api/admin/relay-queue/run', 'POST', { at: Date.now() + 31 * 60 * 1000 })
      d7 = (await x7.json('/api/my/deposits')).data.deposits[0]
      assert.equal(d7.status, 'refunded')
      assert.equal((await x7.json('/api/my/queue')).data.notices[0].deposit_status, 'refunded')
      ok('付了押金一直没用上：72 小时后自动退回并通知；退款失败会自动重试成功')

      // 留码保护：码被撤回时留码取消、不算超时；押金进入退款（哪怕退款失败）时留码收回，不能再领
      const gk = (await mkp({ name: 'OfferGuard', relay_required: true })).data.key
      const [g1, g2, gA, gB] = await Promise.all(['og-1', 'og-2', 'og-a', 'og-b'].map((n) => new Client().devLogin(n)))
      await dseed.json('/api/codes', 'POST', { product_key: gk, codes: 'G-0\nG-0B' })
      const gpay = async (cl, body) => {
        const r = await cl.json(`/api/products/${gk}/deposit`, 'POST', body)
        assert.equal(r.status, 200, JSON.stringify(r.data))
        const q = Object.fromEntries(new URL(r.data.url).searchParams)
        await notify(q)
        return q
      }
      for (const cl of [g1, g2]) {
        await gpay(cl)
        assert.equal((await cl.json('/api/claim', 'POST', { product_key: gk })).status, 200)
      }
      const qgA = await gpay(gA, { queue: true })
      await gpay(gB, { queue: true })
      await g1.json('/api/codes', 'POST', { product_key: gk, codes: 'G-1' })
      const stale = () => boss.json('/api/admin/relay-queue/run', 'POST', { at: Date.now() + 11 * 60 * 1000 })
      await stale()
      let ga = (await gA.json('/api/my/queue')).data
      assert.equal(ga.offers.length, 1)
      const g1code = (await g1.json('/api/my/shared')).data.codes.find((x) => x.product_key === gk)
      assert.equal((await g1.json(`/api/codes/${g1code.id}`, 'DELETE')).status, 200)
      ga = (await gA.json('/api/my/queue')).data
      assert.equal(ga.offers.length, 0)
      assert.equal(ga.missed.length, 0)
      assert.equal(ga.waiting[0].position, 1)
      assert.equal(ga.waiting[0].queue_misses, 0)
      await g1.json('/api/codes', 'POST', { product_key: gk, codes: 'G-2' })
      await stale()
      ga = (await gA.json('/api/my/queue')).data
      assert.equal(ga.offers.length, 1)
      const gOffer = ga.offers[0]
      refundFail.add(`T-${qgA.out_trade_no}`)
      const gDep = (await gA.json('/api/my/deposits')).data.deposits.find((x) => x.product_key === gk)
      assert.equal((await gA.json(`/api/deposits/${gDep.id}/refund`, 'POST')).data.error, 'refund_failed')
      assert.equal((await gA.json('/api/my/queue')).data.offers.length, 0)
      assert.equal((await gA.json(`/api/queue-offers/${gOffer.id}/claim`, 'POST')).data.error, 'offer_closed')
      assert.ok(!(await gA.json('/api/my/claimed')).data.claims?.some?.((x) => x.code === 'G-2'))
      refundFail.delete(`T-${qgA.out_trade_no}`)
      ok('留码保护：码撤回时留码取消、不算超时没领；押金退款中（即使失败）留码收回，不能再领')
    }

    await boss.json('/api/admin/settings', 'PUT', { queue_premium_cents: 20000 })

    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: false, hold_hours: 24 })
    const off = (await r1.json('/api/products')).data.products.find((p) => p.key === key)
    assert.equal(off.deposit_cents, null)
    ok('关掉接力后不再收押金')
  }

  console.log('重复码校验')
  {
    const dk = (await boss.json('/api/admin/products', 'POST', { name: 'Dup', mode: 'single' })).data.key
    const [d1, d2, d3] = await Promise.all(['dup1', 'dup2', 'dup3'].map((n) => new Client().devLogin(n)))
    const share = (cl, codes) => cl.json('/api/codes', 'POST', { product_key: dk, codes })
    assert.equal((await share(d1, 'DUP-1')).data.added, 1)
    const other = await share(d2, ' dup-1 \nDUP-OK')
    assert.equal(other.status, 200)
    assert.equal(other.data.added, 1)
    assert.equal(other.data.duplicates, 1)
    const again = await share(d1, 'dup-1')
    assert.equal(again.status, 200)
    assert.equal(again.data.added, 0)
    assert.equal(again.data.duplicates, 1)
    assert.equal((await share(d1, 'X-9\nx-9')).data.error, 'duplicate_in_batch')
    ok('池子里已有的码（大小写、空格不同也算同一个）再放算重复跳过')

    const d2id = (await d2.json('/api/my/shared')).data.codes.find((x) => x.code === 'DUP-OK').id
    assert.equal((await d2.json(`/api/codes/${d2id}`, 'DELETE')).status, 200)
    assert.equal((await d3.json('/api/claim', 'POST', { product_key: dk })).data.claim.code, 'DUP-1')
    const back = await share(d3, 'DUP-1')
    assert.equal(back.status, 409)
    assert.equal(back.data.error, 'used_code')
    assert.equal((await share(d1, 'Dup-1')).data.error, 'used_code')
    assert.equal((await share(d2, 'dup 1'.replace(' ', '-'))).data.error, 'used_code')
    ok('领过的码不能再放回池子：领的人放不回，原分享者和别人也放不回（防止两个号来回倒）')

    assert.equal((await share(d1, 'DUP-2')).data.added, 1)
    const id2 = (await d1.json('/api/my/shared')).data.codes.find((x) => x.code === 'DUP-2').id
    assert.equal((await d1.json(`/api/codes/${id2}`, 'DELETE')).status, 200)
    assert.equal((await share(d1, 'dup-2')).data.added, 1)
    ok('自己撤回、没人领过的码可以重新放回')
  }

  console.log('领到的码用不了，自己退还')
  {
    const rk = (await boss.json('/api/admin/products', 'POST', { name: 'Ret', mode: 'single' })).data.key
    const rs = await new Client().devLogin('ret-sharer')
    const ru = await new Client().devLogin('ret-user')
    const rv = await new Client().devLogin('ret-v')
    await rs.json('/api/codes', 'POST', { product_key: rk, codes: 'RET-1\nRET-2\nRET-3\nRET-4\nRET-5\nRET-6' })
    const c1 = (await ru.json('/api/claim', 'POST', { product_key: rk })).data.claim
    assert.equal((await rv.json(`/api/claims/${c1.id}/return`, 'POST')).status, 404)
    const r1 = await ru.json(`/api/claims/${c1.id}/return`, 'POST', { reason: '提示无效' })
    assert.equal(r1.status, 200, JSON.stringify(r1.data))
    assert.equal(r1.data.invalidated, true)
    assert.equal((await ru.json(`/api/claims/${c1.id}/return`, 'POST')).status, 404)
    const mine = (await ru.json('/api/my/claimed')).data.claims.find((x) => x.id === c1.id)
    assert.ok(mine.void_at)
    assert.equal(mine.self_returned, 1)
    const shared = (await rs.json('/api/my/shared')).data.codes
    assert.ok(!shared.some((x) => x.code === c1.code && x.status === 'available'))
    const c2 = (await ru.json('/api/claim', 'POST', { product_key: rk })).data.claim
    assert.ok(c2 && c2.code !== c1.code)
    assert.equal((await ru.json('/api/codes', 'POST', { product_key: rk, codes: c1.code })).data.error, 'used_code')
    const reps = (await boss.json('/api/admin/reports?status=all')).data.reports
    const rep = reps.find((x) => x.claim_id === c1.id)
    assert.equal(rep.status, 'confirmed')
    assert.equal(rep.self_return, 1)
    ok('一次性码自己退还：领取作废、码作废不再发给别人，可以再领一个；管理员能看到是自己退还的')

    for (let i = 0; i < 3; i++) {
      const c = (await rv.json('/api/claim', 'POST', { product_key: rk })).data.claim
      assert.equal((await rv.json(`/api/claims/${c.id}/return`, 'POST')).status, 200)
    }
    const c4 = (await rv.json('/api/claim', 'POST', { product_key: rk })).data.claim
    const lim = await rv.json(`/api/claims/${c4.id}/return`, 'POST')
    assert.equal(lim.status, 429)
    assert.equal(lim.data.error, 'return_limit')
    ok('30 天内最多自己退还 3 次，超过要反馈给管理员')

    const mk = (await boss.json('/api/admin/products', 'POST', { name: 'RetMulti', mode: 'multi', max_uses: 3 })).data.key
    const ms = await new Client().devLogin('retm-sharer')
    const mu = await new Client().devLogin('retm-user')
    await ms.json('/api/codes', 'POST', { product_key: mk, codes: 'MULTI-1' })
    const mc = (await mu.json('/api/claim', 'POST', { product_key: mk })).data.claim
    const mr = await mu.json(`/api/claims/${mc.id}/return`, 'POST')
    assert.equal(mr.data.invalidated, false)
    assert.equal((await mu.json('/api/claim', 'POST', { product_key: mk })).data.error, 'empty')
    const mrep = (await boss.json('/api/admin/reports?status=open')).data.reports.find((x) => x.claim_id === mc.id)
    assert.equal(mrep.self_return, 1)
    const mv = await new Client().devLogin('retm-v')
    assert.equal((await mv.json('/api/claim', 'POST', { product_key: mk })).data.claim.code, 'MULTI-1')
    ok('多人可用码自己退还：只作废自己这次，码留给管理员判断；退还后不能再领同一个码')
  }

  console.log('凭证设置')
  {
    const u = await new Client().devLogin('cred-normal')
    assert.equal((await u.json('/api/admin/credentials')).status, 403)
    assert.equal((await u.json('/api/admin/credentials/TEST_LOGIN_SECRET', 'PUT', { value: 'x' })).status, 403)
    ok('普通用户看不到也改不了凭证')

    const list = await boss.json('/api/admin/credentials')
    assert.equal(list.status, 200)
    assert.deepEqual(
      list.data.credentials.map((x) => x.key),
      ['LINUXDO_CLIENT_ID', 'LINUXDO_CLIENT_SECRET', 'LDC_CLIENT_ID', 'LDC_CLIENT_SECRET', 'TEST_LOGIN_SECRET', 'FORUM_PM_API_KEY', 'FORUM_PM_CLIENT_ID'],
    )
    const raw = JSON.stringify(list.data)
    assert.ok(!raw.includes('test-pass') && !raw.includes('test-secret') && !raw.includes('"value"'))
    assert.equal(list.data.credentials.find((x) => x.key === 'TEST_LOGIN_SECRET').source, 'env')
    ok('凭证列表只说有没有设，不返回值')

    assert.equal((await boss.json('/api/admin/credentials/NOPE', 'PUT', { value: 'x' })).status, 404)
    assert.equal((await boss.json('/api/admin/credentials/LDC_CLIENT_ID', 'PUT', { value: '  ' })).data.error, 'empty')
    assert.equal((await boss.json('/api/admin/credentials/LDC_CLIENT_ID', 'PUT', { value: 'a b' })).data.error, 'bad_value')
    ok('凭证名不对、空值、带空格都拒绝')

    const put = await boss.json('/api/admin/credentials/TEST_LOGIN_SECRET', 'PUT', { value: ' new-pass-9 ' })
    assert.equal(put.status, 200)
    assert.ok(!JSON.stringify(put.data).includes('new-pass-9'))
    const after = (await boss.json('/api/admin/credentials')).data.credentials.find((x) => x.key === 'TEST_LOGIN_SECRET')
    assert.equal(after.source, 'admin')
    assert.ok(after.updated_at)
    assert.equal((await new Client().json('/api/auth/test-login', 'POST', { password: 'test-pass' })).status, 403)
    assert.equal((await new Client().json('/api/auth/test-login', 'POST', { password: 'new-pass-9' })).status, 200)
    ok('后台填的凭证立刻生效，优先于配置文件')

    assert.equal((await boss.json('/api/admin/credentials/TEST_LOGIN_SECRET', 'DELETE')).status, 200)
    assert.equal(
      (await boss.json('/api/admin/credentials')).data.credentials.find((x) => x.key === 'TEST_LOGIN_SECRET').source,
      'env',
    )
    assert.equal((await new Client().json('/api/auth/test-login', 'POST', { password: 'test-pass' })).status, 200)
    ok('清除后台的值后回到配置文件里的')
  }

  console.log('批量退押金')
  {
    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: true, relay_deposit_cents: 300, hold_hours: 0 })
    const made = await boss.json('/api/admin/products', 'POST', { name: 'BulkRelay', mode: 'single', relay_required: true })
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const key = made.data.key
    const pay = async (cl) => {
      const r = await cl.json(`/api/products/${key}/deposit`, 'POST')
      assert.equal(r.status, 200, JSON.stringify(r.data))
      const q = Object.fromEntries(new URL(r.data.url).searchParams)
      const n = { pid: q.pid, trade_no: `T-${q.out_trade_no}`, out_trade_no: q.out_trade_no, type: 'epay', name: q.name, money: q.money, trade_status: 'TRADE_SUCCESS', sign_type: 'MD5' }
      n.sign = epaySign(n, 'ldc-secret')
      assert.equal(await (await fetch(`${BASE}/api/ldc/notify?${new URLSearchParams(n)}`)).text(), 'success')
      return { id: q.out_trade_no, trade_no: n.trade_no }
    }
    const giver = await new Client().devLogin('bulk-giver')
    const ba = await new Client().devLogin('bulk-a')
    const bb = await new Client().devLogin('bulk-b')
    const bf = await new Client().devLogin('bulk-f')
    assert.equal((await giver.json('/api/codes', 'POST', { product_key: key, codes: 'BULK-R1\nBULK-R2' })).status, 200)
    const da = await pay(ba)
    const db = await pay(bb)
    assert.equal((await bb.json('/api/claim', 'POST', { product_key: key })).status, 200)
    const df = await pay(bf)
    const myDep = async (cl) => (await cl.json('/api/my/deposits')).data.deposits.find((d) => d.product_key === key)
    assert.equal((await myDep(ba)).status, 'paid')
    assert.equal((await myDep(bb)).status, 'used')

    assert.equal((await alice.json('/api/admin/deposits/refundable')).status, 403)
    assert.equal((await alice.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [da.id], statuses: ['paid'] })).status, 403)
    const pre = await boss.json('/api/admin/deposits/refundable')
    assert.equal(pre.status, 200)
    assert.deepEqual(pre.data.statuses, ['paid', 'used', 'refund_due', 'refund_failed', 'forfeited'])
    const byId = new Map(pre.data.deposits.map((d) => [d.id, d]))
    assert.equal(byId.get(da.id).status, 'paid')
    assert.equal(byId.get(db.id).status, 'used')
    assert.equal(byId.get(da.id).amount_cents, 300)
    assert.ok(pre.data.deposits.every((d) => !['pending', 'refunding', 'refunded'].includes(d.status)))
    assert.equal(pre.data.ldc_configured, true)
    ok('只有管理员能看可退押金；列出每笔的状态和金额，已退、正在退、没付的不在里面')

    assert.equal((await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [], statuses: ['paid'] })).data.error, 'bad_ids')
    const many = Array.from({ length: 21 }, (_, i) => `x${i}`)
    assert.equal((await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: many, statuses: ['paid'] })).data.error, 'bad_ids')
    assert.equal((await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [da.id], statuses: ['refunded', 'pending'] })).data.error, 'bad_statuses')
    ok('一次 1 到 20 笔，状态只能选能退的')

    const before = refundCalls.length
    const r1 = await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [da.id, db.id], statuses: ['paid'] })
    assert.equal(r1.status, 200)
    assert.deepEqual(r1.data.results.map((x) => x.result), ['refunded', 'skipped'])
    assert.equal(refundCalls.length, before + 1)
    assert.equal(refundCalls.at(-1).trade_no, da.trade_no)
    assert.equal((await myDep(ba)).status, 'refunded')
    assert.equal((await myDep(bb)).status, 'used')
    ok('按状态退：只退选中状态的，状态不符的跳过')

    const again = await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [da.id], statuses: ['paid', 'refund_failed'] })
    assert.equal(again.data.results[0].result, 'skipped')
    assert.equal(refundCalls.length, before + 1)
    ok('已退回的再点也不会重复调 LDC 退款')

    refundFail.add(df.trade_no)
    const f1 = await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [df.id], statuses: ['paid'] })
    assert.equal(f1.data.results[0].result, 'failed')
    assert.match(f1.data.results[0].error, /余额不足/)
    assert.equal((await myDep(bf)).status, 'refund_failed')
    refundFail.delete(df.trade_no)
    const f2 = await boss.json('/api/admin/deposits/bulk-refund', 'POST', { ids: [df.id], statuses: ['refund_failed'] })
    assert.equal(f2.data.results[0].result, 'refunded')
    assert.equal((await myDep(bf)).status, 'refunded')
    ok('退款失败的单独标出原因，可以重试，重试成功后变已退回')

    // 一键全部退回：所有能退的状态，按 20 笔一批
    const all = (await boss.json('/api/admin/deposits/refundable')).data
    assert.ok(all.deposits.length >= 1)
    const results = []
    for (let i = 0; i < all.deposits.length; i += 20) {
      const r = await boss.json('/api/admin/deposits/bulk-refund', 'POST', {
        ids: all.deposits.slice(i, i + 20).map((d) => d.id),
        statuses: all.statuses,
      })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      results.push(...r.data.results)
    }
    assert.ok(results.every((x) => x.result === 'refunded'), JSON.stringify(results))
    assert.equal((await myDep(bb)).status, 'refunded')
    assert.equal((await boss.json('/api/admin/deposits/refundable')).data.deposits.length, 0)
    ok('一键全部退回：已付、等放回、待退、失败、没收的押金全部退回，之后没有可退的')

    await boss.json('/api/admin/settings', 'PUT', { relay_enabled: false, hold_hours: 24 })
  }

  console.log('一次性码可用次数、兑换时限、提交格式选项')
  {
    const mkp = (b) => boss.json('/api/admin/products', 'POST', b)
    const prod = async (key) => (await new Client().json('/api/products')).data.products.find((p) => p.key === key)
    const adminProd = async (key) => (await boss.json('/api/admin/products')).data.products.find((p) => p.key === key)

    // 1. 统一模式：一次性码固定 1 次（可一次提交多个），一码多用式支持设定次数并由分享者选择
    const tk = (await mkp({ name: 'Twice', mode: 'multi', max_uses: 5 })).data.key
    assert.equal((await prod(tk)).max_uses, 5)
    const capped = (await mkp({ name: 'Capped', mode: 'single', max_uses: 5 })).data.key
    assert.equal((await prod(capped)).max_uses, 1)
    const ts = await new Client().devLogin('twice-sharer')
    assert.equal((await ts.json('/api/codes', 'POST', { product_key: tk, codes: 'TW-X', uses: 6 })).data.error, 'bad_uses')
    assert.equal((await ts.json('/api/codes', 'POST', { product_key: tk, codes: 'TW-1', uses: 2 })).data.added, 1)
    assert.equal((await prod(tk)).available, 2)
    const u = []
    for (const n of ['tw-a', 'tw-b', 'tw-c']) u.push(await new Client().devLogin(n))
    const a = (await u[0].json('/api/claim', 'POST', { product_key: tk })).data.claim
    const b = (await u[1].json('/api/claim', 'POST', { product_key: tk })).data.claim
    assert.equal(a.code, 'TW-1')
    assert.equal(b.code, 'TW-1')
    assert.equal(a.code_uses, 2)
    assert.equal((await u[2].json('/api/claim', 'POST', { product_key: tk })).data.error, 'empty')
    const sc = (await ts.json('/api/my/shared')).data.codes.find((x) => x.code === 'TW-1')
    assert.equal(sc.used, 2)
    assert.equal(sc.status, 'claimed')
    const xd = (await mkp({ name: '小豆2', mode: 'single' })).data.key
    await ts.json('/api/codes', 'POST', { product_key: xd, codes: 'XD-1\nXD-2', uses: 2 })
    assert.equal((await ts.json('/api/my/shared')).data.codes.find((x) => x.code === 'XD-1').max_uses, 1)
    assert.equal((await ts.json('/api/my/shared')).data.codes.find((x) => x.code === 'XD-2').max_uses, 1)
    ok('统一模式：一次性码固定 1 次且可提交多个，一码多用式按分享者所选次数分发')

    // 2. 兑换时限
    assert.equal((await boss.json('/api/admin/settings')).data.settings.redeem_window_minutes, 30)
    const near = (x, want) => assert.ok(Math.abs(x - want) < 5000, `${x} vs ${want}`)
    near(a.redeem_by, a.claimed_at + 30 * 60_000)
    const mc = (await u[0].json('/api/my/claimed')).data.claims.find((x) => x.id === a.id)
    assert.equal(mc.redeem_by, a.redeem_by)
    const wk = (await mkp({ name: 'Window90', mode: 'single', redeem_window_minutes: 90 })).data.key
    const nk = (await mkp({ name: 'NoWindow', mode: 'single', redeem_window_minutes: 0 })).data.key
    assert.equal((await mkp({ name: 'BadWin', mode: 'single', redeem_window_minutes: -1 })).data.error, 'bad_redeem_window')
    assert.equal((await prod(wk)).redeem_window_minutes, 90)
    assert.equal((await prod(nk)).redeem_window_minutes, 0)
    assert.equal((await prod(tk)).redeem_window_minutes, 30)
    await ts.json('/api/codes', 'POST', { product_key: wk, codes: 'W-1' })
    await ts.json('/api/codes', 'POST', { product_key: nk, codes: 'N-1' })
    const w = (await u[2].json('/api/claim', 'POST', { product_key: wk })).data.claim
    near(w.redeem_by, w.claimed_at + 90 * 60_000)
    const nw = (await u[2].json('/api/claim', 'POST', { product_key: nk })).data.claim
    assert.equal(nw.redeem_by, null)
    assert.equal((await boss.json('/api/admin/settings', 'PUT', { redeem_window_minutes: -5 })).status, 400)
    assert.equal((await boss.json('/api/admin/settings', 'PUT', { redeem_window_minutes: 10 })).status, 200)
    assert.equal((await prod(tk)).redeem_window_minutes, 10)
    await ts.json('/api/codes', 'POST', { product_key: capped, codes: 'C-1' })
    const c10 = (await u[2].json('/api/claim', 'POST', { product_key: capped })).data.claim
    near(c10.redeem_by, c10.claimed_at + 10 * 60_000)
    near((await u[0].json('/api/my/claimed')).data.claims.find((x) => x.id === a.id).redeem_by, a.claimed_at + 30 * 60_000)
    await boss.json('/api/admin/settings', 'PUT', { redeem_window_minutes: 30 })
    ok('兑换时限：领码时算好截止时间，全站默认 30 分钟可改，产品可单独设，0 不提醒；改设置不影响已经领到的')

    // 3. 提交格式选项
    const fk = (
      await mkp({
        name: 'Fmt6',
        mode: 'single',
        code_format: { accept: 'code', min_len: 6, max_len: 6, letter_case: 'upper', symbols: false, hint: '在个人中心复制 6 位大写码' },
      })
    ).data.key
    const fp = await prod(fk)
    assert.equal(fp.format_hint, '邀请码：6 位，只能有数字、大写字母')
    assert.equal(fp.code_format.min_len, 6)
    assert.equal(fp.code_format.hint, '在个人中心复制 6 位大写码')
    const fs = await new Client().devLogin('fmt-sharer')
    const bad1 = await fs.json('/api/codes', 'POST', { product_key: fk, codes: 'ABC123\nabc123' })
    assert.equal(bad1.data.error, 'bad_format')
    assert.match(bad1.data.message, /abc123.*大写/)
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: fk, codes: 'ABC12' })).data.error, 'bad_format')
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: fk, codes: 'ABC123\nXYZ789' })).data.added, 2)
    ok('格式选项：位数、大写等按选项检查，不对的整批拒绝并说清哪个码哪里不对')

    const bad = await mkp({ name: 'BadFmt', mode: 'single', code_format: { require_digit: true, digits: false } })
    assert.equal(bad.status, 400)
    assert.equal(bad.data.error, 'bad_format_options')
    ok('格式选项自相矛盾时拒绝保存')

    const uk = (await mkp({ name: 'UrlOnly', mode: 'multi', max_uses: 3, code_format: { accept: 'url', url_hosts: ['example.com'] } }))
      .data.key
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: uk, codes: 'ABC123' })).data.error, 'bad_format')
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: uk, codes: 'https://evil.com/i/1' })).data.error, 'bad_format')
    const longUrl = 'https://app.example.com/invite?code=' + 'x'.repeat(300)
    const okUrl = await fs.json('/api/codes', 'POST', { product_key: uk, codes: longUrl })
    assert.equal(okUrl.data.added, 1, JSON.stringify(okUrl.data))
    const got = (await u[1].json('/api/claim', 'POST', { product_key: uk })).data.claim
    assert.equal(got.code, longUrl)
    ok('可以只收邀请链接并限定域名；链接比普通码长也能放')

    const pk = (await mkp({ name: 'OldRe', mode: 'single', code_pattern: '[A-Z0-9]{8}' })).data.key
    let ap = await adminProd(pk)
    assert.equal(ap.code_format, null)
    assert.equal(ap.format_from_pattern.min_len, 8)
    assert.equal(ap.format_from_pattern.letter_case, 'upper')
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: pk, codes: 'abc' })).data.error, 'bad_format')
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: pk, codes: 'ABCD1234' })).data.added, 1)
    const cf = (await adminProd('chatterfly'))
    assert.equal(cf.format_from_pattern, null)
    assert.equal(cf.code_pattern, 'CF-[A-Z0-9]{4}')
    const pt = await boss.json(`/api/admin/products/${pk}`, 'PATCH', { code_format: { ...ap.format_from_pattern, accept: 'both' } })
    assert.equal(pt.status, 200, JSON.stringify(pt.data))
    ap = await adminProd(pk)
    assert.equal(ap.code_pattern, null)
    assert.equal(ap.code_format.accept, 'both')
    assert.equal((await fs.json('/api/codes', 'POST', { product_key: pk, codes: 'https://x.org/a' })).data.added, 1)
    assert.equal((await boss.json(`/api/admin/products/${pk}`, 'PATCH', { description: '改说明' })).status, 200)
    assert.equal((await adminProd(pk)).code_format.accept, 'both')
    ok('旧正则照旧生效；能看懂的给出对应选项，保存选项后旧正则清掉；只改别的设置不会丢格式')
  }

  console.log('广场固定排序')
  {
    const sharer = await new Client().devLogin('stable-order-sharer')
    const taker = await new Client().devLogin('stable-order-taker')
    const guest = new Client()
    const order = async (client = guest) => (await client.json('/api/products')).data.products.map((p) => p.key)
    const before = await order()
    const keys = []
    for (const name of ['AStableOrder', 'ZStableOrder']) {
      const r = await boss.json('/api/admin/products', 'POST', { name, mode: 'single' })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      keys.push(r.data.key)
    }
    const expected = [...before, ...keys]
    const unchanged = async () => {
      for (const client of [guest, sharer, taker]) assert.deepEqual(await order(client), expected)
    }
    await unchanged()
    for (const key of keys) {
      assert.equal((await sharer.json('/api/codes', 'POST', { product_key: key, codes: `ORDER-${key}` })).data.added, 1)
      await unchanged()
    }
    for (const key of keys) {
      const r = await taker.json('/api/claim', 'POST', { product_key: key })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      assert.equal((await guest.json('/api/products')).data.products.find((p) => p.key === key).available, 0)
      await unchanged()
    }
    assert.equal((await boss.json(`/api/admin/products/${keys[0]}`, 'PATCH', { name: '0StableRenamed', login_required: true })).status, 200)
    await unchanged()
    assert.equal((await sharer.json('/api/codes', 'POST', { product_key: keys[1], codes: 'ORDER-RESTOCKED' })).data.added, 1)
    await unchanged()
    for (const key of keys) assert.equal((await boss.json(`/api/admin/products/${key}`, 'PATCH', { active: false, login_required: false })).status, 200)
    assert.deepEqual(await order(), before)
    ok('新增产品排在末尾；分享、领空、补码、改名和登录状态变化都不改变已有产品顺序')
  }

  // --- 新增功能集成测试：前缀补全、有效期模式、二次分享申诉、私信、网站反馈、更新日志、报告问题+12h冷静期、审计日志、通知渠道 ---
  {
    const mkp = (b) => boss.json('/api/admin/products', 'POST', b)
    const prod = async (key) => (await new Client().json('/api/products')).data.products.find((p) => p.key === key)

    // A. 固定前缀补充式填写
    const pk = (
      await mkp({
        name: 'PrefixProd',
        mode: 'single',
        code_format: { accept: 'code', prefix: 'PRE-', min_len: 4, max_len: 4, letter_case: 'upper', symbols: false, hint: '只需填写后 4 位大写码' },
      })
    ).data.key
    const ps = await new Client().devLogin('prefix-sharer')
    assert.equal((await ps.json('/api/codes', 'POST', { product_key: pk, codes: 'ABCD' })).data.added, 1)
    assert.equal((await ps.json('/api/my/shared')).data.codes.find((x) => x.product_key === pk).code, 'PRE-ABCD')
    ok('补充式填写固定前缀：后端自动拼合并校验后半部分')

    // B. 强制有效期模式 + 申诉 + 5 分类报告问题（不想要 -> 扣分、放回号池、匿名通知分享者、同产品 12h 冷静期）
    const ek = (await mkp({ name: 'ExpReq', mode: 'single', expiry_mode: 'required' })).data.key
    assert.equal((await ps.json('/api/codes', 'POST', { product_key: ek, codes: 'EXP-1' })).data.error, 'expires_at_required')
    const future = Date.now() + 24 * 60 * 60 * 1000
    assert.equal((await ps.json('/api/codes', 'POST', { product_key: ek, codes: 'EXP-1', expires_at: future })).data.added, 1)

    const otherKey = (await mkp({ name: 'OtherFree', mode: 'single' })).data.key
    await ps.json('/api/codes', 'POST', { product_key: otherKey, codes: 'OTH-1' })

    const buyer = await new Client().devLogin('unwanted-buyer')
    const c1 = (await buyer.json('/api/claim', 'POST', { product_key: ek })).data.claim
    assert.equal(c1.code, 'EXP-1')
    const rep = await buyer.json(`/api/claims/${c1.id}/report`, 'POST', { category: 'unwanted', reason: '暂时不需要了' })
    assert.equal(rep.status, 200)
    assert.equal(rep.data.returned_to_pool, true)
    assert.equal(rep.data.credit_deducted, 5)
    assert.ok(rep.data.cooldown_until > Date.now())

    // 12 小时冷静期内无法再次领同一产品，但可以正常领其他产品
    const blocked = await buyer.json('/api/claim', 'POST', { product_key: ek })
    assert.equal(blocked.status, 429)
    assert.equal(blocked.data.error, 'unwanted_cooldown')
    const okOther = await buyer.json('/api/claim', 'POST', { product_key: otherKey })
    assert.equal(okOther.status, 200)

    // 码已放回号池，其他用户可领到，且分享者收到匿名通知（不含领取人用户名）
    const buyer2 = await new Client().devLogin('unwanted-buyer-2')
    const c2 = (await buyer2.json('/api/claim', 'POST', { product_key: ek })).data.claim
    assert.equal(c2.code, 'EXP-1')
    const sharerMsgs = (await ps.json('/api/my/messages')).data.messages
    assert.ok(sharerMsgs.some((m) => m.content.includes('重新放回号池') && !m.content.includes('unwanted-buyer')))
    ok('不想要这个码：扣 5 信用分、重新放回号池、匿名通知分享者、同产品进入 12 小时冷静期且不影响其他产品')

    // C. 二次分享申诉 + 审批入池
    const appRes = await ps.json('/api/appeals', 'POST', { product_key: otherKey, code: 'OTH-1', reason: '官方重置了该邀请码额度' })
    assert.equal(appRes.status, 200)
    const appId = appRes.data.id
    assert.equal((await boss.json(`/api/admin/appeals/${appId}/approve`, 'POST', { admin_note: '核实通过' })).status, 200)
    assert.equal((await prod(otherKey)).available, 1)
    ok('二次分享申诉：用户提交理由后管理员可审批放行重新入池')

    // D. 用户详情、管理员私信与用户回复、网站反馈（已解决/未解决）、更新日志/公告、通知渠道、操作审计日志
    const prof = await new Client().json('/api/users/prefix-sharer')
    assert.equal(prof.status, 200)
    assert.equal(prof.data.user.username, 'prefix-sharer')
    assert.equal(prof.data.user.id, undefined)

    const dm = await boss.json('/api/admin/messages', 'POST', { username: 'prefix-sharer', content: '请检查你的邀请码格式' })
    assert.equal(dm.status, 200)
    assert.equal((await ps.json(`/api/my/messages/${dm.data.id}/reply`, 'POST', { content: '收到，已修正' })).status, 200)
    assert.equal((await boss.json(`/api/admin/messages/${dm.data.id}/handle`, 'POST', { reply_content: '感谢配合' })).status, 200)

    const fb = await ps.json('/api/feedback', 'POST', { category: 'suggestion', content: '希望在广场页面增加按产品筛选的功能' })
    assert.equal(fb.status, 201)
    assert.equal((await boss.json(`/api/admin/feedback/${fb.data.id}/resolve`, 'POST', { status: 'resolved', admin_note: '已上线筛选功能', notify_user: true })).status, 200)
    assert.equal((await ps.json('/api/my/feedback')).data.feedback[0].status, 'resolved')

    const cl = await boss.json('/api/admin/changelogs', 'POST', { kind: 'announcement', title: '测试公告', content: '全站公告内容', force_show: true })
    assert.equal(cl.status, 200)
    assert.ok((await new Client().json('/api/changelogs')).data.announcements.some((a) => a.id === cl.data.id))

    assert.equal((await ps.json('/api/my/notify-settings', 'PUT', { enabled: true, webhook_url: 'http://127.0.0.1/hook' })).status, 400)
    assert.equal((await ps.json('/api/my/notify-settings', 'PUT', { enabled: true, webhook_url: 'https://example.com/hook' })).status, 200)

    const audits = (await boss.json('/api/admin/audit-logs')).data.logs
    assert.ok(audits.length > 0)
    ok('用户详情、管理员双向私信、网站反馈、更新日志公告、站外通知防 SSRF 及管理员操作审计日志全部通过')
  }

  console.log(`\n全部通过：${passed} 项`)
} catch (e) {
  console.error('\n测试失败：', e)
  process.exitCode = 1
} finally {
  mock.close()
}
