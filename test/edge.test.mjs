// Workers 前门（edge/index.ts）的测试：用一个假的源站和一个模拟 Cloudflare Cache API 的内存缓存，
// 不需要 wrangler，也不需要装依赖。
//   node --experimental-strip-types --disable-warning=ExperimentalWarning test/edge.test.mjs
import http from 'node:http'
import assert from 'node:assert/strict'
import { handleApi, default as edge } from '../edge/index.ts'
import { clientIp } from '../worker/client-ip.ts'

// ---------- 模拟 caches.default ----------
class MemCache {
  store = new Map()
  async match(req) {
    const e = this.store.get(typeof req === 'string' ? req : req.url)
    if (!e || e.expires < Date.now()) return undefined
    return new Response(e.body, { status: e.status, headers: e.headers })
  }
  async put(req, res) {
    const cc = res.headers.get('cache-control') ?? ''
    const age = Number(/max-age=(\d+)/.exec(cc)?.[1] ?? 0)
    if (res.headers.has('set-cookie')) throw new Error('不能缓存带 Set-Cookie 的响应')
    this.store.set(req.url, { body: await res.text(), status: res.status, headers: [...res.headers], expires: Date.now() + age * 1000 })
  }
  async delete(req) {
    return this.store.delete(req.url)
  }
  expire(path) {
    for (const [k, v] of this.store) if (new URL(k).pathname === path) v.expires = 0
  }
}

// ---------- 假的 oracle 源站 ----------
let mode = 'up' // up | html530 | json503
let hits = {}
const origin = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname
  hits[path] = (hits[path] ?? 0) + 1
  if (mode === 'html530') {
    res.writeHead(530, { 'content-type': 'text/html' })
    return res.end('<h1>Error 1033</h1>')
  }
  if (mode === 'json503') {
    res.writeHead(503, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ error: 'busy', message: '源站自己说忙' }))
  }
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  }
  const loggedIn = /(?:^|;\s*)sid=/.test(req.headers.cookie ?? '') || Boolean(req.headers.authorization)
  if (path === '/api/products') return json(200, { who: loggedIn ? 'me' : 'public', n: hits[path] })
  if (path === '/api/products/muse/chains') return json(200, { chains: [], who: loggedIn ? 'me' : 'public' })
  // 「未登录不可查看」的产品：没登录回 401 + x-login-required；某个 401 不带这个标记（比如别的登录检查）
  if (path === '/api/products/locked/chains') {
    if (loggedIn) return json(200, { chains: [], who: 'me' })
    return json(401, { error: 'login_required', message: '登录后才能查看这个产品' }, { 'x-login-required': '1' })
  }
  if (path === '/api/products/other401/chains') return json(401, { error: 'login_required' })
  if (path === '/api/avatars/abc') {
    res.writeHead(200, { 'content-type': 'image/png' })
    return res.end('PNG')
  }
  if (path === '/api/me') return json(200, { user: loggedIn ? { id: 1 } : null })
  if (path === '/api/echo-ip') return json(200, { ip: req.headers['x-edge-client-ip'] ?? null })
  if (path === '/api/search') {
    const q = new URL(req.url, 'http://x').searchParams.get('q')
    if (q === 'flood') return json(429, { error: 'too_many_searches' })
    return json(200, { q, who: loggedIn ? 'me' : 'public' })
  }
  if (path === '/api/auth/logout') return json(200, { ok: true }, { 'set-cookie': 'sid=; Max-Age=0' })
  if (path === '/api/auth/callback') {
    res.writeHead(302, { location: '/#square', 'set-cookie': 'sid=new; HttpOnly' })
    return res.end()
  }
  if (path === '/api/claim' && req.method === 'POST') {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => json(200, { got: JSON.parse(body), origin: req.headers.origin }))
    return
  }
  json(404, { error: 'not_found' })
})
await new Promise((r) => origin.listen(0, '127.0.0.1', r))
const ORIGIN_URL = `http://127.0.0.1:${origin.address().port}`
const env = { ORIGIN_URL }

const SITE = 'https://exchange.fshark.cloud'
const cache = new MemCache()
let jobs = []
const ctx = { waitUntil: (p) => jobs.push(p) }
async function call(path, init = {}) {
  const res = await handleApi(new Request(SITE + path, init), env, ctx, cache)
  await Promise.all(jobs)
  jobs = []
  return res
}
const login = { headers: { cookie: 'theme=dark; sid=abc' } }

let n = 0
async function t(name, fn) {
  hits = {}
  mode = 'up'
  await fn()
  n++
  console.log(`✓ ${name}`)
}

