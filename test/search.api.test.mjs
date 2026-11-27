// 站内搜索的接口测试。在 api.test.mjs 之后跑（同一个测试服务器和数据库），用自己的用户名和产品，
// 不依赖前面测试留下的数据。不碰 LDC，不会有任何付款或退款。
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
  constructor(ip) {
    // 每个没登录的客户端用自己的 IP，免得互相吃掉限流额度
    this.ip = ip ?? `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
  }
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
      headers: { cookie: this.cookie(), 'x-real-ip': this.ip, ...(init.headers ?? {}) },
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
    return { status: res.status, data: await res.json(), headers: res.headers }
  }
  async devLogin(u, tl = 2) {
    const res = await this.raw(`/api/auth/dev-login?u=${encodeURIComponent(u)}&tl=${tl}`)
    assert.equal(res.status, 302)
    return this
  }
  search(q, kind = 'all', page = 1) {
    return this.json(`/api/search?${new URLSearchParams({ q, kind, page: String(page) })}`)
  }
}

// oxlint-disable-next-line no-control-regex
const plain = (s) => (s ?? '').replace(/[\u0002\u0003]/g, '')
const keys = (r) => r.data.results.map((x) => `${x.kind}:${x.ref}`)

try {
  const boss = await new Client().devLogin('admin')
  const alice = await new Client().devLogin('se_alice')
  const bob = await new Client().devLogin('se_bob')
  const guest = new Client()

  // 准备：两个产品（一个之后下架），alice 分享码，bob 领一个
  for (const name of ['搜索测试专用产品', 'SeHidden Gadget']) {
    const mk = await boss.json('/api/admin/products', 'POST', { name, mode: 'single', description: '星辰大海的说明文字', max_codes_per_user: 10 })
    assert.equal(mk.status, 200, JSON.stringify(mk.data))
  }
  const pk = '搜索测试专用产品'
  assert.equal((await alice.json('/api/codes', 'POST', { product_key: pk, codes: 'SEARCHME-AAA111\nSEARCHME-BBB222', note: '周末有效' })).status, 200)
  const claim = await bob.json('/api/claim', 'POST', { product_key: pk })
  assert.equal(claim.status, 200, JSON.stringify(claim.data))

  console.log('公开搜索')
  {
    const r = await guest.search('专用产品')
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.ok(keys(r).includes(`product:${pk}`), JSON.stringify(r.data))
    const hit = r.data.results.find((x) => x.ref === pk)
    assert.equal(plain(hit.title), '搜索测试专用产品')
    assert.ok(hit.title.includes('\u0002专用产品\u0003'), '命中的词有高亮标记')
    assert.match(hit.meta, /池子里 1 个码/)
    ok('没登录能按中文关键词搜到上架的产品，命中的词带高亮，显示池子里剩几个码')

    const d = await guest.search('星辰大海')
    assert.ok(keys(d).includes(`product:${pk}`))
    ok('产品说明里的词也能搜到')

    const one = await guest.search('搜')
    assert.equal(one.status, 200)
    assert.ok(keys(one).includes(`product:${pk}`))
    const latin = await guest.search('gadget')
    assert.ok(keys(latin).includes('product:sehidden gadget'))
    ok('一两个字的短词、大小写不同的英文也能搜')

    const codes = await guest.search('SEARCHME')
    assert.equal(codes.data.results.length, 0, '码对没登录的人永远搜不到')
    assert.equal((await guest.search('SEARCHME', 'code')).status, 401)
    assert.equal((await guest.search('SEARCHME', 'mine')).status, 401)
    ok('没登录搜不到任何邀请码，也不能指定搜码或「我的」')

    assert.equal((await guest.search('   ')).status, 400)
    assert.equal((await guest.search('x', 'nope')).status, 401)
    ok('空关键词和不认识的种类会被拒绝')

    const c1 = await guest.search('星辰大海')
    assert.match(c1.headers.get('cache-control') ?? '', /public, max-age=60/)
    const c2 = await alice.search('星辰大海')
    assert.match(c2.headers.get('cache-control') ?? '', /private/)
    ok('没登录的结果可以共享缓存 60 秒，登录后的结果不缓存')
  }

  console.log('自己的记录')
  {
    const a = await alice.search('SEARCHME')
    const codeHits = a.data.results.filter((x) => x.kind === 'code')
    assert.equal(codeHits.length, 2, JSON.stringify(a.data))
    assert.ok(codeHits.every((x) => x.mine))
    assert.ok(codeHits.some((x) => plain(x.snippet).includes('SEARCHME-AAA111')))
    assert.ok(codeHits.every((x) => !/分享者/.test(x.meta)), '普通用户的结果里不带别人的用户名')
    ok('分享者能搜到自己分享的码（按码和备注），摘要里带码')

    const note = await alice.search('周末有效', 'mine')
    assert.equal(note.data.results.filter((x) => x.kind === 'code').length, 2)
    ok('「我的」只搜自己的记录，备注也能搜')

    const b = await bob.search('SEARCHME')
    assert.equal(b.data.results.filter((x) => x.kind === 'code').length, 0, '别人分享的码搜不到')
    const bc = b.data.results.filter((x) => x.kind === 'claim')
    assert.equal(bc.length, 1)
    assert.ok(bc[0].mine)
    ok('领取人能搜到自己的领取记录，搜不到别人池子里的码')

    assert.equal((await bob.search('SEARCHME', 'payout')).status, 200)
    assert.equal((await bob.search('SEARCHME', 'user')).status, 200)
    ok('登录用户可以按种类筛选自己的记录')
  }

  console.log('用户')
  {
    const hidden = await guest.search('se_alice')
    assert.ok(!keys(hidden).some((k) => k.startsWith('user:')), '没上排行榜的人搜不到')
    assert.equal((await alice.json('/api/my/prefs', 'POST', { show_on_leaderboard: true })).status, 200)
    // 没登录的结果缓存 60 秒，换个关键词避开上面那次的缓存
    const shown = await new Client().search('se_alic')
    const u = shown.data.results.find((x) => x.kind === 'user')
    assert.ok(u, JSON.stringify(shown.data))
    assert.equal(u.snippet, null, '别人看不到昵称和 LinuxDO 编号')
    assert.equal(u.meta, '排行榜用户')
    ok('上了排行榜的用户能按用户名搜到，只显示用户名')

    const me = await alice.search('se_alice', 'user')
    assert.ok(me.data.results.some((x) => x.kind === 'user' && x.mine))
    ok('自己能搜到自己')
  }

  console.log('管理员')
  {
    const a = await boss.search('SEARCHME')
    const kinds = new Set(a.data.results.map((x) => x.kind))
    assert.ok(kinds.has('code') && kinds.has('claim'), JSON.stringify(a.data))
    assert.ok(a.data.results.some((x) => /分享者 se_alice/.test(x.meta)))
    ok('管理员能搜到所有人的码和领取记录，带分享者、领取人')

    const u = await boss.search('se_bob', 'user')
    assert.equal(u.data.results.length, 1)
    assert.match(u.data.results[0].meta, /LinuxDO #/)
    ok('管理员能搜到没上排行榜的用户，带 LinuxDO 编号')

    const codeId = a.data.results.find((x) => x.kind === 'code').ref
    const det = await boss.json(`/api/admin/search/code/${encodeURIComponent(codeId)}`)
    assert.equal(det.status, 200, JSON.stringify(det.data))
    assert.ok(det.data.fields.some((f) => f.label === '分享者' && f.value === 'se_alice'))
    assert.equal((await alice.json(`/api/admin/search/code/${encodeURIComponent(codeId)}`)).status, 403)
    assert.equal((await boss.json('/api/admin/search/code/nope')).status, 404)
    ok('管理员能点开一条结果看全部字段，普通用户不能')
  }

  console.log('下架和改名')
  {
    const p = await boss.json(`/api/admin/products/${encodeURIComponent('sehidden gadget')}`, 'PATCH', { active: false })
    assert.equal(p.status, 200, JSON.stringify(p.data))
    const g = await new Client().search('SeHidden')
    assert.ok(!keys(g).includes('product:sehidden gadget'), '下架的产品不再公开')
    const adm = await boss.search('SeHidden')
    const hit = adm.data.results.find((x) => x.ref === 'sehidden gadget')
    assert.ok(hit)
    assert.match(hit.meta, /已下架/)
    ok('下架的产品只有管理员搜得到')

    const ren = await boss.json(`/api/admin/products/${encodeURIComponent(pk)}`, 'PATCH', { name: '搜索测试专用产品', description: '月亮与六便士' })
    assert.equal(ren.status, 200, JSON.stringify(ren.data))
    assert.ok(keys(await alice.search('月亮与六便士')).includes(`product:${pk}`))
    assert.ok(!keys(await alice.search('星辰大海')).includes(`product:${pk}`))
    ok('改了产品说明，索引自动跟着改')
  }

  console.log('未登录不可查看的产品')
  {
    // 这个开关由另一个改动（迁移 0017、products.login_required）加；还没合进来时 PATCH 会忽略这个字段，这里就跳过
    const mk = await boss.json('/api/admin/products', 'POST', { name: '锁住的搜索产品', mode: 'single', description: '登录才给看的说明', login_required: true })
    assert.equal(mk.status, 200, JSON.stringify(mk.data))
    const lk = '锁住的搜索产品'
    assert.equal((await alice.json('/api/codes', 'POST', { product_key: lk, codes: 'LOCKED-SEARCH-1' })).status, 200)
    const listed = (await boss.json('/api/admin/products')).data.products?.find((p) => p.key === lk)
    if (listed && listed.login_required === 1) {
      const g = await new Client().search('锁住的搜索')
      const hit = g.data.results.find((x) => x.ref === lk)
      assert.ok(hit, '没登录也能搜到名字（和广场一样）')
      assert.equal(hit.meta, '登录后查看库存')
      const a = await alice.search('锁住的搜索')
      assert.match(a.data.results.find((x) => x.ref === lk).meta, /池子里 1 个码/)
      ok('没登录能搜到这类产品的名字，但不给库存；登录后照常')
    } else {
      console.log('  - 跳过：还没有「未登录不可查看」开关（迁移 0017）')
    }
  }

  console.log('分页和限流')
  {
    const r = await boss.search('SEARCHME', 'all', 99)
    assert.equal(r.status, 200)
    assert.equal(r.data.page, 10, '最多翻到第 10 页')
    assert.equal(r.data.page_size, 20)
    ok('每页 20 条，最多 10 页')

    const flood = new Client('10.200.1.1')
    let limited = 0
    for (let i = 0; i < 45; i++) {
      const res = await flood.raw(`/api/search?q=${encodeURIComponent('限流测试' + i)}`)
      if (res.status === 429) limited++
      await res.arrayBuffer()
    }
    assert.ok(limited > 0, '同一个 IP 一分钟内搜太多次会被限流')
    // 登录用户按账号单独计数（wrangler 本地测试里所有请求的 IP 都一样，所以这里用登录用户验证「不影响别人」）
    const other = await bob.search('专用产品')
    assert.equal(other.status, 200)
    ok('没登录时同一个 IP 一分钟最多搜 40 次，登录用户按账号单独计数，不受影响')
  }

  console.log(`\n全部通过：${passed} 项`)
} catch (e) {
  console.error(e)
  process.exitCode = 1
}
