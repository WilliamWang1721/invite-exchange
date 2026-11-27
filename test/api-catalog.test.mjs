// 接口目录（worker/api-catalog.ts）要和代码里实际的路由一一对上，OpenAPI 文档才不会漏或多。
//   node --experimental-strip-types --disable-warning=ExperimentalWarning test/api-catalog.test.mjs
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { API_OPS } from '../worker/api-catalog.ts'
import { isCookieOnly, needsMoneyConfirm } from '../worker/api-catalog.ts'

const MOUNT = { app: '', admin: '/admin', trustApp: '/trust', trustAdmin: '/admin/trust', trustDev: '/dev/trust' }
const routes = new Set()
for (const f of readdirSync(new URL('../worker/', import.meta.url))) {
  if (!f.endsWith('.ts')) continue
  const src = readFileSync(new URL(`../worker/${f}`, import.meta.url), 'utf8')
  for (const m of src.matchAll(/\b(app|admin|trustApp|trustAdmin|trustDev)\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
    routes.add(`${m[2]} ${MOUNT[m[1]]}${m[3].replace(/:([A-Za-z_]+)/g, '{$1}')}`)
  }
  // app.on(['GET', 'POST'], '/path', …) 一次注册多个方法
  for (const m of src.matchAll(/\b(app|admin|trustApp|trustAdmin|trustDev)\.on\(\s*\[([^\]]+)\]\s*,\s*'([^']+)'/g)) {
    for (const verb of m[2].matchAll(/'([A-Za-z]+)'/g)) {
      routes.add(`${verb[1].toLowerCase()} ${MOUNT[m[1]]}${m[3].replace(/:([A-Za-z_]+)/g, '{$1}')}`)
    }
  }
}
// /api/v1 的文档地址本身不进目录
for (const r of [...routes]) if (r.split(' ')[1].startsWith('/v1')) routes.delete(r)
const catalog = new Set(API_OPS.map((o) => `${o.method} ${o.path}`))
assert.equal(catalog.size, API_OPS.length, '目录里有重复的接口')
assert.deepEqual([...routes].filter((r) => !catalog.has(r)), [], '代码里有、目录里没写的接口')
assert.deepEqual([...catalog].filter((r) => !routes.has(r)), [], '目录里有、代码里已经没有的接口')
console.log(`✓ 目录和代码里的 ${routes.size} 条接口一一对上`)

for (const o of API_OPS) {
  for (const p of o.path.matchAll(/\{([^}]+)\}/g)) {
    assert.ok(o.params?.some((x) => x.in === 'path' && x.name === p[1]), `${o.method} ${o.path} 缺路径参数 ${p[1]} 的说明`)
  }
  assert.ok(o.summary && o.returns, `${o.method} ${o.path} 缺说明`)
}
console.log('✓ 每条接口都有说明和路径参数')

assert.ok(isCookieOnly('GET', '/auth/login'))
assert.ok(isCookieOnly('POST', '/my/api-tokens'))
assert.ok(isCookieOnly('DELETE', '/my/api-tokens/3'))
assert.ok(isCookieOnly('GET', '/my/passkeys'))
assert.ok(isCookieOnly('PUT', '/admin/credentials/LDC_CLIENT_SECRET'))
assert.ok(isCookieOnly('GET', '/ldc/notify'))
assert.ok(isCookieOnly('POST', '/mapp/notify'))
assert.ok(!isCookieOnly('GET', '/my/shared'))
assert.ok(!isCookieOnly('GET', '/my/api-tokensx'))
assert.ok(needsMoneyConfirm('POST', '/deposits/dep-1/refund'))
assert.ok(needsMoneyConfirm('POST', '/admin/payouts/12/send-now'))
assert.ok(!needsMoneyConfirm('POST', '/products/abc/deposit'))
assert.ok(!needsMoneyConfirm('GET', '/admin/payouts'))
console.log('✓ 令牌不能用的接口、发钱要确认的接口认得对')