await t('oracle 认访客 IP：只有 Worker 转来的请求才认 x-edge-client-ip', async () => {
  const h = (o) => (n) => o[n]
  assert.equal(clientIp(h({ 'cf-worker': 'fshark.cloud', 'x-edge-client-ip': '203.0.113.7', 'cf-connecting-ip': '2a06:98c0::1' })), '203.0.113.7')
  assert.equal(clientIp(h({ 'x-edge-client-ip': '6.6.6.6', 'cf-connecting-ip': '203.0.113.9' })), '203.0.113.9')
  assert.equal(clientIp(h({})), null)
})

await t('转给源站时带上访客真实 IP，访客自己伪造的 x-edge-client-ip 被换掉', async () => {
  const a = await call('/api/echo-ip', { headers: { 'cf-connecting-ip': '203.0.113.7', 'x-edge-client-ip': '1.1.1.1' } })
  assert.equal((await a.json()).ip, '203.0.113.7')
  const b = await call('/api/echo-ip', { headers: { 'x-edge-client-ip': '1.1.1.1' } })
  assert.equal((await b.json()).ip, null)
  const c = await call('/api/claim', { method: 'POST', body: JSON.stringify({ x: 1 }), headers: { 'cf-connecting-ip': '203.0.113.8', 'content-type': 'application/json' } })
  assert.deepEqual((await c.json()).got, { x: 1 })
})

await t('没登录看广场：第一次问源站，30 秒内再看走缓存', async () => {
  const a = await call('/api/products')
  assert.equal(a.headers.get('x-edge-cache'), 'MISS')
  assert.equal((await a.json()).who, 'public')
  const b = await call('/api/products')
  assert.equal(b.headers.get('x-edge-cache'), 'HIT')
  assert.equal(hits['/api/products'], 1)
})

await t('登录用户看广场：每次都问源站，拿到自己的数据，不进共享缓存', async () => {
  const a = await call('/api/products', login)
  assert.equal((await a.json()).who, 'me')
  assert.equal(a.headers.get('x-edge-cache'), null)
  const b = await call('/api/products', login)
  assert.equal((await b.json()).who, 'me')
  assert.equal(hits['/api/products'], 2)
  // 共享缓存里还是没登录的版本
  assert.equal((await (await call('/api/products')).json()).who, 'public')
})

await t('登录用户看广场时，公共副本过期了会在后台补一份（给兜底用）', async () => {
  cache.store.clear()
  await call('/api/products', login)
  assert.equal(hits['/api/products'], 2) // 1 次自己的 + 1 次后台公共
  const pub = await call('/api/products')
  assert.equal(pub.headers.get('x-edge-cache'), 'HIT')
  assert.equal((await pub.json()).who, 'public')
})

await t('接力链图：没登录走缓存，登录不走', async () => {
  await call('/api/products/muse/chains')
  await call('/api/products/muse/chains')
  assert.equal(hits['/api/products/muse/chains'], 1)
  await call('/api/products/muse/chains', login)
  assert.equal(hits['/api/products/muse/chains'], 2)
})

await t('未登录不可查看的产品：没登录回的 401 也缓存，重复请求不回源；登录照常问源站', async () => {
  const a = await call('/api/products/locked/chains')
  assert.equal(a.status, 401)
  const b = await call('/api/products/locked/chains')
  assert.equal(b.status, 401)
  assert.equal(b.headers.get('x-edge-cache'), 'HIT')
  assert.equal((await b.json()).error, 'login_required')
  assert.equal(hits['/api/products/locked/chains'], 1)
  const c = await call('/api/products/locked/chains', login)
  assert.equal(c.status, 200)
  assert.equal(hits['/api/products/locked/chains'], 2)
  // 不带标记的 401 不缓存
  await call('/api/products/other401/chains')
  await call('/api/products/other401/chains')
  assert.equal(hits['/api/products/other401/chains'], 2)
})

await t('头像：不管登没登录都缓存', async () => {
  await call('/api/avatars/abc', login)
  const b = await call('/api/avatars/abc')
  assert.equal(b.headers.get('x-edge-cache'), 'HIT')
  assert.equal(await b.text(), 'PNG')
  assert.equal(hits['/api/avatars/abc'], 1)
})

await t('写操作原样转给源站（请求体、Origin 头），成功后清掉公共广场缓存', async () => {
  await call('/api/products')
  const r = await call('/api/claim', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: SITE, cookie: 'sid=abc' },
    body: JSON.stringify({ product_key: 'muse' }),
  })
  const j = await r.json()
  assert.deepEqual(j.got, { product_key: 'muse' })
  assert.equal(j.origin, SITE)
  assert.equal(await cache.match(new Request(SITE + '/api/products')), undefined)
})

await t('登录回调：302 和 Set-Cookie 原样返回，不跟随跳转', async () => {
  const r = await call('/api/auth/callback?code=x&state=y')
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/#square')
  assert.match(r.headers.get('set-cookie') ?? '', /sid=new/)
})

