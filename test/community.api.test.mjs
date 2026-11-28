// 新手引导、贡献排行榜、感谢打赏的接口测试。在 api.test.mjs 之后跑（同一个测试服务器和数据库），
// 用自己的用户名和产品，不依赖前面测试留下的数据。打赏全程用假的 LINUX DO Credit，不会有真的 LDC 付款。
import http from 'node:http'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const ORIGIN = new URL(BASE).origin
let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
}

// 和微应用测试一样，直接插入升级前已创建的旧打赏单，继续验证历史资金的转交。
const d1 = process.env.DB_FILE
  ? async (sql) => {
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(process.env.DB_FILE)
      try { db.exec(sql) } finally { db.close() }
    }
  : async (sql) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'invite-exchange', '--local', '-c', 'test/wrangler.test.jsonc', '--persist-to', '.wrangler-test', '--command', sql], { stdio: 'pipe' })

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

// 假 LINUX DO Credit：只记录转账请求，能按单号查单
const distributes = []
const seen = new Set()
const orders = new Map() // out_trade_no → { trade_no, money }
let failNext = 0
let loseNext = 0 // 记下这笔但不回应（模拟到账了、回应丢了）
let queryFailNext = 0
const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const send = (status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
    if (req.url === '/lpay/distribute' && req.method === 'POST') {
      if (req.headers.authorization !== 'Basic ' + Buffer.from('ldc-test:ldc-secret').toString('base64')) {
        return send(401, { error_msg: '凭证不对' })
      }
      const b = JSON.parse(body)
      if (failNext > 0) {
        failNext--
        return send(500, { error_msg: 'LDC 维护中' })
      }
      if (seen.has(b.out_trade_no)) return send(400, { error_msg: '订单号重复' })
      seen.add(b.out_trade_no)
      distributes.push(b)
      const trade_no = String(7000 + distributes.length)
      orders.set(b.out_trade_no, { trade_no, money: Number(b.amount).toFixed(2) })
      if (loseNext > 0) {
        loseNext--
        return req.socket.destroy()
      }
      return send(200, { error_msg: '', data: { trade_no } })
    }
    if (req.url.startsWith('/epay/api.php?') && req.method === 'GET') {
      const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
      if (q.act !== 'order' || q.pid !== 'ldc-test' || q.key !== 'ldc-secret') return send(400, { code: -1, msg: '凭证不对' })
      if (queryFailNext > 0) {
        queryFailNext--
        return send(500, { code: -1, msg: 'LDC 维护中' })
      }
      const o = orders.get(q.out_trade_no)
      if (!o) return send(404, { code: -1, msg: '订单不存在' })
      return send(200, { code: 1, msg: '查询订单号成功！', trade_no: o.trade_no, out_trade_no: q.out_trade_no, money: o.money, status: 1 })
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

// 模拟 LDC 付款成功的回调
async function notifyPaid(url, overrides = {}) {
  const u = new URL(url)
  const p = Object.fromEntries(u.searchParams)
  const q = {
    pid: 'ldc-test',
    trade_no: `T${Math.floor(Math.random() * 1e9)}`,
    out_trade_no: p.out_trade_no,
    type: 'epay',
    name: p.name,
    money: p.money,
    trade_status: 'TRADE_SUCCESS',
    ...overrides,
  }
  delete q.sign
  q.sign = overrides.sign ?? epaySign(q, 'ldc-secret')
  q.sign_type = 'MD5'
  const res = await fetch(`${BASE}/api/ldc/notify?${new URLSearchParams(q)}`)
  return { status: res.status, text: await res.text() }
}

try {
  const boss = await new Client().devLogin('admin')
  const giver = await new Client().devLogin('cm_giver')
  const taker = await new Client().devLogin('cm_taker')
  const taker2 = await new Client().devLogin('cm_taker2')
  const quiet = await new Client().devLogin('cm_quiet')
  const taker4 = await new Client().devLogin('cm_taker4')

  console.log('新手引导')
  {
    assert.equal((await new Client().json('/api/my/prefs')).status, 401)
    const p0 = await giver.json('/api/my/prefs')
    assert.deepEqual(p0.data, { onboarded: false, show_on_leaderboard: false, accept_tips: false, tip_url: null })
    ok('新用户还没看过引导，默认不上排行榜')

    const p1 = await giver.json('/api/my/prefs', 'POST', { onboarded: true })
    assert.deepEqual(p1.data, { onboarded: true, show_on_leaderboard: false, accept_tips: false, tip_url: null })
    const p2 = await giver.json('/api/my/prefs', 'POST', { show_on_leaderboard: true })
    assert.deepEqual(p2.data, { onboarded: true, show_on_leaderboard: true, accept_tips: false, tip_url: null })
    ok('看完引导记一次，之后改展示设置不会把引导状态清掉')

    // /api/me 登录后直接带上偏好（网页不用再单独请求 /my/prefs）；没登录不带
    assert.deepEqual((await giver.json('/api/me')).data.prefs, p2.data)
    assert.equal('prefs' in (await new Client().json('/api/me')).data, false)
    ok('/api/me 登录后带上偏好，没登录不带')

    const bad = await giver.raw('/api/my/prefs', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ show_on_leaderboard: false }),
    })
    assert.equal(bad.status, 403)
    ok('别的网站不能替用户改设置')
  }

  // 准备：一个产品，giver 和 quiet 各分享几个码
  const mk = await boss.json('/api/admin/products', 'POST', { name: 'CmProd', mode: 'single', max_codes_per_user: 10 })
  assert.equal(mk.status, 200, JSON.stringify(mk.data))
  const key = 'cmprod'
  assert.equal((await giver.json('/api/codes', 'POST', { product_key: key, codes: 'CM-G1\nCM-G2' })).status, 200)
  assert.equal((await quiet.json('/api/codes', 'POST', { product_key: key, codes: 'CM-Q1' })).status, 200)

  console.log('贡献排行榜')
  {
    // 领三次，每个码各被领一次（随机轮流发，所以不确定谁先被领）
    const claimRes = []
    for (const c of [taker, taker2, taker4]) {
      const r = await c.json('/api/claim', 'POST', { product_key: key })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      claimRes.push(r.data.claim)
      assert.equal(r.data.claim.sharer_accepts_tips, 0)
    }
    const board = (await new Client().json('/api/leaderboard')).data
    const names = board.entries.map((e) => e.username)
    assert.ok(names.includes('cm_giver'))
    assert.ok(!names.includes('cm_quiet'), '没勾选展示的人不出现')
    const g = board.entries.find((e) => e.username === 'cm_giver')
    assert.equal(g.contributions, 2)
    assert.equal(g.codes, 2)
    assert.equal(board.me, null)
    for (let i = 1; i < board.entries.length; i++) {
      assert.ok(board.entries[i - 1].contributions >= board.entries[i].contributions)
      assert.equal(board.entries[i].rank, i + 1)
    }
    ok('排行榜按贡献（码被领走的次数）从多到少，只有勾选展示的人')

    const meQuiet = (await quiet.json('/api/leaderboard')).data.me
    assert.deepEqual(meQuiet, { show_on_leaderboard: false, contributions: 1, rank: null })
    const meGiver = (await giver.json('/api/leaderboard?range=30d')).data
    assert.equal(meGiver.range, '30d')
    assert.equal(meGiver.me.show_on_leaderboard, true)
    assert.equal(meGiver.me.contributions, 2)
    assert.ok(meGiver.me.rank >= 1)
    ok('登录后能看到自己的贡献数和名次；没公开时不排名')

    await giver.json('/api/my/prefs', 'POST', { show_on_leaderboard: false })
    const after = (await new Client().json('/api/leaderboard')).data
    assert.ok(!after.entries.some((e) => e.username === 'cm_giver'))
    ok('取消展示后马上从排行榜消失')
    await giver.json('/api/my/prefs', 'POST', { show_on_leaderboard: true })

    globalThis.claims = claimRes
  }

  console.log('感谢打赏')
  {
    const [c1] = globalThis.claims
    // c1 是 taker 领的，找出是谁分享的
    const mine = (await taker.json('/api/my/claimed')).data.claims.find((x) => x.id === c1.id)
    assert.ok(mine)
    const sharer = mine.sharer_username
    const contributor = sharer === 'cm_giver' ? giver : quiet

    assert.equal(mine.sharer_accepts_tips, 0)
    assert.equal((await taker.json('/api/tips', 'POST', { target: 'sharer', claim_id: c1.id })).data.error, 'tips_disabled')
    assert.equal((await contributor.json('/api/my/prefs', 'POST', { accept_tips: true })).data.error, 'tip_url_required')
    assert.equal((await contributor.json('/api/my/prefs', 'POST', { accept_tips: 'true' })).status, 400)
    for (const tip_url of ['', 'javascript:alert(1)', 'https://evil.example/paying/online?token=x',
      'https://credit.linux.do.evil.example/paying/online?token=x', 'https://user@credit.linux.do/paying/online?token=x',
      'https://credit.linux.do/home?token=x', 'https://credit.linux.do/paying/online',
      'https://credit.linux.do/paying/online?token=x&return_url=https://evil.example',
      'https://credit.linux.do/paying/online?token=x&token=y']) {
      assert.equal((await contributor.json('/api/my/prefs', 'POST', { accept_tips: true, tip_url })).data.error, 'bad_tip_url', tip_url)
    }
    const tipUrl = 'https://credit.linux.do/paying/online?token=contributor-test'
    const enabled = await contributor.json('/api/my/prefs', 'POST', { accept_tips: true, tip_url: tipUrl })
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data))
    assert.equal(enabled.data.accept_tips, true)
    assert.equal(enabled.data.tip_url, tipUrl)
    await contributor.json('/api/my/prefs', 'POST', { onboarded: true, show_on_leaderboard: true })
    assert.equal((await contributor.json('/api/my/prefs')).data.tip_url, tipUrl)
    assert.equal((await taker.json('/api/my/prefs')).data.tip_url, null)
    assert.equal((await taker.json('/api/my/claimed')).data.claims.find((x) => x.id === c1.id).sharer_accepts_tips, 1)
    const beforeDirect = (await boss.json('/api/admin/tips')).data.tips.length
    const direct = await taker.json('/api/tips', 'POST', { target: 'sharer', claim_id: c1.id })
    assert.deepEqual(direct.data, { url: tipUrl, id: `direct-tip-${c1.id}`, direct: true })
    assert.equal((await taker.json(`/api/tips/${direct.data.id}`)).status, 404)
    assert.equal((await boss.json('/api/admin/tips')).data.tips.length, beforeDirect)
    assert.equal(distributes.length, 0)
    await contributor.json('/api/my/prefs', 'POST', { accept_tips: false })
    assert.equal((await taker.json('/api/my/claimed')).data.claims.find((x) => x.id === c1.id).sharer_accepts_tips, 0)
    assert.equal((await taker.json('/api/tips', 'POST', { target: 'sharer', claim_id: c1.id })).data.error, 'tips_disabled')
    ok('默认关闭；开启必须有合法 LDC 链接；直付不建站长收款单、不分发、不伪报已付；关闭马上生效')

    const legacyTip = async (amount) => {
      const id = `tip-${crypto.randomUUID()}`
      const amount_cents = Math.round(Number(amount) * 100)
      const t = Date.now()
      await d1(`INSERT INTO tips (id, from_user_id, target, to_user_id, claim_id, product_key, amount_cents, status, created_at, updated_at)
        SELECT '${id}', user_id, 'sharer', sharer_id, id, product_key, ${amount_cents}, 'pending', ${t}, ${t} FROM claims WHERE id = '${c1.id}'`)
      const q = new URLSearchParams({ out_trade_no: id, money: (amount_cents / 100).toFixed(2), name: '历史贡献者打赏' })
      return { data: { id, amount_cents, url: `http://127.0.0.1:8800/epay/pay/submit.php?${q}` } }
    }

    assert.equal((await new Client().json('/api/tips', 'POST', { target: 'platform', amount: 5 })).status, 401)
    for (const amount of [0.99, '0', 'abc', '1.234', -3]) {
      const r = await taker.json('/api/tips', 'POST', { target: 'platform', amount })
      assert.equal(r.status, 400, `${amount}: ${JSON.stringify(r.data)}`)
    }
    assert.equal((await taker.json('/api/tips', 'POST', { target: 'platform', amount: 10001 })).data.error, 'too_large')
    assert.equal((await taker.json('/api/tips', 'POST', { target: 'nobody', amount: 5 })).data.error, 'bad_target')
    ok('金额不能少于 1 LDC、不能超过上限、最多两位小数，要选打赏对象')

    assert.equal((await taker2.json('/api/tips', 'POST', { target: 'sharer', claim_id: c1.id, amount: 2 })).data.error, 'no_claim')
    assert.equal((await taker.json('/api/tips', 'POST', { target: 'sharer', claim_id: 'nope', amount: 2 })).data.error, 'no_claim')
    ok('只能打赏自己领到的码的分享者')

    // 打赏服务商
    const p = await taker.json('/api/tips', 'POST', { target: 'platform', amount: '1' })
    assert.equal(p.status, 200, JSON.stringify(p.data))
    const pu = new URL(p.data.url)
    assert.equal(pu.origin + pu.pathname, 'http://127.0.0.1:8800/epay/pay/submit.php')
    assert.equal(pu.searchParams.get('money'), '1.00')
    assert.equal(pu.searchParams.get('notify_url'), `${ORIGIN}/api/ldc/notify`)
    assert.equal(pu.searchParams.get('return_url'), `${ORIGIN}/?tip=${p.data.id}`)
    assert.equal(pu.searchParams.get('sign'), epaySign(Object.fromEntries(pu.searchParams), 'ldc-secret'))
    assert.equal((await taker.json(`/api/tips/${p.data.id}`)).data.tip.status, 'pending')
    assert.equal((await taker2.json(`/api/tips/${p.data.id}`)).status, 404)
    ok('打赏服务商：生成带签名的 LDC 付款链接，付完回到网站；别人查不到这笔')

    assert.equal((await notifyPaid(p.data.url, { money: '0.50' })).status, 400)
    assert.equal((await notifyPaid(p.data.url, { sign: 'x' })).status, 400)
    const paid = await notifyPaid(p.data.url)
    assert.equal(paid.text, 'success')
    assert.equal((await taker.json(`/api/tips/${p.data.id}`)).data.tip.status, 'paid')
    assert.equal((await notifyPaid(p.data.url)).text, 'success')
    assert.equal(distributes.length, 0)
    ok('回调验签、核对金额后记为已付；重复回调不出错；给服务商的不会转给任何人')

    // 升级前已创建的打赏：即使贡献者现在没开启，也要继续转交历史已付款项
    const s = await legacyTip('2.5')
    assert.equal(new URL(s.data.url).searchParams.get('money'), '2.50')
    assert.equal(s.data.amount_cents, 250)
    assert.equal((await notifyPaid(s.data.url)).text, 'success')
    // 回调里马上转；测试环境没有 waitUntil 时会直接等转完
    let t = (await taker.json(`/api/tips/${s.data.id}`)).data.tip
    for (let i = 0; i < 20 && t.status !== 'forwarded'; i++) {
      await new Promise((r) => setTimeout(r, 200))
      t = (await taker.json(`/api/tips/${s.data.id}`)).data.tip
    }
    assert.equal(t.status, 'forwarded')
    assert.equal(t.to_username, sharer)
    assert.equal(distributes.length, 1)
    assert.equal(distributes[0].username, sharer)
    assert.equal(distributes[0].amount, 2.5)
    assert.equal(distributes[0].out_trade_no, `fwd-${s.data.id}`)
    assert.match(distributes[0].remark, /cm_taker 打赏了你/)
    ok('历史打赏继续转给分享者，单号不和付款单撞；不受新接受打赏开关影响')

    // 转交失败 → 管理员重试
    failNext = 1
    const s2 = await legacyTip(3)
    await notifyPaid(s2.data.url)
    let t2 = (await taker.json(`/api/tips/${s2.data.id}`)).data.tip
    for (let i = 0; i < 20 && t2.status !== 'forward_failed'; i++) {
      await new Promise((r) => setTimeout(r, 200))
      t2 = (await taker.json(`/api/tips/${s2.data.id}`)).data.tip
    }
    assert.equal(t2.status, 'forward_failed')
    assert.equal((await taker.json(`/api/admin/tips/${s2.data.id}/retry`, 'POST')).status, 403)
    const list = (await boss.json('/api/admin/tips')).data
    assert.equal(list.tips[0].id, s2.data.id, '转交失败的排在最前')
    assert.equal(list.summary.failed_count, 1)
    assert.equal(list.summary.platform_cents, 100)
    assert.equal(list.summary.forwarded_cents, 250)
    const tipPage2 = (await boss.json('/api/admin/tips?limit=1&offset=1')).data
    assert.equal(tipPage2.summary, undefined)
    assert.equal(tipPage2.tips.length, 1)
    const retry = await boss.json(`/api/admin/tips/${s2.data.id}/retry`, 'POST')
    assert.equal(retry.status, 200, JSON.stringify(retry.data))
    assert.equal(retry.data.status, 'forwarded')
    assert.equal(distributes.length, 2)
    assert.equal((await boss.json(`/api/admin/tips/${s2.data.id}/retry`, 'POST')).data.error, 'not_retryable')
    ok('转交失败时管理员能看到并重试，转好后不能再重试（不会转两次）')

    // 转交其实到账了、回应丢了：当场查单确认，记为已转，不会再转一次
    loseNext = 1
    const s3 = await legacyTip(4)
    await notifyPaid(s3.data.url)
    let t3 = (await taker.json(`/api/tips/${s3.data.id}`)).data.tip
    for (let i = 0; i < 20 && t3.status !== 'forwarded'; i++) {
      await new Promise((r) => setTimeout(r, 200))
      t3 = (await taker.json(`/api/tips/${s3.data.id}`)).data.tip
    }
    assert.equal(t3.status, 'forwarded')
    assert.equal(distributes.length, 3)
    const row3 = (await boss.json('/api/admin/tips')).data.tips.find((x) => x.id === s3.data.id)
    assert.equal(row3.forward_trade_no, orders.get(`fwd-${s3.data.id}`).trade_no)
    ok('转交到账但回应丢了：查单确认已到账，记为已转')

    // 回应丢了、当时查单也失败 → 先记失败；重试时 LDC 回重复单 → 查单确认 → 记为已转，钱只转了一次
    loseNext = 1
    queryFailNext = 1
    const s4 = await legacyTip(5)
    await notifyPaid(s4.data.url)
    let t4 = (await taker.json(`/api/tips/${s4.data.id}`)).data.tip
    for (let i = 0; i < 20 && t4.status !== 'forward_failed'; i++) {
      await new Promise((r) => setTimeout(r, 200))
      t4 = (await taker.json(`/api/tips/${s4.data.id}`)).data.tip
    }
    assert.equal(t4.status, 'forward_failed')
    assert.equal(distributes.length, 4)
    const retry4 = await boss.json(`/api/admin/tips/${s4.data.id}/retry`, 'POST')
    assert.equal(retry4.data.status, 'forwarded', JSON.stringify(retry4.data))
    assert.equal(distributes.length, 4)
    assert.equal(distributes.filter((b) => b.out_trade_no === `fwd-${s4.data.id}`).length, 1)
    ok('重试时 LDC 回重复单：查单确认已到账就记为已转，不会卡在失败')

    // 测试账号收不了 LDC
    const tester = new Client()
    assert.equal((await tester.json('/api/auth/test-login', 'POST', { password: 'test-pass' })).status, 200)
    assert.equal((await tester.json('/api/my/prefs', 'POST', { accept_tips: true, tip_url: tipUrl })).data.error, 'not_ldc_user')
    assert.equal((await tester.json('/api/codes', 'POST', { product_key: key, codes: 'CM-T1' })).status, 200)
    const tk = await new Client().devLogin('cm_taker3')
    const tc = await tk.json('/api/claim', 'POST', { product_key: key })
    assert.equal(tc.status, 200, JSON.stringify(tc.data))
    if (tc.data.claim.sharer_username === '测试用户') {
      const r = await tk.json('/api/tips', 'POST', { target: 'sharer', claim_id: tc.data.claim.id, amount: 1 })
      assert.equal(r.data.error, 'not_ldc_user')
      ok('分享者是测试账号时不能打赏（收不了 LDC）')
    }

    // 没付的单太多
    const spam = await new Client().devLogin('cm_spam')
    for (let i = 0; i < 10; i++) assert.equal((await spam.json('/api/tips', 'POST', { target: 'platform', amount: 1 })).status, 200)
    assert.equal((await spam.json('/api/tips', 'POST', { target: 'platform', amount: 1 })).data.error, 'too_many_orders')
    ok('24 小时内最多 10 张没付的打赏单')
  }

  console.log(`\n全部通过：${passed} 项`)
} catch (e) {
  console.error('\n测试失败：', e)
  process.exitCode = 1
} finally {
  mock.close()
}
