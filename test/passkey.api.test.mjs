// Passkey 登录的接口测试：绑定、登录、改名、删除，以及各种该拒绝的情况。
// 由 scripts/test-api.sh 和 scripts/test-node.sh 在 api.test.mjs 之后跑（同一个测试库，DEV_LOGIN=1）。
//   BASE=http://127.0.0.1:8798 node test/passkey.api.test.mjs
import assert from 'node:assert/strict'
import { FakeAuthenticator } from './passkey-authenticator.mjs'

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
  async json(path, method = 'GET', body, origin = ORIGIN) {
    const res = await this.raw(path, {
      method,
      headers: method === 'GET' ? {} : { origin, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json(), headers: res.headers }
  }
  async devLogin(u, tl = 2) {
    const res = await this.raw(`/api/auth/dev-login?u=${encodeURIComponent(u)}&tl=${tl}`)
    assert.equal(res.status, 302)
    return this
  }
  async addPasskey(dev, name) {
    const o = await this.json('/api/auth/passkey/register/options', 'POST')
    assert.equal(o.status, 200, JSON.stringify(o.data))
    return this.json('/api/auth/passkey/register', 'POST', { name, credential: dev.create(o.data.options) })
  }
  async passkeyLogin(dev, tweak = {}) {
    const o = await this.json('/api/auth/passkey/login/options', 'POST')
    assert.equal(o.status, 200, JSON.stringify(o.data))
    const credential = dev.get(o.data.options, tweak)
    return { ...(await this.json('/api/auth/passkey/login', 'POST', { credential })), credential }
  }
}

try {
  console.log('Passkey 登录')

  const anon = new Client()
  assert.equal((await anon.json('/api/auth/passkey/register/options', 'POST')).status, 401)
  assert.equal((await anon.json('/api/my/passkeys')).status, 401)
  ok('没登录不能绑定、不能看 Passkey 列表')

  const alice = await new Client().devLogin('pk_alice')
  const aliceMe = (await alice.json('/api/me')).data.user
  const aliceDev = new FakeAuthenticator({ origin: ORIGIN })
  {
    const o = await alice.json('/api/auth/passkey/register/options', 'POST')
    assert.equal(o.status, 200)
    assert.equal(o.headers.get('cache-control'), 'no-store')
    assert.equal(o.data.options.rp.id, new URL(BASE).hostname)
    assert.equal(o.data.options.user.name, 'pk_alice')
    assert.equal(o.data.options.authenticatorSelection.userVerification, 'required')
    assert.deepEqual(o.data.options.excludeCredentials, [])
    assert.ok(alice.jar.pk_chal)
    const cred = aliceDev.create(o.data.options)
    const r = await alice.json('/api/auth/passkey/register', 'POST', { name: '  我的  iPhone ', credential: cred })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.equal(r.data.passkey.name, '我的 iPhone')
    assert.equal(r.data.passkey.backed_up, 1)
    assert.equal(alice.jar.pk_chal, undefined)
    ok('登录后能绑定 Passkey，返回 no-store，挑战用完就清掉')

    // 同一个挑战再交一次：挑战已经用掉了
    alice.jar.pk_chal = 'used-or-made-up'
    const again = await alice.json('/api/auth/passkey/register', 'POST', { credential: cred })
    assert.equal(again.status, 400)
    assert.equal(again.data.error, 'challenge_expired')
    ok('挑战不能重复用')

    const dup = await alice.addPasskey(aliceDev, 'x')
    assert.equal(dup.status, 409)
    assert.equal(dup.data.error, 'passkey_exists')
    ok('同一个 Passkey 不能重复绑定')

    const o2 = await alice.json('/api/auth/passkey/register/options', 'POST')
    assert.equal(o2.data.options.excludeCredentials.length, 1)
    assert.equal(o2.data.options.user.id, o.data.options.user.id)
    ok('再绑时告诉设备已有哪些（防止同一台设备重复绑），用户标识保持不变')
  }

  {
    const list = await alice.json('/api/my/passkeys')
    assert.equal(list.status, 200)
    assert.equal(list.data.passkeys.length, 1)
    assert.equal(list.data.passkeys[0].last_used_at, null)
    assert.equal(list.data.can_add, true)
    assert.equal(list.headers.get('cache-control'), 'no-store')
    assert.ok(!('public_key' in list.data.passkeys[0]))
    ok('Passkey 列表只给名字和时间，不给公钥')
  }

  // 用 Passkey 登录：拿到的会话和 OAuth 登录的一样
  const fresh = new Client()
  {
    const r = await fresh.passkeyLogin(aliceDev)
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.ok(fresh.jar.sid)
    const me = (await fresh.json('/api/me')).data.user
    assert.deepEqual(me, aliceMe)
    assert.equal((await fresh.json('/api/my/claimed')).status, 200)
    const list = await fresh.json('/api/my/passkeys')
    assert.ok(list.data.passkeys[0].last_used_at)
    ok('没登录时能用 Passkey 登录，拿到的是同一个账号、同样权限')

    // 同一个签名再交一次（换个新挑战也不行）
    fresh.jar.pk_chal = 'nope'
    const replay = await fresh.json('/api/auth/passkey/login', 'POST', { credential: r.credential })
    assert.equal(replay.status, 400)
    const o = await fresh.json('/api/auth/passkey/login/options', 'POST')
    assert.equal(o.status, 200)
    const replay2 = await fresh.json('/api/auth/passkey/login', 'POST', { credential: r.credential })
    assert.equal(replay2.status, 400)
    ok('登录签名不能重放')
  }

  {
    const c = new Client()
    const noCookie = await c.json('/api/auth/passkey/login', 'POST', { credential: aliceDev.get({ challenge: 'x', rpId: new URL(BASE).hostname }) })
    assert.equal(noCookie.status, 400)
    assert.equal(noCookie.data.error, 'challenge_expired')
    ok('没先拿登录参数直接登录被拒')

    const stranger = new FakeAuthenticator({ origin: ORIGIN })
    stranger.userHandle = ''
    const r = await c.passkeyLogin(stranger)
    assert.equal(r.status, 404)
    assert.equal(r.data.error, 'passkey_unknown')
    assert.equal(c.jar.sid, undefined)
    ok('没绑定过的 Passkey 不能登录')

    const evil = await c.passkeyLogin(aliceDev, { origin: 'https://evil.example' })
    assert.equal(evil.status, 400)
    assert.equal(c.jar.sid, undefined)
    ok('别的网站发起的 Passkey 签名不能登录')

    const o = await c.json('/api/auth/passkey/login/options', 'POST')
    const cred = aliceDev.get(o.data.options)
    cred.response.userHandle = 'c29tZW9uZS1lbHNl'
    const wrongHandle = await c.json('/api/auth/passkey/login', 'POST', { credential: cred })
    assert.equal(wrongHandle.status, 400)
    ok('用户标识对不上不能登录')

    const cross = await c.json('/api/auth/passkey/login/options', 'POST', undefined, 'https://evil.example')
    assert.equal(cross.status, 403)
    ok('跨站请求被拒')
  }

  // 管理员用 Passkey 登录后仍然是管理员
  {
    const boss = await new Client().devLogin('admin')
    const dev = new FakeAuthenticator({ origin: ORIGIN, alg: -8 })
    assert.equal((await boss.addPasskey(dev, '管理员的钥匙')).status, 200)
    const c = new Client()
    assert.equal((await c.passkeyLogin(dev)).status, 200)
    const me = (await c.json('/api/me')).data.user
    assert.equal(me.username, 'admin')
    assert.equal(me.is_admin, true)
    assert.equal((await c.json('/api/admin/settings')).status, 200)
    ok('管理员用 Passkey 登录，权限和 OAuth 登录一样')
  }

  // 改名、删除，别人的动不了
  {
    const bob = await new Client().devLogin('pk_bob')
    const id = (await alice.json('/api/my/passkeys')).data.passkeys[0].id
    assert.equal((await bob.json(`/api/my/passkeys/${id}`, 'PATCH', { name: 'hack' })).status, 404)
    assert.equal((await bob.json(`/api/my/passkeys/${id}`, 'DELETE')).status, 404)
    ok('别人的 Passkey 改不了、删不了')

    assert.equal((await alice.json(`/api/my/passkeys/${id}`, 'PATCH', { name: '  ' })).status, 400)
    const ren = await alice.json(`/api/my/passkeys/${id}`, 'PATCH', { name: 'MacBook' })
    assert.equal(ren.status, 200)
    assert.equal((await alice.json('/api/my/passkeys')).data.passkeys[0].name, 'MacBook')
    ok('可以改名，名字不能为空')

    assert.equal((await alice.json(`/api/my/passkeys/${id}`, 'DELETE')).status, 200)
    assert.equal((await alice.json('/api/my/passkeys')).data.passkeys.length, 0)
    const c = new Client()
    const r = await c.passkeyLogin(aliceDev)
    assert.equal(r.status, 404)
    ok('删掉后这个 Passkey 不能再登录')
  }

  // 每人最多 10 个
  {
    const many = await new Client().devLogin('pk_many')
    for (let i = 0; i < 10; i++) assert.equal((await many.addPasskey(new FakeAuthenticator({ origin: ORIGIN }), `k${i}`)).status, 200)
    const r = await many.json('/api/auth/passkey/register/options', 'POST')
    assert.equal(r.status, 409)
    assert.equal(r.data.error, 'too_many_passkeys')
    ok('每个账号最多绑 10 个')
  }

  // 测试账号不能绑
  {
    const t = new Client()
    let s = 0
    for (const password of ['test-pass', 'new-pass-9']) {
      s = (await t.json('/api/auth/test-login', 'POST', { password })).status
      if (s === 200) break
    }
    if (s === 200) {
      const r = await t.json('/api/auth/passkey/register/options', 'POST')
      assert.equal(r.status, 403)
      assert.equal((await t.json('/api/my/passkeys')).data.can_add, false)
      ok('测试账号不能绑定 Passkey')
    }
  }

  console.log(`\nPasskey 接口全部通过：${passed} 项`)
} catch (e) {
  console.error('\nPasskey 接口测试失败：', e)
  process.exitCode = 1
}
