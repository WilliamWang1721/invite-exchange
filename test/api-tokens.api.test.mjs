// 标准 API（/api/v1 + 个人 API 令牌）的接口测试：BASE=http://127.0.0.1:8798 node test/api-tokens.api.test.mjs
// 在 api.test.mjs 之后跑（同一个服务、同一个库）。不碰 LDC：涉及钱的接口只测「没确认被拦」和「确认后对不存在的单回 404」。
import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const ORIGIN = new URL(BASE).origin
let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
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
    return { status: res.status, headers: res.headers, data: await res.json() }
  }
  async devLogin(u, tl = 2) {
    const res = await this.raw(`/api/auth/dev-login?u=${encodeURIComponent(u)}&tl=${tl}`)
    assert.equal(res.status, 302)
    return this
  }
}

/** 只带令牌、不带 Cookie、不带 Origin 的调用（像脚本或 AI 那样） */
async function call(token, path, method = 'GET', body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  return { status: res.status, headers: res.headers, data }
}

try {
  const boss = await new Client().devLogin('admin')
  const alice = await new Client().devLogin('tok_alice')

  console.log('API 令牌')
  let aliceTok, aliceRead, bossTok
  {
    const made = await alice.json('/api/my/api-tokens', 'POST', { name: '我的脚本' })
    assert.equal(made.status, 200, JSON.stringify(made.data))
    aliceTok = made.data.token
    assert.match(aliceTok, /^iex_[A-Za-z0-9_-]{40,}$/)
    assert.equal(made.data.scope, 'write')
    assert.ok(aliceTok.startsWith(made.data.prefix))
    const list = await alice.json('/api/my/api-tokens')
    assert.equal(list.status, 200)
    assert.equal(list.data.tokens.length, 1)
    assert.equal(JSON.stringify(list.data).includes(aliceTok), false)
    assert.equal(list.data.tokens[0].name, '我的脚本')
    ok('网页上生成令牌，原文只在生成时返回一次，列表里只有前缀')

    aliceRead = (await alice.json('/api/my/api-tokens', 'POST', { name: '只读', scope: 'read', expires_days: 30 })).data.token
    assert.ok(aliceRead)
    assert.equal((await alice.json('/api/my/api-tokens', 'POST', { name: '' })).status, 400)
    assert.equal((await alice.json('/api/my/api-tokens', 'POST', { name: 'x', scope: 'admin' })).status, 400)
    assert.equal((await alice.json('/api/my/api-tokens', 'POST', { name: 'x', expires_days: 999 })).status, 400)
    assert.equal((await new Client().json('/api/my/api-tokens', 'POST', { name: 'x' })).status, 401)
    ok('只读令牌和有效期；名字、范围、有效期不对或没登录都被拒')

    bossTok = (await boss.json('/api/my/api-tokens', 'POST', { name: 'admin bot' })).data.token
    assert.ok(bossTok)
  }

  console.log('用令牌调接口：权限和登录一样')
  {
    const me = await call(aliceTok, '/api/v1/me')
    assert.equal(me.status, 200)
    assert.equal(me.data.user.username, 'tok_alice')
    assert.equal(me.data.user.is_admin, false)
    assert.equal((await call(aliceTok, '/api/me')).data.user.username, 'tok_alice')
    assert.equal((await call(null, '/api/v1/me')).data.user, null)
    ok('/api/v1/me 和 /api/me 都认令牌；不带令牌就是没登录')

    const bad = await call('iex_nope', '/api/v1/me')
    assert.equal(bad.status, 401)
    assert.equal(bad.data.error, 'bad_token')
    assert.equal((await call('garbage', '/api/v1/me')).status, 401)
    ok('无效令牌回 401，不会悄悄当成没登录')

    assert.equal((await call(aliceTok, '/api/v1/admin/summary')).status, 403)
    const sum = await call(bossTok, '/api/v1/admin/summary')
    assert.equal(sum.status, 200, JSON.stringify(sum.data))
    assert.equal((await call(bossTok, '/api/v1/me')).data.user.is_admin, true)
    ok('普通用户的令牌调不了管理接口，管理员的令牌可以')

    // 写操作：令牌不需要 Origin 头
    const prod = await call(bossTok, '/api/v1/admin/products', 'POST', { name: 'TokenProd', mode: 'single' })
    assert.equal(prod.status, 200, JSON.stringify(prod.data))
    const shared = await call(aliceTok, '/api/v1/codes', 'POST', { product_key: prod.data.key, codes: 'TOK-1\nTOK-2', note: '' })
    assert.equal(shared.status, 200, JSON.stringify(shared.data))
    assert.equal(shared.data.added, 2)
    const mine = await call(aliceTok, '/api/v1/my/shared')
    assert.equal(mine.status, 200)
    assert.ok(mine.data.codes.some((c) => c.code === 'TOK-1'))
    ok('令牌能直接做写操作（分享码、建产品），不需要 Origin；网页上也能看到')

    // 网页的 Cookie 写操作还是要同源
    const noOrigin = await alice.raw('/api/my/api-tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' })
    assert.equal(noOrigin.status, 403)
    ok('Cookie 登录的写操作照旧要同源 Origin')
  }

  console.log('令牌的限制')
  {
    const ro = await call(aliceRead, '/api/v1/codes', 'POST', { product_key: 'tokenprod', codes: 'TOK-3', note: '' })
    assert.equal(ro.status, 403)
    assert.equal(ro.data.error, 'token_read_only')
    assert.equal((await call(aliceRead, '/api/v1/my/shared')).status, 200)
    ok('只读令牌能查，不能改')

    for (const [path, method, tok] of [
      ['/api/v1/my/api-tokens', 'GET', aliceTok],
      ['/api/v1/my/api-tokens', 'POST', aliceTok],
      ['/api/v1/auth/logout', 'POST', aliceTok],
      ['/api/v1/my/passkeys', 'GET', aliceTok],
      ['/api/v1/admin/credentials', 'GET', bossTok],
      ['/api/v1/dev/trust/age-stakes', 'POST', aliceTok],
      ['/api/v1/my/api%2Dtokens', 'POST', aliceTok],
      ['/api/my/api-tokens', 'GET', aliceTok],
    ]) {
      const r = await call(tok, path, method, method === 'GET' ? undefined : { name: 'x' })
      assert.equal(r.status, 403, `${method} ${path} ${JSON.stringify(r.data)}`)
      assert.equal(r.data.error, 'token_not_allowed')
    }
    ok('令牌管理、登录、Passkey、站点凭证、开发测试接口只能在网页上用')

    const refund = await call(aliceTok, '/api/v1/deposits/dep-none/refund', 'POST')
    assert.equal(refund.status, 428)
    assert.equal(refund.data.error, 'confirm_required')
    const refund2 = await call(aliceTok, '/api/v1/deposits/dep-none/refund', 'POST', undefined, { 'x-confirm-money': 'yes' })
    assert.equal(refund2.status, 404)
    const bulk = await call(bossTok, '/api/v1/admin/deposits/bulk-refund', 'POST', { ids: [] })
    assert.equal(bulk.status, 428)
    const payout = await call(bossTok, '/api/v1/admin/payouts/999999/send-now', 'POST')
    assert.equal(payout.status, 428)
    const resolve = await call(bossTok, '/api/v1/admin/reports/999999/resolve', 'POST', { action: 'dismiss' })
    assert.equal(resolve.status, 428)
    ok('退押金、发奖励这类发钱的操作要带 X-Confirm-Money: yes，否则 428')
  }

  console.log('审计、撤销、限流')
  {
    const logs = await alice.json('/api/my/api-tokens/logs')
    assert.equal(logs.status, 200)
    const paths = logs.data.logs.map((l) => `${l.method} ${l.path} ${l.status}`)
    assert.ok(paths.includes('POST /codes 200'), paths.join('\n'))
    assert.ok(paths.includes('POST /deposits/dep-none/refund 428'), paths.join('\n'))
    assert.ok(paths.some((p) => p.startsWith('POST /codes 403')), paths.join('\n'))
    assert.equal(paths.some((p) => p.startsWith('GET /me ')), false)
    assert.equal(typeof logs.data.has_more, 'boolean')
    const list = (await alice.json('/api/my/api-tokens')).data.tokens
    assert.ok(list.find((t) => t.name === '我的脚本').last_used_at > 0)
    ok('写操作和被拒的请求都有记录，读操作只更新最近使用时间')

    const id = (await alice.json('/api/my/api-tokens')).data.tokens.find((t) => t.name === '只读').id
    assert.equal((await alice.json(`/api/my/api-tokens/${id}`, 'DELETE')).status, 200)
    assert.equal((await call(aliceRead, '/api/v1/me')).status, 401)
    assert.equal((await alice.json(`/api/my/api-tokens/${id}`, 'DELETE')).status, 404)
    const other = (await boss.json('/api/my/api-tokens')).data.tokens[0].id
    assert.equal((await alice.json(`/api/my/api-tokens/${other}`, 'DELETE')).status, 404)
    assert.equal((await call(bossTok, '/api/v1/me')).status, 200)
    ok('撤销后立即失效；撤销不了别人的令牌')

    const bob = await new Client().devLogin('tok_bob')
    const many = []
    for (let i = 0; i < 9; i++) many.push((await bob.json('/api/my/api-tokens', 'POST', { name: `t${i}` })).status)
    assert.deepEqual(many, Array(9).fill(200))
    const fast = (await bob.json('/api/my/api-tokens', 'POST', { name: 'fast' })).data.token
    assert.equal((await bob.json('/api/my/api-tokens', 'POST', { name: 'eleventh' })).status, 409)
    // 同时发好几个生成请求也不会超过上限
    const carol = await new Client().devLogin('tok_carol')
    const burst = await Promise.all(Array.from({ length: 14 }, (_, i) => carol.json('/api/my/api-tokens', 'POST', { name: `b${i}` })))
    assert.equal(burst.filter((r) => r.status === 200).length, 10)
    assert.equal((await carol.json('/api/my/api-tokens')).data.tokens.length, 10)
    ok('每人最多 10 个令牌')

    let limited = null
    for (let i = 0; i < 260 && !limited; i++) {
      const r = await call(fast, '/api/v1/me')
      if (r.status === 429) limited = r
    }
    assert.ok(limited, '超过每分钟上限应该回 429')
    assert.equal(limited.data.error, 'rate_limited')
    assert.ok(Number(limited.headers.get('retry-after')) > 0)
    ok('每个令牌每分钟有请求上限，超了回 429 和 Retry-After')
  }

  console.log('文档')
  {
    const spec = await call(null, '/api/v1/openapi.json')
    assert.equal(spec.status, 200)
    assert.equal(spec.data.openapi, '3.1.0')
    assert.equal(spec.data.servers[0].url, `${ORIGIN}/api/v1`)
    assert.ok(spec.data.paths['/me'].get)
    assert.ok(spec.data.paths['/products/{key}/deposit'].post['x-creates-payment'])
    assert.ok(spec.data.paths['/deposits/{id}/refund'].post['x-money'])
    assert.equal(spec.data.paths['/my/api-tokens'], undefined)
    assert.deepEqual(spec.data.paths['/me'].get.security, [{ bearer: [] }, {}])
    assert.equal(spec.data.paths['/admin/settings'].put.requestBody.required, true)
    assert.ok(spec.data.paths['/admin/reports/{id}/resolve'].post['x-money'])
    assert.equal(spec.data.paths['/auth/logout'], undefined)
    assert.equal(spec.data.paths['/admin/credentials'], undefined)
    const ids = Object.values(spec.data.paths).flatMap((p) => Object.values(p).map((o) => o.operationId))
    assert.equal(new Set(ids).size, ids.length, '每个 operationId 都不重复')
    const llms = await call(null, '/api/v1/llms.txt')
    assert.equal(llms.status, 200)
    assert.match(llms.data, /Authorization: Bearer/)
    const docs = await fetch(BASE + '/api/v1/docs')
    assert.equal(docs.status, 200)
    assert.match(await docs.text(), /邀请码交换 API/)
    assert.equal((await call(null, '/api/v1')).data.version, 'v1')
    ok('OpenAPI、llms.txt、文档页都能打开；只能在网页上用的接口不在文档里')
  }

  console.log(`\n${passed} 项全部通过`)
} catch (e) {
  console.error(e)
  process.exit(1)
}
