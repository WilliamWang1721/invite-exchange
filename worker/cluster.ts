// 运行状态与分布式节点调度：支持 Cloudflare Workers、Cloudflare Tunnel、D1、甲骨文、Linux 主机等节点的统一监控、
// 基于性能与有效期的自动权重计算、节点自注册心跳接入以及故障自动切换。
import type { Context, Hono } from 'hono'
import type { AppEnv, Env } from './index'

export type NodeType = 'cf_worker' | 'cf_tunnel' | 'd1_db' | 'oracle_linux' | 'linux_host' | 'other'
export type NodeRole = 'primary' | 'standby' | 'edge' | 'database' | 'tunnel'
export type NodeStatus = 'online' | 'degraded' | 'offline' | 'draining' | 'expired'
export type PressureLevel = 'normal' | 'elevated' | 'high' | 'shedding'
export type DeferMode = 'auto' | 'always' | 'off'

export type ClusterNodeRow = {
  id: string
  name: string
  node_type: NodeType
  role: NodeRole
  endpoint_url: string | null
  region: string | null
  cpu_cores: number | null
  memory_mb: number | null
  cpu_load: number | null
  mem_used_pct: number | null
  proc_cpu_pct: number | null
  proc_mem_mb: number | null
  req_per_min: number
  active_conns: number
  pressure_level: PressureLevel
  max_cpu_pct: number
  max_mem_mb: number
  max_pressure_rpm: number
  defer_mode: DeferMode
  deferred_count: number
  latency_ms: number | null
  expires_at: number | null
  weight: number
  auto_weight: number
  status: NodeStatus
  consecutive_failures: number
  last_heartbeat_at: number | null
  last_error: string | null
  node_token_hash: string | null
  enabled: number
  created_at: number
  updated_at: number
}

const NODE_TYPES: readonly NodeType[] = ['cf_worker', 'cf_tunnel', 'd1_db', 'oracle_linux', 'linux_host', 'other']
const NODE_ROLES: readonly NodeRole[] = ['primary', 'standby', 'edge', 'database', 'tunnel']
const NODE_STATUSES: readonly NodeStatus[] = ['online', 'degraded', 'offline', 'draining', 'expired']

const DAY = 24 * 60 * 60 * 1000
const STALE_HEARTBEAT_MS = 5 * 60 * 1000
const now = () => Date.now()

type Ctx = Context<AppEnv>

