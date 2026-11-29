// 分布式节点自动权重与故障切换算法单元测试
import assert from 'node:assert/strict'
import { buildFailoverOrder, computeNodeWeight, computePressureLevel } from '../worker/cluster.ts'

const DAY = 24 * 60 * 60 * 1000
const T = Date.parse('2026-11-28T00:00:00Z')

// 1. 高性能长期服务器权重高于低配/临期服务器
const oracleStrong = computeNodeWeight(
  { enabled: 1, status: 'online', cpu_cores: 4, memory_mb: 24576, cpu_load: 15, mem_used_pct: 25, latency_ms: 30, expires_at: null },
  T,
)
const vpsWeak = computeNodeWeight(
  { enabled: 1, status: 'online', cpu_cores: 1, memory_mb: 1024, cpu_load: 20, mem_used_pct: 30, latency_ms: 80, expires_at: T + 10 * DAY },
  T,
)
assert.ok(oracleStrong.weight > vpsWeak.weight, `${oracleStrong.weight} should be > ${vpsWeak.weight}`)

// 2. 临近过期（<1 天）自动平滑降权，已过期权重归 0 并标为 expired
const expiringSoon = computeNodeWeight(
  { enabled: 1, status: 'online', cpu_cores: 4, memory_mb: 16384, cpu_load: 10, mem_used_pct: 20, latency_ms: 20, expires_at: T + 12 * 60 * 60 * 1000 },
  T,
)
assert.ok(expiringSoon.weight < oracleStrong.weight * 0.25)
const expired = computeNodeWeight(
  { enabled: 1, status: 'online', cpu_cores: 4, memory_mb: 16384, cpu_load: 10, mem_used_pct: 20, latency_ms: 20, expires_at: T - 1000 },
  T,
)
assert.equal(expired.weight, 0)
assert.equal(expired.effectiveStatus, 'expired')

// 3. 高负载节点自动降权
const busy = computeNodeWeight(
  { enabled: 1, status: 'online', cpu_cores: 4, memory_mb: 24576, cpu_load: 92, mem_used_pct: 88, latency_ms: 30, expires_at: null },
  T,
)
assert.ok(busy.weight < oracleStrong.weight * 0.6)

// 4. 故障切换顺序自动剔除离线和过期节点，按权重降序排列
const ordered = buildFailoverOrder(
  [
    {
      id: 'n1', name: 'Oracle-Offline', node_type: 'oracle_linux', role: 'primary', endpoint_url: 'https://n1.example.com',
      region: 'Tokyo', cpu_cores: 4, memory_mb: 24576, cpu_load: 10, mem_used_pct: 20, latency_ms: 20, expires_at: null,
      weight: 500, auto_weight: 1, status: 'offline', consecutive_failures: 3, last_heartbeat_at: T, last_error: 'timeout',
      node_token_hash: null, enabled: 1, created_at: T, updated_at: T,
    },
    {
      id: 'n2', name: 'Linux-Standby', node_type: 'linux_host', role: 'standby', endpoint_url: 'https://n2.example.com',
      region: 'SG', cpu_cores: 2, memory_mb: 4096, cpu_load: 20, mem_used_pct: 30, latency_ms: 40, expires_at: T + 60 * DAY,
      weight: 200, auto_weight: 1, status: 'online', consecutive_failures: 0, last_heartbeat_at: T, last_error: null,
      node_token_hash: null, enabled: 1, created_at: T, updated_at: T,
    },
    {
      id: 'n3', name: 'Oracle-Primary', node_type: 'oracle_linux', role: 'primary', endpoint_url: 'https://n3.example.com',
      region: 'Tokyo', cpu_cores: 4, memory_mb: 24576, cpu_load: 15, mem_used_pct: 25, latency_ms: 25, expires_at: null,
      weight: 800, auto_weight: 1, status: 'online', consecutive_failures: 0, last_heartbeat_at: T, last_error: null,
      node_token_hash: null, enabled: 1, created_at: T, updated_at: T,
    },
  ],
  T,
)
assert.deepEqual(ordered.map((x) => x.id), ['n3', 'n2'])
// 5. 实体机软件压力评估与后时分载触发
assert.equal(
  computePressureLevel({ proc_cpu_pct: 20, cpu_load: 25, proc_mem_mb: 180, req_per_min: 100, max_cpu_pct: 80, max_mem_mb: 512, max_pressure_rpm: 600, defer_mode: 'auto' }).level,
  'normal',
)
const shedding = computePressureLevel({ proc_cpu_pct: 85, cpu_load: 70, proc_mem_mb: 400, req_per_min: 500, max_cpu_pct: 80, max_mem_mb: 512, max_pressure_rpm: 600, defer_mode: 'auto' })
assert.equal(shedding.level, 'shedding')
assert.equal(shedding.should_defer, true)
const alwaysDefer = computePressureLevel({ proc_cpu_pct: 10, cpu_load: 10, proc_mem_mb: 100, req_per_min: 5, max_cpu_pct: 80, max_mem_mb: 512, max_pressure_rpm: 600, defer_mode: 'always' })
assert.equal(alwaysDefer.should_defer, true)
console.log('分布式节点权重、故障切换与实体机压力后时分载算法：全部通过')
