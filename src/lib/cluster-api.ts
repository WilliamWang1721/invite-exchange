// 运行状态、分布式节点调度与实体服务器压力控制的前端 API 封装
import { request } from './api'

export type NodeType = 'cf_worker' | 'cf_tunnel' | 'd1_db' | 'oracle_linux' | 'linux_host' | 'other'
export type NodeRole = 'primary' | 'standby' | 'edge' | 'database' | 'tunnel'
export type NodeStatus = 'online' | 'degraded' | 'offline' | 'draining' | 'expired'
export type PressureLevel = 'normal' | 'elevated' | 'high' | 'shedding'
export type DeferMode = 'auto' | 'always' | 'off'

export type ClusterNode = {
  id: string
  name: string
  node_type: NodeType
  role: NodeRole
  endpoint_url?: string | null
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
  load_ratio?: number
  max_cpu_pct: number
  max_mem_mb: number
  max_pressure_rpm: number
  defer_mode: DeferMode
  deferred_count: number
  latency_ms: number | null
  expires_at: number | null
  weight: number
  auto_weight?: number
  status: NodeStatus
  consecutive_failures?: number
  last_heartbeat_at: number | null
  last_error?: string | null
  has_token?: boolean
  enabled?: number
  traffic_pct: number
}

export type ClusterStatusResponse = {
  runtime: {
    runtime: string
    database: string
    via_cloudflare_worker: boolean
    via_cloudflare_tunnel: boolean
    cf_colo: string | null
    db_ok: boolean
    db_latency_ms: number
  }
  summary: {
    total: number
    online: number
    degraded: number
    offline: number
    failover_ready: boolean
    routable_origins: number
    shedding_nodes?: number
  }
  nodes: ClusterNode[]
}

const send = <T,>(path: string, body?: unknown, method: 'POST' | 'PATCH' | 'DELETE' = 'POST') =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })

export const clusterApi = {
  publicStatus: () => request<ClusterStatusResponse>('/cluster/status'),
  admin: {
    status: () => request<ClusterStatusResponse>('/admin/cluster/status'),
    createNode: (body: {
      name: string
      node_type: NodeType
      role?: NodeRole
      endpoint_url?: string
      region?: string
      cpu_cores?: number
      memory_mb?: number
      expires_at?: number | null
      auto_weight?: boolean
      weight?: number
    }) => send<{ id: string; node_token: string; weight: number; status: NodeStatus }>('/admin/cluster/nodes', body),
    updateNode: (
      id: string,
      body: Partial<{
        name: string
        node_type: NodeType
        role: NodeRole
        endpoint_url: string | null
        region: string | null
        cpu_cores: number | null
        memory_mb: number | null
        expires_at: number | null
        auto_weight: boolean
        weight: number
        status: NodeStatus
        enabled: boolean
        max_cpu_pct: number
        max_mem_mb: number
        max_pressure_rpm: number
        defer_mode: DeferMode
      }>,
    ) => send<{ ok: true; weight: number; status: NodeStatus }>(`/admin/cluster/nodes/${id}`, body, 'PATCH'),
    deleteNode: (id: string) => send<{ ok: true }>(`/admin/cluster/nodes/${id}`, undefined, 'DELETE'),
    probe: () =>
      send<{
        ok: true
        checked: { id: string; name: string; status: NodeStatus; latency_ms: number | null; error?: string }[]
      }>('/admin/cluster/probe'),
  },
}
