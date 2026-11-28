// LINUX DO 微应用入口测试（worker/mapp.ts）：平台 JWT 验签、白名单转发、付款跳网页版、私信提醒。
// 由 scripts/test-api.sh 在同一个 wrangler dev 上跑。8800 是假 LinuxDO OAuth，8802 是假论坛（JWKS、用户资料、私信投递）。
import http from 'node:http'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign as cryptoSign, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const ORIGIN = new URL(BASE).origin
const FORUM = 'http://127.0.0.1:8802'
const AUD = 'https://exchange.test'
const APP_ID = '019a2a58-0000-7000-8000-00000000abcd'
let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
}

// ---------- 平台签名密钥 ----------
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const kid = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
const jwk = { ...publicKey.export({ format: 'jwk' }), alg: 'ES256', use: 'sig', kid }
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' })

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function token(sub, over = {}, { key = privateKey, header = {} } = {}) {
  const t = Math.floor(Date.now() / 1000)
  const claims = {
    iss: FORUM, aud: AUD, sub: String(sub), app_id: APP_ID, channel: 'production', version: '1.0.0',
    trust_level: 2, scopes: ['network.request'], iat: t, nbf: t, exp: t + 900,
    jti: randomBytes(12).toString('base64url'), htm: 'POST', htu: `${AUD}/api/mapp/rpc`, ...over,
  }
  const h = b64({ alg: 'ES256', typ: 'mini-app-access+jwt', kid, ...header })
  const p = b64(claims)
  const s = cryptoSign('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  return `${h}.${p}.${s}`
}

// ---------- 假论坛 + 假 OAuth ----------
const profiles = { mapp_user: { id: 770001, username: 'mapp_user', name: '微应用用户', avatar_template: '/user_avatar/x/mapp_user/{size}/1.png' }, admin: { id: 1, username: 'admin' } }
const deliveries = []
const forum = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const send = (s, o) => res.writeHead(s, { 'content-type': 'application/json' }).end(o === undefined ? '' : JSON.stringify(o))
    if (req.url === '/mini-app-api/jwks') return send(200, { keys: [jwk] })
    const m = req.url.match(/^\/u\/([^/]+)\.json$/)
    if (m) return profiles[m[1]] ? send(200, { user: profiles[m[1]] }) : send(404, {})
    if (req.url === '/mini-app-api/notification-deliveries' && req.method === 'POST') {
      deliveries.push({ auth: req.headers.authorization, body: JSON.parse(body) })
      return send(202)
    }
    send(404, {})
  })
})
const oauth = http.createServer((req, res) => {
  const send = (o) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o))
  if (req.url === '/oauth2/token') return send({ access_token: 'tok-mapp' })
  if (req.url === '/api/user') return send({ id: 770001, username: 'mapp_user', name: '微应用用户', trust_level: 2, active: true, silenced: false })
  res.writeHead(404).end()
})
await new Promise((r) => forum.listen(8802, '127.0.0.1', r))
await new Promise((r) => oauth.listen(8800, '127.0.0.1', r))

async function rpc(tok, method, path, body, extra = {}) {
  const res = await fetch(`${BASE}/api/mapp/rpc`, {
    method: 'POST',
    headers: { origin: FORUM, 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(extra.headers ?? {}) },
    body: JSON.stringify({ method, path, body, profile: extra.profile }),
  })
  return { status: res.status, cors: res.headers.get('access-control-allow-origin'), data: await res.json() }
}

// 测试里直接改库：Node 版（scripts/test-node.sh 传 DB_FILE）用 node:sqlite，Workers 版用 wrangler
const d1 = process.env.DB_FILE
  ? async (sql) => {
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(process.env.DB_FILE)
      try {
        db.exec(sql)
      } finally {
        db.close()
      }
    }
  : async (sql) =>
      execFileSync('npx', ['wrangler', 'd1', 'execute', 'invite-exchange', '--local', '-c', 'test/wrangler.test.jsonc', '--persist-to', '.wrangler-test', '--command', sql], { stdio: 'pipe' })