await t('/api/me 永远不缓存', async () => {
  await call('/api/me')
  await call('/api/me')
  assert.equal(hits['/api/me'], 2)
})

await t('站内搜索：没登录按完整网址缓存，登录不走缓存，限流的回应不缓存', async () => {
  const a = await call('/api/search?q=' + encodeURIComponent('专用') + '&kind=all&page=1')
  assert.equal(a.headers.get('x-edge-cache'), 'MISS')
  const b = await call('/api/search?q=' + encodeURIComponent('专用') + '&kind=all&page=1')
  assert.equal(b.headers.get('x-edge-cache'), 'HIT')
  assert.equal(hits['/api/search'], 1)
  // 换关键词或页码是另一份缓存
  const c = await call('/api/search?q=' + encodeURIComponent('专用') + '&kind=all&page=2')
  assert.equal(c.headers.get('x-edge-cache'), 'MISS')
  assert.equal(hits['/api/search'], 2)
  const me = await call('/api/search?q=' + encodeURIComponent('专用') + '&kind=all&page=1', login)
  assert.equal((await me.json()).who, 'me')
  assert.equal(hits['/api/search'], 3)
  await call('/api/search?q=flood')
  const again = await call('/api/search?q=flood')
  assert.equal(again.status, 429)
  assert.equal(hits['/api/search'], 5)
})

await t('oracle 挂了（Tunnel 530）：广场回最近一次的列表，其他接口回 503 中文提示', async () => {
  cache.store.clear()
  await call('/api/products') // 先有一份
  cache.expire('/api/products') // 30 秒缓存过期
  mode = 'html530'
  const p = await call('/api/products', login)
  assert.equal(p.status, 200)
  assert.equal(p.headers.get('x-edge-cache'), 'STALE')
  assert.equal((await p.json()).who, 'public')
  const me = await call('/api/me', login)
  assert.equal(me.status, 503)
  assert.equal((await me.json()).message, '服务器暂时连不上，稍后再试')
  const post = await call('/api/claim', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
  assert.equal(post.status, 503)
  assert.match((await post.json()).message, /可能没完成/)
})

await t('oracle 完全连不上（网络错误）：同样兜底', async () => {
  const dead = { ORIGIN_URL: 'http://127.0.0.1:1' }
  const r = await handleApi(new Request(SITE + '/api/me'), dead, ctx, cache)
  assert.equal(r.status, 503)
  const p = await handleApi(new Request(SITE + '/api/products'), dead, ctx, cache)
  assert.equal(p.headers.get('x-edge-cache'), 'STALE')
})

await t('源站自己回的 JSON 错误原样透传，不当成挂了', async () => {
  mode = 'json503'
  const r = await call('/api/me')
  assert.equal(r.status, 503)
  assert.equal((await r.json()).message, '源站自己说忙')
})

await t('一次都没拿到过列表时 oracle 挂了：广场也回 503', async () => {
  cache.store.clear()
  mode = 'html530'
  const r = await call('/api/products')
  assert.equal(r.status, 503)
})

await t('带 API 令牌（Authorization）的请求：不读也不写共享缓存，/api/v1 原样转给源站', async () => {
  cache.store.clear()
  const tok = { headers: { authorization: 'Bearer iex_test' } }
  await call('/api/products') // 先放一份没登录的公共副本
  const a = await call('/api/products', tok)
  assert.equal((await a.json()).who, 'me')
  assert.equal(a.headers.get('x-edge-cache'), null)
  const b = await call('/api/v1/products', tok)
  assert.equal(b.headers.get('x-edge-cache'), null)
  assert.equal(hits['/api/v1/products'], 1)
  assert.equal((await (await call('/api/products')).json()).who, 'public')
})

await t('没登录走 /api/v1：和 /api 共用同一份缓存，oracle 挂了也有兜底', async () => {
  cache.store.clear()
  const a = await call('/api/products')
  assert.equal(a.headers.get('x-edge-cache'), 'MISS')
  const b = await call('/api/v1/products')
  assert.equal(b.headers.get('x-edge-cache'), 'HIT')
  assert.equal(hits['/api/v1/products'], undefined)
  cache.expire('/api/products')
  mode = 'html530'
  const c = await call('/api/v1/products')
  assert.equal(c.headers.get('x-edge-cache'), 'STALE')
})

await t('非 /api 请求交给静态资源', async () => {
  let seen = ''
  const res = await edge.fetch(new Request(SITE + '/mine'), { ASSETS: { fetch: async (r) => ((seen = r.url), new Response('html')) } }, ctx)
  assert.equal(await res.text(), 'html')
  assert.equal(seen, SITE + '/mine')
})

origin.close()
console.log(`\n${n} 项全部通过`)
