import { useEffect, useState } from 'react'
import {
  Activity,
  Cloud,
  Cpu,
  Database,
  Gauge,
  Network,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'

import { CopyButton } from '@/components/copy-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, timeAgo } from '@/lib/api'
import {
  clusterApi,
  type ClusterNode,
  type ClusterStatusResponse,
  type DeferMode,
  type NodeRole,
  type NodeStatus,
  type NodeType,
  type PressureLevel,
} from '@/lib/cluster-api'

const NODE_TYPE_META: Record<NodeType, { label: string; icon: 'cloud' | 'tunnel' | 'db' | 'server' }> = {
  cf_worker: { label: 'Cloudflare Workers', icon: 'cloud' },
  cf_tunnel: { label: 'Cloudflare Tunnel', icon: 'tunnel' },
  d1_db: { label: 'D1 数据库', icon: 'db' },
  oracle_linux: { label: '甲骨文云 (Oracle)', icon: 'server' },
  linux_host: { label: 'Linux 主机', icon: 'server' },
  other: { label: '其他节点', icon: 'server' },
}

const ROLE_LABEL: Record<NodeRole, string> = {
  primary: '主节点',
  standby: '备用节点',
  edge: '边缘前门',
  database: '数据库',
  tunnel: '内网隧道',
}

const STATUS_META: Record<NodeStatus, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  online: { label: '在线', variant: 'default' },
  degraded: { label: '降级/高压', variant: 'secondary' },
  offline: { label: '离线', variant: 'destructive' },
  draining: { label: '维护排水', variant: 'outline' },
  expired: { label: '已过期', variant: 'destructive' },
}

const PRESSURE_META: Record<PressureLevel, { label: string; variant: 'outline' | 'secondary' | 'destructive' }> = {
  normal: { label: '压力正常', variant: 'outline' },
  elevated: { label: '负载偏高', variant: 'secondary' },
  high: { label: '高压预警', variant: 'destructive' },
  shedding: { label: '后时分载削峰中', variant: 'destructive' },
}

const DEFER_LABEL: Record<DeferMode, string> = {
  auto: '自动（超上限触发后时分载）',
  always: '始终开启后时分载',
  off: '关闭后时分载',
}

function TypeIcon({ kind }: { kind: 'cloud' | 'tunnel' | 'db' | 'server' }) {
  if (kind === 'cloud') return <Cloud className="size-4 shrink-0" />
  if (kind === 'tunnel') return <Network className="size-4 shrink-0" />
  if (kind === 'db') return <Database className="size-4 shrink-0" />
  return <Server className="size-4 shrink-0" />
}

function Meter({ label, valueText, pct, warn }: { label: string; valueText: string; pct: number; warn?: boolean }) {
  const clamped = Math.max(0, Math.min(100, pct))
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={`font-mono ${warn ? 'font-medium text-destructive' : 'text-foreground'}`}>{valueText}</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full transition-all ${warn ? 'bg-destructive' : 'bg-primary'}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  )
}

/**
 * 运行状态与分布式节点面板：
 * - mode="public"：向普通用户展示运行状态、各节点健康度、实体机软件 CPU/内存/压力与后时分载状态；
 * - mode="admin"：增加主动全节点探测、添加新服务器（签发接入令牌）、启停/删除与压力上限/后时分载控制。
 */
