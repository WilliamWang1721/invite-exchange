import assert from 'node:assert/strict'
import {
  BAD_ORIGIN_TTL_MS,
  clearOriginFailed,
  markOriginFailed,
  pickWeightedOrder,
  rankTargetsWithCircuitBreaker,
} from '../edge/index.ts'
import { computeRetryDelayMs } from '../worker/defer-queue.ts'

let passed = 0
function test(name, fn) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

console.log('算法 1：边缘对数空间加权分流 + 读写分离 + 熔断冷却')

test('写请求严格主节点优先，主节点后按权重降序', () => {
  const nodes = [
    { endpoint_url: 'https://standby-a.example.com/', role: 'standby', weight: 90 },
    { endpoint_url: 'https://primary.example.com', role: 'primary', weight: 40 },
    { endpoint_url: 'https://standby-b.example.com', role: 'standby', weight: 60 },
  ]
  const order = pickWeightedOrder(nodes, false)
  assert.deepEqual(order, [
    'https://primary.example.com',
    'https://standby-a.example.com',
    'https://standby-b.example.com',
  ])
})

test('读请求对数空间 Efraimidis-Spirakis 10000 次蒙特卡洛分布误差 < 2% 且无重复节点', () => {
  const nodes = [
    { endpoint_url: 'https://a.example.com', role: 'primary', weight: 700 },
    { endpoint_url: 'https://b.example.com', role: 'standby', weight: 200 },
    { endpoint_url: 'https://c.example.com', role: 'standby', weight: 100 },
  ]
  // 确定性 LCG 伪随机数，避免测试抖动
  let seed = 42
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return (seed + 0.5) / 4294967296
  }
  const counts = { 'https://a.example.com': 0, 'https://b.example.com': 0, 'https://c.example.com': 0 }
  const N = 10000
  for (let i = 0; i < N; i++) {
    const seq = pickWeightedOrder(nodes, true, rand)
    assert.equal(seq.length, 3)
    assert.equal(new Set(seq).size, 3)
    counts[seq[0]]++
  }
  assert.ok(Math.abs(counts['https://a.example.com'] / N - 0.7) < 0.02, `A share=${counts['https://a.example.com'] / N}`)
  assert.ok(Math.abs(counts['https://b.example.com'] / N - 0.2) < 0.02, `B share=${counts['https://b.example.com'] / N}`)
  assert.ok(Math.abs(counts['https://c.example.com'] / N - 0.1) < 0.02, `C share=${counts['https://c.example.com'] / N}`)
})

test('权重 <= 0 或重复 URL 自动剔除', () => {
  const nodes = [
    { endpoint_url: 'https://a.example.com/', role: 'primary', weight: 50 },
    { endpoint_url: 'https://a.example.com', role: 'primary', weight: 80 },
    { endpoint_url: 'https://dead.example.com', role: 'standby', weight: 0 },
  ]
  assert.deepEqual(pickWeightedOrder(nodes, true), ['https://a.example.com'])
})

test('熔断器将故障源站降级到末尾并在冷却过期或恢复后复位', () => {
  const t0 = 1_700_000_000_000
  const list = ['https://a.example.com', 'https://b.example.com', 'https://c.example.com']
  markOriginFailed('https://a.example.com/', t0)
  assert.deepEqual(rankTargetsWithCircuitBreaker(list, t0 + 1000), [
    'https://b.example.com',
    'https://c.example.com',
    'https://a.example.com',
  ])
  // 冷却过期后自动恢复
  assert.deepEqual(rankTargetsWithCircuitBreaker(list, t0 + BAD_ORIGIN_TTL_MS + 1), list)
  // 显式 clearOriginFailed 立即恢复
  markOriginFailed('https://b.example.com', t0)
  clearOriginFailed('https://b.example.com')
  assert.deepEqual(rankTargetsWithCircuitBreaker(list, t0 + 1000), list)
})

console.log('算法 2：EDF 临期优先 + 1 小时桶内分享者公平轮转（SQL 排序等价仿真）')

function rankCodesSqlModel(codes, nowMs) {
  const DAY = 86_400_000
  return [...codes]
    .filter((c) => c.expiresAt === null || c.expiresAt > nowMs)
    .sort((a, b) => {
      const aUrgent = a.expiresAt !== null && a.expiresAt <= nowMs + DAY ? 0 : 1
      const bUrgent = b.expiresAt !== null && b.expiresAt <= nowMs + DAY ? 0 : 1
      if (aUrgent !== bUrgent) return aUrgent - bUrgent
      const aBucket = aUrgent === 0 ? Math.floor((a.expiresAt - nowMs) / 3_600_000) : 999999
      const bBucket = bUrgent === 0 ? Math.floor((b.expiresAt - nowMs) / 3_600_000) : 999999
      if (aBucket !== bBucket) return aBucket - bBucket
      if (a.sharerValidClaims !== b.sharerValidClaims) return a.sharerValidClaims - b.sharerValidClaims
      const aExp = a.expiresAt ?? Number.MAX_SAFE_INTEGER
      const bExp = b.expiresAt ?? Number.MAX_SAFE_INTEGER
      return aExp - bExp
    })
}

test('24 小时内临期码优先于非临期码，已过期码被过滤', () => {
  const now = 1_700_000_000_000
  const ranked = rankCodesSqlModel(
    [
      { id: 'expired', expiresAt: now - 1000, sharerValidClaims: 0 },
      { id: 'permanent', expiresAt: null, sharerValidClaims: 0 },
      { id: 'soon-2h', expiresAt: now + 2 * 3_600_000, sharerValidClaims: 10 },
      { id: 'soon-5h', expiresAt: now + 5 * 3_600_000, sharerValidClaims: 0 },
    ],
    now,
  )
  assert.deepEqual(
    ranked.map((c) => c.id),
    ['soon-2h', 'soon-5h', 'permanent'],
  )
})

test('同一小时临期桶内按分享者有效被领次数轮转，防止单人批量临期码造成饥饿', () => {
  const now = 1_700_000_000_000
  const ranked = rankCodesSqlModel(
    [
      { id: 'heavy-sharer-1', expiresAt: now + 3 * 3_600_000 + 10_000, sharerValidClaims: 20 },
      { id: 'light-sharer-1', expiresAt: now + 3 * 3_600_000 + 50_000, sharerValidClaims: 1 },
      { id: 'heavy-sharer-2', expiresAt: now + 3 * 3_600_000 + 20_000, sharerValidClaims: 20 },
    ],
    now,
  )
  assert.equal(ranked[0].id, 'light-sharer-1')
})

console.log('算法 3：后时分载指数退避与有界抖动')

test('退避随重试次数指数增长且严格不超过 30 分钟上限', () => {
  const d1Min = computeRetryDelayMs(1, 0)
  const d1Max = computeRetryDelayMs(1, 1)
  assert.equal(d1Min, 24_000) // 30s * 0.8
  assert.equal(d1Max, 36_000) // 30s * 1.2

  const d2Mid = computeRetryDelayMs(2, 0.5)
  assert.equal(d2Mid, 60_000) // 60s * 1.0

  const dCap = computeRetryDelayMs(20, 1)
  assert.equal(dCap, 30 * 60 * 1000) // 严格封顶 30 分钟，不溢出
})

console.log(`\n全部 ${passed} 项核心算法验证通过！`)
