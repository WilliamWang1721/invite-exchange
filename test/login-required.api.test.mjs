// 「未登录不可查看」开关的接口测试：BASE=http://127.0.0.1:8798 node test/login-required.api.test.mjs
// 在 api.test.mjs 之后跑（同一个服务、同一个库）。不碰 LDC，不会有任何收款或退款。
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

try {
  const boss = await new Client().devLogin('admin')
  const guest = new Client()
  const find = async (cl, name) => (await cl.json('/api/products')).data.products.find((p) => p.name === name)

  console.log('未登录不可查看')
  {
    const made = await boss.json('/api/admin/products', 'POST', {
      name: 'LockedOne',
      mode: 'single',
      description: '只给登录用户看',
      login_required: true,
    })
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const open = await boss.json('/api/admin/products', 'POST', { name: 'OpenOne', mode: 'single' })
    assert.equal(open.status, 200, JSON.stringify(open.data))
    const lockedKey = made.data.key

    const list = (await boss.json('/api/admin/products')).data.products
    assert.equal(list.find((p) => p.key === lockedKey).login_required, 1)
    assert.equal(list.find((p) => p.name === 'OpenOne').login_required, 0)
    ok('管理员新建产品时可以打开开关，后台列表里能看到 login_required')

    const sharer = await new Client().devLogin('lr_sharer')
    assert.equal((await sharer.json('/api/codes', 'POST', { product_key: lockedKey, codes: 'LR-1\nLR-2' })).status, 200)

    const g = await find(guest, 'LockedOne')
    assert.deepEqual(g, { key: lockedKey, name: 'LockedOne', description: '只给登录用户看', login_required: 1, locked: 1 })
    const gOpen = await find(guest, 'OpenOne')
    assert.equal(gOpen.locked, undefined)
    assert.equal(typeof gOpen.available, 'number')
    ok('没登录：开了开关的产品只给名称和说明，没有库存等数据；没开的照常')

    const s = await find(sharer, 'LockedOne')
    assert.equal(s.locked, undefined)
    assert.equal(s.available, 2)
    assert.equal(s.mine_available, 2)
    assert.equal(s.login_required, 1)
    ok('登录后：同一个产品照常看到全部数据')

    const ch = await guest.json(`/api/products/${lockedKey}/chains`)
    assert.equal(ch.status, 401)
    assert.equal(ch.data.error, 'login_required')
    assert.equal(ch.headers.get('x-login-required'), '1')
    assert.equal((await sharer.json(`/api/products/${lockedKey}/chains`)).status, 200)
    ok('没登录查接力链图：直接回 401 登录提示（带边缘缓存标记），登录后正常')

    const totals = async (cl) => (await cl.json('/api/products')).data.totals
    {
      const [gt, st] = [await totals(guest), await totals(sharer)]
      assert.equal(st.available - gt.available, 2)
      assert.equal(st.claimed - gt.claimed, 0)
      assert.ok(st.sharers - gt.sharers >= 0)
    }

    const taker = await new Client().devLogin('lr_taker')
    const claimed = await taker.json('/api/claim', 'POST', { product_key: lockedKey })
    assert.equal(claimed.status, 200, JSON.stringify(claimed.data))
    ok('登录用户照常领取')

    {
      const [gt, st] = [await totals(guest), await totals(sharer)]
      assert.equal(st.available - gt.available, 1)
      assert.equal(st.claimed - gt.claimed, 1)
    }
    ok('没登录时全站总数不算这类产品的库存和领取')

    assert.equal((await boss.json(`/api/admin/products/${lockedKey}`, 'PATCH', { login_required: false })).status, 200)
    const g2 = await find(guest, 'LockedOne')
    assert.equal(g2.locked, undefined)
    assert.equal(g2.available, 1)
    assert.equal(g2.claimed, 1)
    assert.equal((await guest.json(`/api/products/${lockedKey}/chains`)).status, 200)
    ok('管理员关掉开关后，没登录的人马上能看到数据')

    assert.equal((await boss.json(`/api/admin/products/${lockedKey}`, 'PATCH', { description: '改说明' })).status, 200)
    assert.equal((await boss.json('/api/admin/products')).data.products.find((p) => p.key === lockedKey).login_required, 0)
    assert.equal((await boss.json(`/api/admin/products/${lockedKey}`, 'PATCH', { login_required: true })).status, 200)
    assert.equal((await boss.json(`/api/admin/products/${lockedKey}`, 'PATCH', { description: '再改说明' })).status, 200)
    assert.equal((await boss.json('/api/admin/products')).data.products.find((p) => p.key === lockedKey).login_required, 1)
    assert.equal((await find(guest, 'LockedOne')).locked, 1)
    ok('改别的设置不会动这个开关；重新打开后没登录又看不到')
  }

  console.log(`\n全部通过（${passed} 项）`)
} catch (e) {
  console.error(e)
  process.exitCode = 1
}