export function ClusterStatusPanel({ mode, version = 0 }: { mode: 'public' | 'admin'; version?: number }) {
  const isAdmin = mode === 'admin'
  const [data, setData] = useState<ClusterStatusResponse | null>(null)
  const [reload, setReload] = useState(0)
  const [probing, setProbing] = useState(false)

  // 新建节点弹窗
  const [addOpen, setAddOpen] = useState(false)
  const [addBusy, setAddBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newType, setNewType] = useState<NodeType>('oracle_linux')
  const [newRole, setNewRole] = useState<NodeRole>('standby')
  const [newUrl, setNewUrl] = useState('')
  const [newRegion, setNewRegion] = useState('')
  const [newCores, setNewCores] = useState('4')
  const [newMem, setNewMem] = useState('4096')
  const [newExpires, setNewExpires] = useState('')
  const [createdToken, setCreatedToken] = useState<{ name: string; token: string; expires?: string } | null>(null)

  // 实体机压力上限与后时分载控制弹窗
  const [limitNode, setLimitNode] = useState<ClusterNode | null>(null)
  const [maxCpu, setMaxCpu] = useState('80')
  const [maxMem, setMaxMem] = useState('512')
  const [maxRpm, setMaxRpm] = useState('600')
  const [deferMode, setDeferMode] = useState<DeferMode>('auto')
  const [limitBusy, setLimitBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    const req = isAdmin ? clusterApi.admin.status() : clusterApi.publicStatus()
    req
      .then((r) => {
        if (!cancelled) setData(r)
      })
      .catch(() => {
        if (!cancelled) setData(null)
      })
    return () => {
      cancelled = true
    }
  }, [isAdmin, version, reload])

  const runProbe = async () => {
    setProbing(true)
    try {
      const r = await clusterApi.admin.probe()
      toast(`已完成 ${r.checked.length} 个公网节点的实时健康探测`)
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '探测失败')
    } finally {
      setProbing(false)
    }
  }

  const submitAdd = async () => {
    if (!newName.trim()) return toast.error('请填写节点名称')
    setAddBusy(true)
    try {
      const expMs = newExpires ? new Date(newExpires).getTime() : null
      const r = await clusterApi.admin.createNode({
        name: newName.trim(),
        node_type: newType,
        role: newRole,
        endpoint_url: newUrl.trim() || undefined,
        region: newRegion.trim() || undefined,
        cpu_cores: newCores ? Number(newCores) : undefined,
        memory_mb: newMem ? Number(newMem) : undefined,
        expires_at: expMs && Number.isFinite(expMs) ? expMs : null,
        auto_weight: true,
      })
      toast(`已添加节点「${newName.trim()}」，初始自动权重 ${r.weight}`)
      setCreatedToken({ name: newName.trim(), token: r.node_token, expires: newExpires || undefined })
      setAddOpen(false)
      setNewName('')
      setNewUrl('')
      setNewRegion('')
      setNewExpires('')
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '添加节点失败')
    } finally {
      setAddBusy(false)
    }
  }

  const openLimitControl = (n: ClusterNode) => {
    setLimitNode(n)
    setMaxCpu(String(n.max_cpu_pct ?? 80))
    setMaxMem(String(n.max_mem_mb ?? 512))
    setMaxRpm(String(n.max_pressure_rpm ?? 600))
    setDeferMode(n.defer_mode ?? 'auto')
  }

  const saveLimits = async () => {
    if (!limitNode) return
    setLimitBusy(true)
    try {
      await clusterApi.admin.updateNode(limitNode.id, {
        max_cpu_pct: Number(maxCpu),
        max_mem_mb: Number(maxMem),
        max_pressure_rpm: Number(maxRpm),
        defer_mode: deferMode,
      })
      toast(`已更新「${limitNode.name}」的资源上限与后时分载策略`)
      setLimitNode(null)
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setLimitBusy(false)
    }
  }

  const toggleNode = async (n: ClusterNode) => {
    try {
      await clusterApi.admin.updateNode(n.id, { enabled: !n.enabled })
      toast(n.enabled ? `已停用 ${n.name}` : `已启用 ${n.name}`)
      setReload((x) => x + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    }
  }

  const deleteNode = async (n: ClusterNode) => {
    try {
      await clusterApi.admin.deleteNode(n.id)
      toast(`已移除节点 ${n.name}`)
      setReload((x) => x + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '删除失败')
    }
  }

  const hostNodes = (data?.nodes ?? []).filter((n) => n.node_type === 'oracle_linux' || n.node_type === 'linux_host')
  const originBase = typeof window !== 'undefined' ? window.location.origin : 'https://your-domain.example.com'

  return (
    <div className="flex flex-col gap-6">
      {/* 1. 顶部实时运行总览 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Activity className="size-4" />
            系统运行状态与分布式集群
          </CardTitle>
          <CardDescription>
            实时展示 Cloudflare Workers、Cloudflare Tunnel、D1 数据库、甲骨文与 Linux 主机节点运行状态；按服务器性能与有效期自动分配流量并在故障时自动切换。
          </CardDescription>
          <CardAction>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>
                <RefreshCw className="size-3.5" />
                刷新
              </Button>
              {isAdmin ? (
                <>
                  <Button size="sm" variant="outline" disabled={probing} onClick={runProbe}>
                    <Gauge className="size-3.5" />
                    {probing ? '探测中…' : '全节点探测'}
                  </Button>
                  <Button size="sm" onClick={() => setAddOpen(true)}>
                    <Plus className="size-3.5" />
                    接入新节点
                  </Button>
                </>
              ) : null}
            </div>
          </CardAction>
        </CardHeader>
        <CardContent>
          {!data ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="text-xs text-muted-foreground">当前响应运行时</div>
                <div className="mt-1 font-medium text-sm">{data.runtime.runtime}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {data.runtime.via_cloudflare_worker ? <Badge variant="outline">CF Workers</Badge> : null}
                  {data.runtime.via_cloudflare_tunnel ? <Badge variant="outline">CF Tunnel</Badge> : null}
                  {data.runtime.cf_colo ? <Badge variant="secondary">边缘 {data.runtime.cf_colo}</Badge> : null}
                </div>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="text-xs text-muted-foreground">数据库状态</div>
                <div className="mt-1 flex items-center gap-2 font-medium text-sm">
                  <Badge variant={data.runtime.db_ok ? 'default' : 'destructive'}>
                    {data.runtime.db_ok ? '正常' : '异常'}
                  </Badge>
                  <span>{data.runtime.database}</span>
                </div>
                <div className="mt-1 text-xs text-muted-foreground">查询延迟：{data.runtime.db_latency_ms} ms</div>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="text-xs text-muted-foreground">分布式节点健康</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  {data.summary.online} 在线 / {data.summary.total} 总数
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  降级 {data.summary.degraded} · 离线/过期 {data.summary.offline}
                </div>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="text-xs text-muted-foreground">高可用与自动容灾</div>
                <div className="mt-1 flex items-center gap-1.5 font-medium text-sm">
                  <ShieldCheck className="size-4" />
                  {data.summary.failover_ready ? '多节点自动容灾已就绪' : '单节点运行（建议接入备用机）'}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  可承载流量源站：{data.summary.routable_origins} 台
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 2. 实体服务器软件资源视图与压力控制 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Cpu className="size-4" />
            实体服务器软件资源与压力控制
          </CardTitle>
          <CardDescription>
            监控搭载在实体 / 云主机上的本软件进程所占用的 CPU、内存与实时请求压力；超限时自动启用「后时分载」延后非紧急后台任务，保护主业务稳定。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!data ? (
            <Skeleton className="h-28 w-full" />
          ) : hostNodes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              暂无已接入的实体 / Linux 主机节点。{isAdmin ? '点击上方「接入新节点」添加甲骨文或 Linux 服务器后即可在此实时监控与控制压力上限。' : ''}
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {hostNodes.map((n) => {
                const pm = PRESSURE_META[n.pressure_level] ?? PRESSURE_META.normal
                const procCpu = n.proc_cpu_pct ?? n.cpu_load ?? 0
                const cpuPctOfLimit = Math.round((procCpu / Math.max(10, n.max_cpu_pct)) * 100)
                const procMem = n.proc_mem_mb ?? 0
                const memPctOfLimit = Math.round((procMem / Math.max(64, n.max_mem_mb)) * 100)
                const rpmPctOfLimit = Math.round((n.req_per_min / Math.max(10, n.max_pressure_rpm)) * 100)

                return (
                  <div key={n.id} className="flex flex-col gap-3 rounded-lg border p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Server className="size-4 shrink-0" />
                      <span className="font-medium text-sm">{n.name}</span>
                      <Badge variant={pm.variant}>{pm.label}</Badge>
                      {n.region ? <Badge variant="outline">{n.region}</Badge> : null}
                      {isAdmin ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="ml-auto h-7 px-2 text-xs"
                          onClick={() => openLimitControl(n)}
                        >
                          <Sliders className="size-3" />
                          上限与分载控制
                        </Button>
                      ) : null}
                    </div>

                    <div className="flex flex-col gap-2.5">
                      <Meter
                        label={`软件 CPU 占用（主机总负载 ${n.cpu_load ?? '—'}%）`}
                        valueText={`${procCpu}% / 上限 ${n.max_cpu_pct}%`}
                        pct={cpuPctOfLimit}
                        warn={cpuPctOfLimit >= 85}
                      />
                      <Meter
                        label={`软件内存占用（主机总内存 ${n.memory_mb ? `${Math.round(n.memory_mb / 1024)} GB` : '—'}，已用 ${n.mem_used_pct ?? '—'}%）`}
                        valueText={`${procMem} MB / 上限 ${n.max_mem_mb} MB`}
                        pct={memPctOfLimit}
                        warn={memPctOfLimit >= 85}
                      />
                      <Meter
                        label={`请求压力（当前并发 ${n.active_conns}）`}
                        valueText={`${n.req_per_min} RPM / 上限 ${n.max_pressure_rpm}`}
                        pct={rpmPctOfLimit}
                        warn={rpmPctOfLimit >= 85}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs text-muted-foreground">
                      <span>后时分载：{DEFER_LABEL[n.defer_mode]}</span>
                      <span>已延后分载任务：{n.deferred_count} 次</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 3. 全部运行节点清单 */}
      <Card>
        <CardHeader>
          <CardTitle>全部运行节点</CardTitle>
          <CardDescription>
            涵盖 Cloudflare Workers、Cloudflare Tunnel、D1 数据库、甲骨文与 Linux 服务器；自动根据性能与有效期动态计算权重和流量占比。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!data ? (
            <Skeleton className="h-32 w-full" />
          ) : data.nodes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              还没有登记运行节点。{isAdmin ? '点击右上角「接入新节点」可添加 Workers、Tunnel、D1、甲骨文或 Linux 主机。' : ''}
            </p>
          ) : (
            data.nodes.map((n) => {
              const tm = NODE_TYPE_META[n.node_type] ?? NODE_TYPE_META.other
              const sm = STATUS_META[n.status] ?? STATUS_META.online
              const daysLeft = n.expires_at ? Math.ceil((n.expires_at - Date.now()) / (24 * 60 * 60 * 1000)) : null

              return (
                <div key={n.id} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <TypeIcon kind={tm.icon} />
                    <span className="font-medium">{n.name}</span>
                    <Badge variant="outline">{tm.label}</Badge>
                    <Badge variant="secondary">{ROLE_LABEL[n.role] ?? n.role}</Badge>
                    <Badge variant={sm.variant}>{sm.label}</Badge>
                    {isAdmin && n.enabled === 0 ? <Badge variant="secondary">已停用</Badge> : null}
                    {n.region ? <span className="text-xs text-muted-foreground">{n.region}</span> : null}
                    <span className="ml-auto font-mono text-xs text-muted-foreground">
                      权重 {n.weight}
                      {n.traffic_pct > 0 ? ` · 流量 ${n.traffic_pct}%` : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {n.cpu_cores ? <span>CPU：{n.cpu_cores} 核</span> : null}
                    {n.memory_mb ? <span>内存：{n.memory_mb >= 1024 ? `${(n.memory_mb / 1024).toFixed(1)} GB` : `${n.memory_mb} MB`}</span> : null}
                    {n.latency_ms !== null ? <span>延迟：{n.latency_ms} ms</span> : null}
                    <span>
                      有效期：
                      {daysLeft === null ? (
                        '长期 / 永久'
                      ) : daysLeft <= 0 ? (
                        <span className="font-medium text-destructive">已到期</span>
                      ) : daysLeft <= 7 ? (
                        <span className="font-medium text-destructive">剩余 {daysLeft} 天（自动降权过渡中）</span>
                      ) : (
                        `剩余 ${daysLeft} 天`
                      )}
                    </span>
                    {n.last_heartbeat_at ? <span>最近心跳：{timeAgo(n.last_heartbeat_at)}</span> : null}
                  </div>
                  {isAdmin && n.last_error ? (
                    <p className="text-xs text-destructive">最近异常：{n.last_error}</p>
                  ) : null}
                  {isAdmin ? (
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <Button size="sm" variant="outline" onClick={() => openLimitControl(n)}>
                        <Sliders className="size-3.5" />
                        压力控制
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => toggleNode(n)}>
                        {n.enabled ? '停用' : '启用'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => deleteNode(n)}>
                        <Trash2 className="size-3.5" />
                        删除
                      </Button>
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </CardContent>
      </Card>

      {/* 管理员：新建节点弹窗 */}
      <Dialog open={addOpen} onOpenChange={(o) => !o && !addBusy && setAddOpen(false)}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>接入新运行节点</DialogTitle>
            <DialogDescription>
              添加 Cloudflare Workers、Tunnel、D1、甲骨文或新 Linux 服务器。系统会根据硬件性能和有效期自动计算分布式权重并生成自动接入配置。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cn-name">节点名称</Label>
              <Input id="cn-name" placeholder="例如：甲骨文东京主节点 / Linux 备用节点 2" value={newName} onChange={(e) => setNewName(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>节点类型</Label>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(NODE_TYPE_META) as NodeType[]).map((t) => (
                  <Button key={t} type="button" size="sm" variant={newType === t ? 'default' : 'outline'} onClick={() => setNewType(t)}>
                    {NODE_TYPE_META[t].label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>节点角色</Label>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(ROLE_LABEL) as NodeRole[]).map((r) => (
                  <Button key={r} type="button" size="sm" variant={newRole === r ? 'default' : 'outline'} onClick={() => setNewRole(r)}>
                    {ROLE_LABEL[r]}
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cn-url">公网访问地址（可选）</Label>
                <Input id="cn-url" placeholder="https://node2.example.com" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cn-region">所在地区（可选）</Label>
                <Input id="cn-region" placeholder="例如：Tokyo / Singapore / Global" value={newRegion} onChange={(e) => setNewRegion(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cn-cores">CPU 核数</Label>
                <Input id="cn-cores" type="number" min={0.5} step={0.5} value={newCores} onChange={(e) => setNewCores(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cn-mem">内存（MB）</Label>
                <Input id="cn-mem" type="number" min={128} value={newMem} onChange={(e) => setNewMem(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cn-exp">服务器有效期截止（可选，留空表示长期/永久）</Label>
              <Input id="cn-exp" type="datetime-local" value={newExpires} onChange={(e) => setNewExpires(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)} disabled={addBusy}>
              取消
            </Button>
            <Button onClick={submitAdd} disabled={addBusy}>
              {addBusy ? '创建中…' : '创建并生成接入令牌'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 管理员：新节点一次性接入令牌与自动加入配置 */}
      <Dialog open={!!createdToken} onOpenChange={(o) => !o && setCreatedToken(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>节点「{createdToken?.name}」接入配置</DialogTitle>
            <DialogDescription>
              将下面环境变量写入新服务器的 <code className="font-mono">.env</code> 并启动服务，软件会自动每分钟上报 CPU/内存/负载与有效期并纳入分布式调度（令牌仅展示一次）：
            </DialogDescription>
          </DialogHeader>
          {createdToken ? (
            <div className="flex flex-col gap-2">
              <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs">
                {[
                  `CLUSTER_JOIN_URL=${originBase}`,
                  `CLUSTER_NODE_TOKEN=${createdToken.token}`,
                  createdToken.expires ? `CLUSTER_NODE_EXPIRES_AT=${new Date(createdToken.expires).toISOString()}` : null,
                ]
                  .filter(Boolean)
                  .join('\n')}
              </pre>
              <div className="flex justify-end">
                <CopyButton
                  value={[
                    `CLUSTER_JOIN_URL=${originBase}`,
                    `CLUSTER_NODE_TOKEN=${createdToken.token}`,
                    createdToken.expires ? `CLUSTER_NODE_EXPIRES_AT=${new Date(createdToken.expires).toISOString()}` : null,
                  ]
                    .filter(Boolean)
                    .join('\n')}
                />
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setCreatedToken(null)}>已保存，关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 管理员：实体服务器资源占用上限与后时分载控制弹窗 */}
      <Dialog open={!!limitNode} onOpenChange={(o) => !o && !limitBusy && setLimitNode(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>压力与资源上限控制：{limitNode?.name}</DialogTitle>
            <DialogDescription>
              控制该节点上软件的 CPU/内存占用上限与请求压力上限；超过上限时通过「后时分载」延后非紧急任务并降低分配权重。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="lim-cpu">软件 CPU 占用上限（%）</Label>
              <Input id="lim-cpu" type="number" min={10} max={100} value={maxCpu} onChange={(e) => setMaxCpu(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="lim-mem">软件内存占用上限（MB）</Label>
              <Input id="lim-mem" type="number" min={64} max={1048576} value={maxMem} onChange={(e) => setMaxMem(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="lim-rpm">请求压力上限（每分钟请求数 RPM）</Label>
              <Input id="lim-rpm" type="number" min={10} max={1000000} value={maxRpm} onChange={(e) => setMaxRpm(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>后时分载策略</Label>
              <div className="flex flex-col gap-1.5">
                {(['auto', 'always', 'off'] as DeferMode[]).map((m) => (
                  <Button
                    key={m}
                    type="button"
                    size="sm"
                    variant={deferMode === m ? 'default' : 'outline'}
                    className="justify-start"
                    onClick={() => setDeferMode(m)}
                  >
                    {DEFER_LABEL[m]}
                  </Button>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLimitNode(null)} disabled={limitBusy}>
              取消
            </Button>
            <Button onClick={saveLimits} disabled={limitBusy}>
              {limitBusy ? '保存中…' : '保存并下发策略'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