class Jar {
  jar = {}
  cookie = () => Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ')
  async get(path) {
    const res = await fetch(BASE + path, { redirect: 'manual', headers: { cookie: this.cookie() } })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';')
      const i = kv.indexOf('=')
      if (/Max-Age=0/i.test(c) || kv.slice(i + 1) === '') delete this.jar[kv.slice(0, i)]
      else this.jar[kv.slice(0, i)] = kv.slice(i + 1)
    }
    return res
  }
}

const epaySign = (params, secret) =>
  createHash('md5')
    .update(Object.keys(params).filter((k) => params[k] !== '' && k !== 'sign' && k !== 'sign_type').sort().map((k) => `${k}=${params[k]}`).join('&') + secret)
    .digest('hex')

try {
  // 跨域预检
  {
    const res = await fetch(`${BASE}/api/mapp/rpc`, { method: 'OPTIONS', headers: { origin: FORUM, 'access-control-request-method': 'POST' } })
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('access-control-allow-origin'), FORUM)
    assert.match(res.headers.get('access-control-allow-headers'), /Authorization/)
    ok('跨域预检只放行论坛来源')
  }

  // 自检页：开没开、认的地址、公钥取没取到
  {
    const res = await fetch(`${BASE}/api/mapp/health`)
    assert.equal(res.status, 200)
    const h = await res.json()
    assert.equal(h.enabled, true)
    assert.equal(h.app_id, APP_ID)
    assert.equal(h.issuer, FORUM)
    assert.equal(h.audience, AUD)
    assert.equal(h.jwks.ok, true)
    assert.equal(h.jwks.error, null)
    ok('自检页能看到入口开着、论坛和本站地址、公钥已取到')
  }

  // 访客（没带 JWT）能看广场
  {
    const r = await rpc(null, 'GET', '/products')
    assert.equal(r.status, 200)
    assert.equal(r.cors, FORUM)
    assert.ok(Array.isArray(r.data.products))
    const me = await rpc(null, 'GET', '/me')
    assert.equal(me.data.user, null)
    ok('论坛访客不带令牌也能看广场，/me 是未登录')
  }

  // 各种坏令牌
  {
    const t = Math.floor(Date.now() / 1000)
    const bads = {
      签名不对: token(770001, {}, { key: other.privateKey }),
      过期: token(770001, { iat: t - 1000, nbf: t - 1000, exp: t - 100 }),
      别的应用: token(770001, { app_id: '019a2a58-0000-7000-8000-000000000000' }),
      沙箱构建: token(770001, { channel: 'sandbox' }),
      别的地址: token(770001, { htu: `${AUD}/api/other` }),
      别的方法: token(770001, { htm: 'GET' }),
      别的社区: token(770001, { iss: 'https://evil.example' }),
      有效期太长: token(770001, { exp: t + 3600 }),
      不认识的kid: token(770001, {}, { header: { kid: 'f'.repeat(64) } }),
      带jku: token(770001, {}, { header: { jku: 'https://evil.example/jwks' } }),
    }
    // 拒绝时带上是哪一项没对上，方便在微应用里直接看出原因
    const reasons = {
      签名不对: 'signature', 过期: 'time', 别的应用: 'app_id', 沙箱构建: 'channel', 别的地址: 'htu', 别的方法: 'htm',
      别的社区: 'iss', 有效期太长: 'claims', 不认识的kid: 'kid', 带jku: 'header',
    }
    for (const [name, tok] of Object.entries(bads)) {
      const r = await rpc(tok, 'GET', '/me')
      assert.equal(r.status, 401, name)
      assert.equal(r.data.error, 'mapp_auth', name)
      assert.equal(r.data.reason, reasons[name], name)
      assert.equal(r.cors, FORUM, name)
    }
    const wrongAud = await rpc(token(770001, { aud: 'https://other.example' }), 'GET', '/me')
    assert.equal(wrongAud.data.reason, 'aud')
    assert.match(wrongAud.data.message, /服务器地址/)
    const r = await rpc('not-a-jwt', 'GET', '/me')
    assert.equal(r.status, 401)
    ok('签名、过期、应用、渠道、地址、方法、社区、kid 不对的令牌都拒绝')
  }

  // 第一次来的用户：前端报的用户名到论坛核对编号，对上才用
  const tok = () => token(770001)
  {
    const r = await rpc(tok(), 'GET', '/me', undefined, { profile: { username: 'mapp_user' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.user.username, 'mapp_user')
    assert.equal(r.data.user.is_admin, false)
    ok('新用户：论坛资料核对通过，用真用户名建账号')
  }
  {
    // 冒充 admin：论坛上 admin 的编号不是 770002，不认这个名字
    const r = await rpc(token(770002), 'GET', '/me', undefined, { profile: { username: 'admin' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.user.username, 'ld770002')
    assert.equal(r.data.user.is_admin, false)
    const a = await rpc(token(770002), 'GET', '/admin/settings')
    assert.equal(a.status, 404)
    assert.equal(a.data.error, 'not_in_mapp')
    ok('报假用户名不认（用占位名），后台接口不在白名单')
  }
  {
    for (const [m, p] of [['POST', '/auth/logout'], ['GET', '/my/passkeys'], ['GET', '/ldc/notify'], ['GET', '/codes/%2e%2e/admin/settings'], ['GET', '/dev/trust/x']]) {
      const r = await rpc(tok(), m, p)
      assert.equal(r.status, 404, p)
    }
    const r = await rpc(tok(), 'GET', '/me', undefined, { headers: { origin: 'https://evil.example' } })
    assert.equal(r.status, 403)
    const g = await fetch(`${BASE}/api/mapp/rpc`)
    assert.equal(g.status, 405)
    ok('登录、Passkey、付款回调、路径穿越都转不过去；别的网站来源拒绝')
  }

  {
    const r = await rpc(tok(), 'POST', '/feedback', { kind: 'suggestion', title: '微应用体验建议', content: '希望在微应用里也能方便地提交网站反馈。' })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.ok(r.data.id)
    assert.equal((await rpc(tok(), 'GET', '/admin/feedback')).status, 404)
    ok('微应用可提交网站反馈，不能访问管理员反馈列表')
  }

  // 付款：微应用拿不到付款链接，改成去网页版付
  let stakeId
  {
    const r = await rpc(tok(), 'POST', '/trust/stakes', { amount_cents: 5000 })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.equal(r.data.url, null)
    assert.equal(r.data.pay_on_site, `${AUD}/api/mapp/pay`)
    assert.match(r.data.id, /^stk-/)
    stakeId = r.data.id
    const s = await rpc(tok(), 'GET', `/mapp/pay-status?id=${stakeId}`)
    assert.equal(s.data.paid, false)
    const other = await rpc(token(770002), 'GET', `/mapp/pay-status?id=${stakeId}`)
    assert.equal(other.status, 404)
    ok('信用押金：付款链接留在服务器，微应用只拿到网页版付款地址；别人查不到这张单')
  }
  {
    const web = new Jar()
    // 网页版没登录：记下要付款，先去 LINUX DO 登录
    let res = await web.get('/api/mapp/pay')
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/api/auth/login')
    assert.ok(web.jar.mapp_pay)
    res = await web.get('/api/auth/login')
    const state = new URL(res.headers.get('location')).searchParams.get('state')
    res = await web.get(`/api/auth/callback?code=abc&state=${state}`)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/api/mapp/pay')
    assert.ok(web.jar.sid, '登录后有会话')
    assert.ok(!web.jar.mapp_pay)
    res = await web.get('/api/mapp/pay')
    assert.equal(res.status, 302)
    const pay = new URL(res.headers.get('location'))
    assert.equal(pay.origin + pay.pathname, 'http://127.0.0.1:8800/epay/pay/submit.php')
    assert.equal(pay.searchParams.get('out_trade_no'), stakeId)
    ok('网页版：先用 LINUX DO 登录，回来直接跳到这张单的付款页')

    // 微应用先建的账号用的是占位名，或者用户在论坛改过名：网页版再登录要能把名字换过来，不能 500
    await d1("UPDATE users SET username = 'ld770001', name = NULL WHERE linuxdo_id = 770001")
    const again = new Jar()
    res = await again.get('/api/auth/login')
    const state2 = new URL(res.headers.get('location')).searchParams.get('state')
    res = await again.get(`/api/auth/callback?code=abc&state=${state2}`)
    assert.equal(res.status, 302, `改过名的老用户登录不该出错：${res.status}`)
    assert.ok(again.jar.sid, '改名后登录也有会话')
    const me = await again.get('/api/me')
    assert.equal((await me.json()).user.username, 'mapp_user')
    ok('改过名（或微应用占位名）的老用户用 LINUX DO 网页登录：正常登录并换成新名字')

    // LDC 回调照常记账，微应用查到已到账
    const q = Object.fromEntries(pay.searchParams)
    const n = { pid: q.pid, trade_no: `T-${q.out_trade_no}`, out_trade_no: q.out_trade_no, type: 'epay', name: q.name, money: q.money, trade_status: 'TRADE_SUCCESS', sign_type: 'MD5' }
    n.sign = epaySign(n, 'ldc-secret')
    const nr = await fetch(`${BASE}/api/ldc/notify?${new URLSearchParams(n)}`)
    assert.equal(await nr.text(), 'success')
    const s = await rpc(tok(), 'GET', `/mapp/pay-status?id=${stakeId}`)
    assert.equal(s.data.paid, true)
    res = await web.get('/api/mapp/pay')
    assert.equal(res.status, 200)
    assert.match(await res.text(), /已经付过/)
    ok('付完 LDC 回调记账，微应用查到已到账；再打开付款页提示已付过')
  }
  {
    const web = new Jar()
    await web.get('/api/auth/dev-login?u=someone_else')
    const res = await web.get('/api/mapp/pay')
    assert.equal(res.status, 200)
    assert.match(await res.text(), /没有待付款的单/)
    ok('网页版登录的是别的账号：不跳付款，提示用同一个账号')
  }

  // 贡献者直付：沿用微应用审核过的固定跳转地址，不轮询或伪报到账
  {
    const uid = (await rpc(tok(), 'GET', '/me')).data.user.id
    const contributor = (await rpc(token(770002), 'GET', '/me')).data.user.id
    const t = Date.now()
    await d1(`INSERT INTO codes (id, sharer_id, product_key, code, created_at)
      SELECT 'code-mapp-tip', ${contributor}, product_key, 'MAPP-TIP', ${t} FROM codes LIMIT 1;
      INSERT INTO claims (id, code_id, product_key, sharer_id, user_id, code, claimed_at)
      SELECT 'claim-mapp-tip', id, product_key, sharer_id, ${uid}, code, ${t} FROM codes WHERE id = 'code-mapp-tip';`)
    const tipUrl = 'https://credit.linux.do/paying/online?token=mapp-contributor'
    const pref = await rpc(token(770002), 'POST', '/my/prefs', { accept_tips: true, tip_url: tipUrl })
    assert.equal(pref.status, 200, JSON.stringify(pref.data))
    const r = await rpc(tok(), 'POST', '/tips', { target: 'sharer', claim_id: 'claim-mapp-tip' })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.equal(r.data.direct, true)
    assert.equal(r.data.url, null)
    assert.equal(r.data.pay_on_site, `${AUD}/api/mapp/pay`)
    assert.equal((await rpc(tok(), 'GET', `/mapp/pay-status?id=${r.data.id}`)).status, 404)

    const web = new Jar()
    let login = await web.get('/api/auth/login')
    const state = new URL(login.headers.get('location')).searchParams.get('state')
    await web.get(`/api/auth/callback?code=abc&state=${state}`)
    let pay = await web.get('/api/mapp/pay')
    assert.equal(pay.status, 302)
    assert.equal(pay.headers.get('location'), tipUrl)
    await rpc(token(770002), 'POST', '/my/prefs', { accept_tips: false })
    pay = await web.get('/api/mapp/pay')
    assert.equal(pay.status, 200)
    assert.match(await pay.text(), /未开启接受打赏/)
    assert.equal((await rpc(tok(), 'POST', '/tips', { target: 'sharer', claim_id: 'claim-mapp-tip' })).data.error, 'tips_disabled')
    ok('贡献者直付用固定网页版跳转，不确认到账；关闭后旧跳转也不能继续打赏')
  }

  // 私信提醒
  {
    const bad = await rpc(tok(), 'POST', '/mapp/notify', { token: 'x', deliveryUrl: 'https://evil.example/mini-app-api/notification-deliveries' })
    assert.equal(bad.status, 400)
    const site = await fetch(`${BASE}/api/mapp/notify`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' })
    assert.equal(site.status, 401)
    const r = await rpc(tok(), 'POST', '/mapp/notify', { token: 'permit-1', deliveryUrl: `${FORUM}/mini-app-api/notification-deliveries`, expiresAt: Date.now() + 86400000 })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    const st = await rpc(tok(), 'GET', '/mapp/notify')
    assert.equal(st.data.armed, true)
    ok('提醒许可：只收论坛的投递地址，只能从微应用存')

    // 造一个「排到了」：直接往库里写一笔已付押金和留码
    const uid = (await rpc(tok(), 'GET', '/me')).data.user.id
    const t = Date.now()
    await d1(
      `INSERT INTO relay_deposits (id, user_id, product_key, amount_cents, status, queued, created_at, updated_at, paid_at)
         SELECT 'dep-mapp-test', ${uid}, product_key, 100, 'paid', 1, ${t}, ${t}, ${t} FROM codes LIMIT 1;
       INSERT INTO relay_queue_offers (id, product_key, deposit_id, user_id, code_id, status, offered_at, expires_at, updated_at)
         SELECT 'off-mapp-test', product_key, 'dep-mapp-test', ${uid}, id, 'offered', ${t}, ${t + 30 * 60000}, ${t}
           FROM codes WHERE product_key = (SELECT product_key FROM relay_deposits WHERE id = 'dep-mapp-test') LIMIT 1;`,
    )
    // 任何一次写操作之后都会顺手发
    await rpc(tok(), 'POST', '/my/prefs', { onboarded: true })
    for (let i = 0; i < 50 && !deliveries.length; i++) await new Promise((r) => setTimeout(r, 100))
    assert.equal(deliveries.length, 1)
    assert.equal(deliveries[0].auth, 'Bearer permit-1')
    assert.equal(deliveries[0].body.query.view, 'mine')
    assert.ok(deliveries[0].body.params.product)
    assert.ok(Number(deliveries[0].body.params.minutes) >= 29)
    await rpc(tok(), 'POST', '/my/prefs', { onboarded: true })
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(deliveries.length, 1, '同一次排到不重复发')
    const after = await rpc(tok(), 'GET', '/mapp/notify')
    assert.equal(after.data.armed, false)
    ok('排到时把许可交给论坛发私信，一张许可只发一次')

    // 通用的「微应用通知」许可：单独计数，不算排到提醒
    assert.equal((await rpc(tok(), 'POST', '/mapp/notify', { template: 'other', token: 'p', deliveryUrl: `${FORUM}/mini-app-api/notification-deliveries` })).status, 400)
    const nr = await rpc(tok(), 'POST', '/mapp/notify', { template: 'notice', token: 'notice-1', deliveryUrl: `${FORUM}/mini-app-api/notification-deliveries`, expiresAt: Date.now() + 86400000 })
    assert.equal(nr.status, 200, JSON.stringify(nr.data))
    const ns = (await rpc(tok(), 'GET', '/mapp/notify')).data
    assert.deepEqual([ns.armed, ns.notice], [false, 1])
    const dm = (await rpc(tok(), 'GET', '/my/dm')).data
    assert.deepEqual([dm.ready, dm.mapp_permits], [true, 1])
    ok('通用微应用通知许可：只收认识的模板，和排到提醒分开计数，私信设置里看得到次数')
  }

  console.log(`\n微应用入口：${passed} 项通过`)
} finally {
  try {
    await d1(`DELETE FROM relay_queue_offers WHERE id = 'off-mapp-test'; DELETE FROM relay_deposits WHERE id = 'dep-mapp-test';
      DELETE FROM claims WHERE id = 'claim-mapp-tip'; DELETE FROM codes WHERE id = 'code-mapp-tip';`)
  } catch {
    // 没造成就算了
  }
  forum.close()
  oauth.close()
}