function fail(c: Ctx, status: 400 | 401 | 403 | 404 | 409, error: string, message: string) {
  return c.json({ error, message }, status)
}

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomToken() {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return 'nd_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function isSafeEndpoint(raw: string): string | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username || u.password) return null
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (
      !h ||
      h === 'localhost' ||
      h === '0.0.0.0' ||
      h === '::' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.localhost') ||
      /^0\./.test(h) ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      /^f[cd][0-9a-f]{2}:/i.test(h) ||
      /^fe[89ab][0-9a-f]:/i.test(h) ||
      h.startsWith('::ffff:') ||
      h.includes('::ffff:')
    ) {
      return null
    }
    return u.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

/**
 * 根据服务器硬件性能（CPU/内存/实时负载/延迟）和剩余有效期时长自动计算分布式路由权重（0–1000）。
 * - 已停用、离线、排水或已过期节点权重为 0（自动摘除流量）
 * - 临近过期（<1天 / <3天 / <7天）平滑降权，提前平滑迁移流量
 * - 性能越强、负载越低、延迟越低，分配到的流量权重越高
 */
export function computeNodeWeight(
  node: Pick<
    ClusterNodeRow,
    'enabled' | 'status' | 'cpu_cores' | 'memory_mb' | 'cpu_load' | 'mem_used_pct' | 'latency_ms' | 'expires_at'
  >,
  at = Date.now(),
): { weight: number; effectiveStatus: NodeStatus } {
  if (!node.enabled) return { weight: 0, effectiveStatus: node.status }
  if (node.expires_at !== null && node.expires_at <= at) {
    return { weight: 0, effectiveStatus: 'expired' }
  }
  if (node.status === 'offline' || node.status === 'draining' || node.status === 'expired') {
    return { weight: 0, effectiveStatus: node.status }
  }

  // 1. 有效期时长系数
  let validityFactor = 1.0
  if (node.expires_at !== null) {
    const daysLeft = (node.expires_at - at) / DAY
    if (daysLeft < 1) validityFactor = 0.15
    else if (daysLeft < 3) validityFactor = 0.45
    else if (daysLeft < 7) validityFactor = 0.75
    else if (daysLeft < 30) validityFactor = 0.9
  }

  // 2. 硬件性能基础分（0–100）
  const cores = Math.max(0.5, Number(node.cpu_cores ?? 1))
  const memGb = Math.max(0.25, Number(node.memory_mb ?? 1024) / 1024)
  const cpuScore = Math.min(100, cores * 15)
  const memScore = Math.min(100, memGb * 10)
  let perfScore = 0.5 * cpuScore + 0.5 * memScore

  // 3. 实时负载惩罚（CPU/内存使用率超过 50% 开始平滑降权）
  const cpuUse = Math.max(0, Math.min(100, Number(node.cpu_load ?? 20)))
  const memUse = Math.max(0, Math.min(100, Number(node.mem_used_pct ?? 30)))
  const peak = Math.max(cpuUse, memUse)
  if (peak > 50) {
    perfScore *= Math.max(0.2, 1 - (peak - 50) / 80)
  }

  // 4. 网络延迟系数
  const lat = node.latency_ms
  if (lat !== null && lat > 0) {
    if (lat > 400) perfScore *= 0.5
    else if (lat > 150) perfScore *= 0.75
    else if (lat > 50) perfScore *= 0.9
  }

  if (node.status === 'degraded') perfScore *= 0.5

  const weight = Math.max(1, Math.min(1000, Math.round(perfScore * validityFactor * 10)))
  return { weight, effectiveStatus: node.status }
}


/** 根据实体服务器软件实时 CPU/内存/请求压力与设定的上限，计算当前压力级别与是否触发后时分载 */
export function computePressureLevel(input: {
  proc_cpu_pct: number | null
  cpu_load: number | null
  proc_mem_mb: number | null
  req_per_min: number
  max_cpu_pct: number
  max_mem_mb: number
  max_pressure_rpm: number
  defer_mode: DeferMode
}): { level: PressureLevel; should_defer: boolean; load_ratio: number } {
  const cpuRatio = Math.max(input.proc_cpu_pct ?? 0, input.cpu_load ?? 0) / Math.max(10, input.max_cpu_pct)
  const memRatio = (input.proc_mem_mb ?? 0) / Math.max(64, input.max_mem_mb)
  const rpmRatio = input.req_per_min / Math.max(10, input.max_pressure_rpm)
  const ratio = Math.max(cpuRatio, memRatio, rpmRatio)

  if (input.defer_mode === 'always') {
    return { level: ratio >= 1 ? 'shedding' : 'high', should_defer: true, load_ratio: Math.round(ratio * 100) }
  }
  if (ratio >= 1.0) {
    return { level: input.defer_mode === 'auto' ? 'shedding' : 'high', should_defer: input.defer_mode === 'auto', load_ratio: Math.round(ratio * 100) }
  }
  if (ratio >= 0.8) return { level: 'high', should_defer: false, load_ratio: Math.round(ratio * 100) }
  if (ratio >= 0.55) return { level: 'elevated', should_defer: false, load_ratio: Math.round(ratio * 100) }
  return { level: 'normal', should_defer: false, load_ratio: Math.round(ratio * 100) }
}

/** 按权重从高到低生成故障切换顺序（仅包含可承载流量的健康源站节点） */
export function buildFailoverOrder(nodes: ClusterNodeRow[], at = Date.now()) {
  return nodes
    .filter((n) => n.enabled && n.endpoint_url && (n.role === 'primary' || n.role === 'standby'))
    .map((n) => {
      const isStale = Boolean(n.node_token_hash && n.last_heartbeat_at !== null && at - n.last_heartbeat_at > STALE_HEARTBEAT_MS)
      const effectiveNode = isStale ? { ...n, status: 'offline' as NodeStatus } : n
      const calc = effectiveNode.auto_weight
        ? computeNodeWeight(effectiveNode, at)
        : { weight: effectiveNode.enabled && effectiveNode.status === 'online' ? effectiveNode.weight : 0, effectiveStatus: effectiveNode.status }
      return { ...effectiveNode, weight: calc.weight, status: calc.effectiveStatus }
    })
    .filter((n) => n.weight > 0 && (n.status === 'online' || n.status === 'degraded'))
    .sort((a, b) => b.weight - a.weight || (a.latency_ms ?? 9999) - (b.latency_ms ?? 9999))
}

/** 定时任务：自动标记过期节点或心跳超时节点，并重算权重 */
export async function refreshClusterHealth(env: Env, at = now()): Promise<{ expired: number; stale: number }> {
  const { results } = await env.DB.prepare('SELECT * FROM cluster_nodes').all<ClusterNodeRow>()
  let expired = 0
  let stale = 0
  const stmts = []
  for (const n of results) {
    let nextStatus: NodeStatus = n.status
    if (n.expires_at !== null && n.expires_at <= at && n.status !== 'expired') {
      nextStatus = 'expired'
      expired++
    } else if (
      n.node_token_hash &&
      n.last_heartbeat_at !== null &&
      at - n.last_heartbeat_at > STALE_HEARTBEAT_MS &&
      (n.status === 'online' || n.status === 'degraded')
    ) {
      nextStatus = 'offline'
      stale++
    }
    const calc = n.auto_weight ? computeNodeWeight({ ...n, status: nextStatus }, at) : { weight: nextStatus === 'online' ? n.weight : 0, effectiveStatus: nextStatus }
    if (calc.effectiveStatus !== n.status || calc.weight !== n.weight) {
      stmts.push(
        env.DB.prepare('UPDATE cluster_nodes SET status = ?, weight = ?, updated_at = ? WHERE id = ?').bind(
          calc.effectiveStatus,
          calc.weight,
          at,
          n.id,
        ),
      )
    }
  }
  if (stmts.length) await env.DB.batch(stmts)
  return { expired, stale }
}

function detectRuntime(c: Ctx, includeExactVersion = false) {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node)
  const viaWorker = Boolean(c.req.header('cf-worker'))
  const cfRay = c.req.header('cf-ray') ?? null
  const colo = cfRay ? cfRay.split('-')[1] ?? null : null
  return {
    runtime: isNode ? (includeExactVersion ? `Node.js ${process.versions.node} (Linux 主机)` : 'Linux 节点') : 'Cloudflare Workers',
    database: includeExactVersion ? (isNode ? '本地 SQLite (D1 兼容层)' : 'Cloudflare D1') : '分布式存储',
    via_cloudflare_worker: viaWorker,
    via_cloudflare_tunnel: Boolean(cfRay && isNode),
    cf_colo: colo,
  }
}

