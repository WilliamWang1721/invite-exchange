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

console.log('算法 2：有效期优先 + 同有效期最低次数 + MUSE 全员轮询防重复随机（SQL 排序等价仿真）')

function rankCodesSqlModel(codes, nowMs) {
  return [...codes]
    .filter((c) => c.expiresAt === null || c.expiresAt > nowMs)
    .sort((a, b) => {
      const aHasExp = a.expiresAt !== null ? 0 : 1
      const bHasExp = b.expiresAt !== null ? 0 : 1
      if (aHasExp !== bHasExp) return aHasExp - bHasExp
      const aBucket = a.expiresAt !== null ? Math.floor(a.expiresAt / 3_600_000) : Number.MAX_SAFE_INTEGER
      const bBucket = b.expiresAt !== null ? Math.floor(b.expiresAt / 3_600_000) : Number.MAX_SAFE_INTEGER
      if (aBucket !== bBucket) return aBucket - bBucket
      if (a.sharerValidClaims !== b.sharerValidClaims) return a.sharerValidClaims - b.sharerValidClaims
      const aRecent = (a.lastClaimedAt ?? 0) >= nowMs - 600_000 ? 1 : 0
      const bRecent = (b.lastClaimedAt ?? 0) >= nowMs - 600_000 ? 1 : 0
      return aRecent - bRecent
    })
}

test('全周期按有效期优先派发（2小时 < 2天 < 30天 < 无有效期），已过期码被过滤', () => {
  const now = 1_700_000_000_000
  const DAY = 86_400_000
  const ranked = rankCodesSqlModel(
    [
      { id: 'expired', expiresAt: now - 1000, sharerValidClaims: 0 },
      { id: 'permanent', expiresAt: null, sharerValidClaims: 0 },
      { id: 'exp-30d', expiresAt: now + 30 * DAY, sharerValidClaims: 0 },
      { id: 'exp-2d', expiresAt: now + 2 * DAY, sharerValidClaims: 5 },
      { id: 'soon-2h', expiresAt: now + 2 * 3_600_000, sharerValidClaims: 10 },
    ],
    now,
  )
  assert.deepEqual(
    ranked.map((c) => c.id),
    ['soon-2h', 'exp-2d', 'exp-30d', 'permanent'],
  )
})

test('同一有效期桶内保持被领次数最低，MUSE 等池子全员轮过一遍前不二次随机', () => {
  const now = 1_700_000_000_000
  const sharers = ['alice', 'bob', 'carol', 'dave']
  const state = sharers.map((s) => ({ sharer: s, claims: 0, lastClaimedAt: 0 }))
  const round1 = []
  for (let step = 0; step < 4; step++) {
    const t = now + step * 10_000
    const pool = state.map((s) => ({
      id: s.sharer,
      expiresAt: null,
      sharerValidClaims: s.claims,
      lastClaimedAt: s.lastClaimedAt,
    }))
    const picked = rankCodesSqlModel(pool, t)[0]
    round1.push(picked.id)
    const entry = state.find((s) => s.sharer === picked.id)
    entry.claims++
    entry.lastClaimedAt = t
  }
  // 第一轮 4 次派发必须覆盖全部 4 个分享者，绝不提前二次随机同一人
  assert.equal(new Set(round1).size, 4)

  // 第二轮开始时（距离前一位 15 分钟、距离最后一位 1 分钟），刚被领过的最后一位会被降权
  const tNext = now + 15 * 60_000
  state[0].lastClaimedAt = tNext - 20 * 60_000
  state[1].lastClaimedAt = tNext - 20 * 60_000
  state[2].lastClaimedAt = tNext - 20 * 60_000
  state[3].lastClaimedAt = tNext - 60_000 // 刚在 1 分钟前被随机过
  const nextRanked = rankCodesSqlModel(
    state.map((s) => ({
      id: s.sharer,
      expiresAt: null,
      sharerValidClaims: s.claims,
      lastClaimedAt: s.lastClaimedAt,
    })),
    tNext,
  )
  assert.equal(nextRanked[nextRanked.length - 1].id, state[3].sharer)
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