export function mountCluster(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // 1. 公开健康检查接口（供边缘节点、负载均衡器与集群探测使用）
  app.get('/health', async (c) => {
    const t0 = now()
    let dbOk = false
    try {
      const r = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>()
      dbOk = r?.ok === 1
    } catch {
      dbOk = false
    }
    const dbLatency = Math.max(0, now() - t0)
    const info = detectRuntime(c)
    return c.json({ ok: dbOk, db_ok: dbOk, db_latency_ms: dbLatency, ...info, timestamp: now() }, dbOk ? 200 : 503)
  })

  // 2. 分布式路由拓扑（返回按权重排序的健康源站节点列表，供边缘前门自动分流与故障切换）
  app.get('/cluster/topology', async (c) => {
    const secret = (c.env as unknown as Record<string, string | undefined>).CLUSTER_TOPOLOGY_SECRET?.trim()
    if (secret) {
      const provided = c.req.header('x-topology-secret')?.trim()
      if (provided !== secret && !c.get('user')?.is_admin) {
        return fail(c, 403, 'forbidden', '拓扑接口已开启密钥保护')
      }
    }
    const t = now()
    const { results } = await c.env.DB.prepare('SELECT * FROM cluster_nodes').all<ClusterNodeRow>()
    const ordered = buildFailoverOrder(results, t)
    const totalWeight = ordered.reduce((s, n) => s + n.weight, 0)
    const primaryNode = ordered.find((n) => n.role === 'primary') ?? ordered[0] ?? null
    return c.json({
      updated_at: t,
      total_weight: totalWeight,
      write_origin: primaryNode?.endpoint_url ?? null,
      read_origins: ordered.map((n) => ({ endpoint_url: n.endpoint_url, role: n.role, weight: n.weight })),
      nodes: ordered.map((n) => ({
        id: n.id,
        name: n.name,
        node_type: n.node_type,
        role: n.role,
        endpoint_url: n.endpoint_url,
        region: n.region,
        weight: n.weight,
        traffic_pct: totalWeight > 0 ? Math.round((n.weight / totalWeight) * 1000) / 10 : 0,
        latency_ms: n.latency_ms,
        status: n.status,
        expires_at: n.expires_at,
      })),
    })
  })

  // 2.5 公开运行状态页面数据（普通用户也可查看所有节点运行状态、资源与压力概览，不暴露令牌与内网细节）
  app.get('/cluster/status', async (c) => {
    const t = now()
    const dbStart = now()
    const dbCheck = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>().catch(() => null)
    const dbLatency = Math.max(0, now() - dbStart)
    const runtime = detectRuntime(c)

    const { results } = await c.env.DB.prepare(
      'SELECT * FROM cluster_nodes WHERE enabled = 1 ORDER BY weight DESC, created_at ASC',
    ).all<ClusterNodeRow>()

    const routable = buildFailoverOrder(results, t)
    const totalWeight = routable.reduce((sum, n) => sum + n.weight, 0)
    const weightMap = new Map(routable.map((n) => [n.id, n.weight]))

    const nodes = results.map((n) => {
      const rw = weightMap.get(n.id) ?? 0
      const p = computePressureLevel(n)
      return {
        id: n.id,
        name: n.name,
        node_type: n.node_type,
        role: n.role,
        region: n.region,
        cpu_cores: n.cpu_cores,
        memory_mb: n.memory_mb,
        cpu_load: n.cpu_load,
        mem_used_pct: n.mem_used_pct,
        proc_cpu_pct: n.proc_cpu_pct,
        proc_mem_mb: n.proc_mem_mb,
        req_per_min: n.req_per_min,
        active_conns: n.active_conns,
        pressure_level: p.level,
        load_ratio: p.load_ratio,
        max_cpu_pct: n.max_cpu_pct,
        max_mem_mb: n.max_mem_mb,
        max_pressure_rpm: n.max_pressure_rpm,
        defer_mode: n.defer_mode,
        deferred_count: n.deferred_count,
        latency_ms: n.latency_ms,
        expires_at: n.expires_at,
        weight: n.weight,
        status: n.status,
        last_heartbeat_at: n.last_heartbeat_at,
        traffic_pct: totalWeight > 0 && rw > 0 ? Math.round((rw / totalWeight) * 1000) / 10 : 0,
      }
    })

    const summary = {
      total: nodes.length,
      online: nodes.filter((n) => n.status === 'online').length,
      degraded: nodes.filter((n) => n.status === 'degraded').length,
      offline: nodes.filter((n) => n.status === 'offline' || n.status === 'expired').length,
      failover_ready: routable.length >= 2,
      routable_origins: routable.length,
      shedding_nodes: nodes.filter((n) => n.pressure_level === 'shedding').length,
    }

    return c.json({
      runtime: { ...runtime, db_ok: dbCheck?.ok === 1, db_latency_ms: dbLatency },
      summary,
      nodes,
    })
  })

  // 3. 分布式节点自上报心跳接口（新服务器携带节点令牌自动汇报硬件性能、负载和有效期并纳入集群）
  app.post('/cluster/heartbeat', async (c) => {
    const auth = c.req.header('authorization') ?? ''
    const rawToken = auth.toLowerCase().startsWith('bearer ')
      ? auth.slice(7).trim()
      : (c.req.header('x-node-token') ?? '').trim()
    if (!rawToken) return fail(c, 401, 'missing_token', '缺少节点令牌')

    const hash = await sha256Hex(rawToken)
    const node = await c.env.DB.prepare('SELECT * FROM cluster_nodes WHERE node_token_hash = ? LIMIT 1')
      .bind(hash)
      .first<ClusterNodeRow>()
    if (!node) return fail(c, 401, 'invalid_token', '节点令牌无效')

    const body = await c.req
      .json<{
        cpu_cores?: unknown
        memory_mb?: unknown
        cpu_load?: unknown
        mem_used_pct?: unknown
        proc_cpu_pct?: unknown
        proc_mem_mb?: unknown
        req_per_min?: unknown
        active_conns?: unknown
        deferred_count?: unknown
        latency_ms?: unknown
        endpoint_url?: unknown
        region?: unknown
        expires_at?: unknown
      }>()
      .catch(() => ({}) as Record<string, unknown>)

    const t = now()
    const numOr = (v: unknown, cur: number | null, min: number, max: number) => {
      if (v === undefined || v === null || v === '') return cur
      const n = Number(v)
      return Number.isFinite(n) && n >= min && n <= max ? n : cur
    }
    // 安全边界：节点心跳禁止篡改 endpoint_url 与 expires_at，硬件规格以管理员登记值为上限
    const cpuCores = numOr(body.cpu_cores, node.cpu_cores, 0.25, node.cpu_cores ?? 512)
    const memoryMb = numOr(body.memory_mb, node.memory_mb, 64, node.memory_mb ?? 4_194_304)
    const cpuLoad = numOr(body.cpu_load, node.cpu_load, 0, 100)
    const memUsedPct = numOr(body.mem_used_pct, node.mem_used_pct, 0, 100)
    const procCpuPct = numOr(body.proc_cpu_pct, node.proc_cpu_pct, 0, 100)
    const procMemMb = numOr(body.proc_mem_mb, node.proc_mem_mb, 0, 1_048_576)
    const reqPerMin = Math.round(numOr(body.req_per_min, node.req_per_min, 0, 1_000_000) ?? 0)
    const activeConns = Math.round(numOr(body.active_conns, node.active_conns, 0, 100_000) ?? 0)
    const deferredCount = Math.round(numOr(body.deferred_count, node.deferred_count, 0, 10_000_000) ?? 0)
    const latencyMs = numOr(body.latency_ms, node.latency_ms, 0, 60_000)
    const endpointUrl = node.endpoint_url
    const region =
      typeof body.region === 'string' && body.region.trim() ? body.region.trim().slice(0, 60) : node.region
    const expiresAt = node.expires_at

    const pressure = computePressureLevel({
      proc_cpu_pct: procCpuPct,
      cpu_load: cpuLoad,
      proc_mem_mb: procMemMb,
      req_per_min: reqPerMin,
      max_cpu_pct: node.max_cpu_pct,
      max_mem_mb: node.max_mem_mb,
      max_pressure_rpm: node.max_pressure_rpm,
      defer_mode: node.defer_mode,
    })
    const nextStatus: NodeStatus =
      expiresAt !== null && expiresAt <= t
        ? 'expired'
        : node.status === 'draining'
          ? 'draining'
          : pressure.level === 'shedding' || (cpuLoad ?? 0) >= 90 || (memUsedPct ?? 0) >= 92
            ? 'degraded'
            : 'online'

    const calc = node.auto_weight
      ? computeNodeWeight(
          {
            enabled: node.enabled,
            status: nextStatus,
            cpu_cores: cpuCores,
            memory_mb: memoryMb,
            cpu_load: cpuLoad,
            mem_used_pct: memUsedPct,
            latency_ms: latencyMs,
            expires_at: expiresAt,
          },
          t,
        )
      : { weight: nextStatus === 'online' ? node.weight : 0, effectiveStatus: nextStatus }

    await c.env.DB.prepare(
      `UPDATE cluster_nodes
          SET cpu_cores = ?, memory_mb = ?, cpu_load = ?, mem_used_pct = ?,
              proc_cpu_pct = ?, proc_mem_mb = ?, req_per_min = ?, active_conns = ?,
              pressure_level = ?, deferred_count = ?, latency_ms = ?,
              endpoint_url = ?, region = ?, expires_at = ?,
              status = ?, weight = ?, consecutive_failures = 0, last_heartbeat_at = ?, last_error = NULL, updated_at = ?
        WHERE id = ?`,
    )
      .bind(
        cpuCores,
        memoryMb,
        cpuLoad,
        memUsedPct,
        procCpuPct,
        procMemMb !== null ? Math.round(procMemMb) : null,
        reqPerMin,
        activeConns,
        pressure.level,
        deferredCount,
        latencyMs,
        endpointUrl,
        region,
        expiresAt,
        calc.effectiveStatus,
        calc.weight,
        t,
        t,
        node.id,
      )
      .run()

    return c.json({
      ok: true,
      id: node.id,
      status: calc.effectiveStatus,
      weight: calc.weight,
      pressure_level: pressure.level,
      should_defer: pressure.should_defer,
      limits: {
        max_cpu_pct: node.max_cpu_pct,
        max_mem_mb: node.max_mem_mb,
        max_pressure_rpm: node.max_pressure_rpm,
        defer_mode: node.defer_mode,
      },
    })
  })

  // 4. 管理员运行状态总览（包含当前实时探测 + 全部注册节点 + 权重/流量占比 + 容灾状态）
  admin.get('/cluster/status', async (c) => {
    const t = now()
    await refreshClusterHealth(c.env, t)
    const dbStart = now()
    const dbCheck = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>().catch(() => null)
    const dbLatency = Math.max(0, now() - dbStart)
    const runtime = detectRuntime(c)

    const { results } = await c.env.DB.prepare(
      'SELECT * FROM cluster_nodes ORDER BY enabled DESC, weight DESC, created_at ASC',
    ).all<ClusterNodeRow>()

    const routable = buildFailoverOrder(results, t)
    const totalWeight = routable.reduce((s, n) => s + n.weight, 0)
    const weightMap = new Map(routable.map((n) => [n.id, n.weight]))

    const nodes = results.map(({ node_token_hash, ...n }) => {
      const rw = weightMap.get(n.id) ?? 0
      return {
        ...n,
        has_token: Boolean(node_token_hash),
        traffic_pct: totalWeight > 0 && rw > 0 ? Math.round((rw / totalWeight) * 1000) / 10 : 0,
      }
    })

    const summary = {
      total: nodes.length,
      online: nodes.filter((n) => n.status === 'online' && n.enabled).length,
      degraded: nodes.filter((n) => n.status === 'degraded' && n.enabled).length,
      offline: nodes.filter((n) => n.status === 'offline' || n.status === 'expired').length,
      failover_ready: routable.length >= 2,
      routable_origins: routable.length,
    }

    return c.json({
      runtime: { ...runtime, db_ok: dbCheck?.ok === 1, db_latency_ms: dbLatency },
      summary,
      nodes,
    })
  })

  // 5. 添加/注册新节点（返回一次性接入令牌，供新服务器自动上报并纳入分布式系统）
  admin.post('/cluster/nodes', async (c) => {
    const body = await c.req
      .json<{
        name?: unknown
        node_type?: unknown
        role?: unknown
        endpoint_url?: unknown
        region?: unknown
        cpu_cores?: unknown
        memory_mb?: unknown
        expires_at?: unknown
        auto_weight?: unknown
        weight?: unknown
      }>()
      .catch(() => null)

    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : ''
    if (!name) return fail(c, 400, 'bad_name', '请填写节点名称')
    const nodeType = typeof body?.node_type === 'string' && (NODE_TYPES as readonly string[]).includes(body.node_type)
      ? (body.node_type as NodeType)
      : 'linux_host'
    const role = typeof body?.role === 'string' && (NODE_ROLES as readonly string[]).includes(body.role)
      ? (body.role as NodeRole)
      : nodeType === 'cf_worker'
        ? 'edge'
        : nodeType === 'cf_tunnel'
          ? 'tunnel'
          : nodeType === 'd1_db'
            ? 'database'
            : 'standby'

    const rawUrl = typeof body?.endpoint_url === 'string' ? body.endpoint_url.trim() : ''
    let endpointUrl: string | null = null
    if (rawUrl) {
      endpointUrl = isSafeEndpoint(rawUrl)
      if (!endpointUrl) return fail(c, 400, 'bad_endpoint', '节点地址必须是公网可访问的 http/https 链接')
    }

    const region = typeof body?.region === 'string' && body.region.trim() ? body.region.trim().slice(0, 60) : null
    const cpuCores = body?.cpu_cores !== undefined && body?.cpu_cores !== '' && body?.cpu_cores !== null ? Number(body.cpu_cores) : null
    const memoryMb = body?.memory_mb !== undefined && body?.memory_mb !== '' && body?.memory_mb !== null ? Math.round(Number(body.memory_mb)) : null
    const expiresAt = body?.expires_at !== undefined && body?.expires_at !== '' && body?.expires_at !== null ? Number(body.expires_at) : null
    const autoWeight = body?.auto_weight === false || body?.auto_weight === 0 ? 0 : 1
    const manualWeight = body?.weight !== undefined && body?.weight !== '' ? Math.max(0, Math.min(1000, Math.round(Number(body.weight)))) : 100

    const t = now()
    const calc = autoWeight
      ? computeNodeWeight(
          {
            enabled: 1,
            status: 'online',
            cpu_cores: cpuCores,
            memory_mb: memoryMb,
            cpu_load: null,
            mem_used_pct: null,
            latency_ms: null,
            expires_at: expiresAt,
          },
          t,
        )
      : { weight: manualWeight, effectiveStatus: 'online' as NodeStatus }

    const id = crypto.randomUUID()
    const token = randomToken()
    const tokenHash = await sha256Hex(token)

    await c.env.DB.prepare(
      `INSERT INTO cluster_nodes
         (id, name, node_type, role, endpoint_url, region, cpu_cores, memory_mb, expires_at,
          weight, auto_weight, status, node_token_hash, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
      .bind(
        id,
        name,
        nodeType,
        role,
        endpointUrl,
        region,
        Number.isFinite(cpuCores) ? cpuCores : null,
        Number.isFinite(memoryMb) ? memoryMb : null,
        Number.isFinite(expiresAt) ? expiresAt : null,
        calc.weight,
        autoWeight,
        calc.effectiveStatus,
        tokenHash,
        t,
        t,
      )
      .run()

    return c.json({ id, node_token: token, weight: calc.weight, status: calc.effectiveStatus })
  })

  // 6. 修改节点配置（性能参数、有效期、启停、权重模式、状态）
  admin.patch('/cluster/nodes/:id', async (c) => {
    const id = c.req.param('id')
    const cur = await c.env.DB.prepare('SELECT * FROM cluster_nodes WHERE id = ?').bind(id).first<ClusterNodeRow>()
    if (!cur) return fail(c, 404, 'not_found', '没有找到这个节点')

    const body = await c.req
      .json<{
        name?: unknown
        node_type?: unknown
        role?: unknown
        endpoint_url?: unknown
        region?: unknown
        cpu_cores?: unknown
        memory_mb?: unknown
        expires_at?: unknown
        auto_weight?: unknown
        weight?: unknown
        status?: unknown
        enabled?: unknown
        max_cpu_pct?: unknown
        max_mem_mb?: unknown
        max_pressure_rpm?: unknown
        defer_mode?: unknown
      }>()
      .catch(() => ({}) as Record<string, unknown>)

    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : cur.name
    const nodeType =
      typeof body.node_type === 'string' && (NODE_TYPES as readonly string[]).includes(body.node_type)
        ? (body.node_type as NodeType)
        : cur.node_type
    const role =
      typeof body.role === 'string' && (NODE_ROLES as readonly string[]).includes(body.role)
        ? (body.role as NodeRole)
        : cur.role
    let endpointUrl = cur.endpoint_url
    if (body.endpoint_url !== undefined) {
      if (body.endpoint_url === null || body.endpoint_url === '') {
        endpointUrl = null
      } else if (typeof body.endpoint_url === 'string') {
        const safe = isSafeEndpoint(body.endpoint_url)
        if (!safe) return fail(c, 400, 'bad_endpoint', '节点地址必须是公网可访问的 http/https 链接')
        endpointUrl = safe
      }
    }
    const region =
      body.region === undefined ? cur.region : typeof body.region === 'string' && body.region.trim() ? body.region.trim().slice(0, 60) : null
    const numOpt = (raw: unknown, fallback: number | null, min: number, max: number, round = false) => {
      if (raw === undefined) return fallback
      if (raw === null || raw === '') return null
      const n = Number(raw)
      if (!Number.isFinite(n)) return fallback
      const clamped = Math.max(min, Math.min(max, n))
      return round ? Math.round(clamped) : clamped
    }
    const cpuCores = numOpt(body.cpu_cores, cur.cpu_cores, 0.25, 512)
    const memoryMb = numOpt(body.memory_mb, cur.memory_mb, 64, 4_194_304, true)
    const expiresAt = numOpt(body.expires_at, cur.expires_at, 0, 9_999_999_999_999, true)
    const autoWeight = body.auto_weight === undefined ? cur.auto_weight : body.auto_weight ? 1 : 0
    const enabled = body.enabled === undefined ? cur.enabled : body.enabled ? 1 : 0
    const nextStatus =
      typeof body.status === 'string' && (NODE_STATUSES as readonly string[]).includes(body.status)
        ? (body.status as NodeStatus)
        : cur.status
    const rawWeight = body.weight !== undefined && body.weight !== '' ? Number(body.weight) : NaN
    const manualWeight = Number.isFinite(rawWeight) ? Math.max(0, Math.min(1000, Math.round(rawWeight))) : cur.weight

    const t = now()
    const calc = autoWeight
      ? computeNodeWeight(
          {
            enabled,
            status: nextStatus,
            cpu_cores: cpuCores,
            memory_mb: memoryMb,
            cpu_load: cur.cpu_load,
            mem_used_pct: cur.mem_used_pct,
            latency_ms: cur.latency_ms,
            expires_at: expiresAt,
          },
          t,
        )
      : { weight: enabled && nextStatus === 'online' ? manualWeight : 0, effectiveStatus: nextStatus }

    const finiteClamp = (raw: unknown, min: number, max: number, fallback: number) => {
      if (raw === undefined || raw === '') return fallback
      const n = Number(raw)
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
    }
    const maxCpuPct = finiteClamp(body.max_cpu_pct, 10, 100, cur.max_cpu_pct)
    const maxMemMb = finiteClamp(body.max_mem_mb, 64, 1_048_576, cur.max_mem_mb)
    const maxPressureRpm = finiteClamp(body.max_pressure_rpm, 10, 1_000_000, cur.max_pressure_rpm)
    const deferMode: DeferMode =
      body.defer_mode === 'auto' || body.defer_mode === 'always' || body.defer_mode === 'off'
        ? body.defer_mode
        : cur.defer_mode
    const pressure = computePressureLevel({
      proc_cpu_pct: cur.proc_cpu_pct,
      cpu_load: cur.cpu_load,
      proc_mem_mb: cur.proc_mem_mb,
      req_per_min: cur.req_per_min,
      max_cpu_pct: maxCpuPct,
      max_mem_mb: maxMemMb,
      max_pressure_rpm: maxPressureRpm,
      defer_mode: deferMode,
    })

    await c.env.DB.prepare(
      `UPDATE cluster_nodes
          SET name = ?, node_type = ?, role = ?, endpoint_url = ?, region = ?,
              cpu_cores = ?, memory_mb = ?, expires_at = ?,
              max_cpu_pct = ?, max_mem_mb = ?, max_pressure_rpm = ?, defer_mode = ?, pressure_level = ?,
              auto_weight = ?, weight = ?, status = ?, enabled = ?, updated_at = ?
        WHERE id = ?`,
    )
      .bind(
        name,
        nodeType,
        role,
        endpointUrl,
        region,
        cpuCores,
        memoryMb,
        expiresAt,
        maxCpuPct,
        maxMemMb,
        maxPressureRpm,
        deferMode,
        pressure.level,
        autoWeight,
        calc.weight,
        calc.effectiveStatus,
        enabled,
        t,
        id,
      )
      .run()

    return c.json({ ok: true, weight: calc.weight, status: calc.effectiveStatus })
  })

  // 7. 删除节点
  admin.delete('/cluster/nodes/:id', async (c) => {
    const r = await c.env.DB.prepare('DELETE FROM cluster_nodes WHERE id = ?').bind(c.req.param('id')).run()
    if (!r.meta.changes) return fail(c, 404, 'not_found', '没有找到这个节点')
    return c.json({ ok: true })
  })

  // 8. 主动探测所有带公网地址的节点（更新延迟、失败计数、自动故障摘除与恢复）
  admin.post('/cluster/probe', async (c) => {
    const t = now()
    const { results } = await c.env.DB.prepare('SELECT * FROM cluster_nodes WHERE enabled = 1').all<ClusterNodeRow>()
    const checked: { id: string; name: string; status: NodeStatus; latency_ms: number | null; error?: string }[] = []

    const targets = results
      .map((n) => ({ n, safe: n.endpoint_url ? isSafeEndpoint(n.endpoint_url) : null }))
      .filter((x): x is { n: ClusterNodeRow; safe: string } => Boolean(x.safe))

    const probeResults = await Promise.allSettled(
      targets.map(async ({ n, safe }) => {
        const t0 = now()
        let ok = false
        let errText: string | null = null
        let lat: number | null = null
        try {
          const res = await fetch(`${safe}/api/health`, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(5000),
          })
          lat = Math.max(1, now() - t0)
          ok = res.status >= 200 && res.status < 300
          if (!ok) errText = res.status >= 300 && res.status < 400 ? '探测地址发生重定向，已拦截' : `HTTP ${res.status}`
        } catch (e) {
          lat = null
          errText = e instanceof Error ? e.message.slice(0, 120) : '连接失败'
        }
        return { n, ok, errText, lat }
      }),
    )

    for (const pr of probeResults) {
      if (pr.status !== 'fulfilled') continue
      const { n, ok, errText, lat } = pr.value

      const fails = ok ? 0 : n.consecutive_failures + 1
      const nextStatus: NodeStatus =
        n.expires_at !== null && n.expires_at <= t
          ? 'expired'
          : ok
            ? lat !== null && lat > 800
              ? 'degraded'
              : 'online'
            : fails >= 2
              ? 'offline'
              : 'degraded'

      const calc = n.auto_weight
        ? computeNodeWeight({ ...n, status: nextStatus, latency_ms: lat }, t)
        : { weight: nextStatus === 'online' ? n.weight : 0, effectiveStatus: nextStatus }

      await c.env.DB.prepare(
        `UPDATE cluster_nodes
            SET latency_ms = ?, status = ?, weight = ?, consecutive_failures = ?, last_error = ?,
                last_heartbeat_at = CASE WHEN ? THEN ? ELSE last_heartbeat_at END, updated_at = ?
          WHERE id = ?`,
      )
        .bind(lat, calc.effectiveStatus, calc.weight, fails, errText, ok ? 1 : 0, t, t, n.id)
        .run()

      checked.push({ id: n.id, name: n.name, status: calc.effectiveStatus, latency_ms: lat, error: errText ?? undefined })
    }

    return c.json({ ok: true, checked })
  })
}
