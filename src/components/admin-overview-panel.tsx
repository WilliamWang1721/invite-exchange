import { useCallback, useEffect, useState } from 'react'
import {
  CarFront,
  Coins,
  Database,
  Inbox,
  RefreshCw,
  ShieldAlert,
  Ticket,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, ldc, request } from '@/lib/api'

type AdminOverviewStats = {
  forfeited_ldc: {
    total_cents: number
    total_count: number
    relay_cents: number
    relay_count: number
    trust_cents: number
    trust_count: number
  }
  finance: {
    payouts_sent_cents: number
    payouts_sent_count: number
    payouts_pending_cents: number
    payouts_failed_count: number
    relay_held_cents: number
    relay_refunded_cents: number
    trust_active_cents: number
    trust_refunded_cents: number
    tips_paid_cents: number
    tips_paid_count: number
    paid_orders_cents: number
    paid_orders_completed: number
  }
  invite_pool: {
    products_total: number
    products_active: number
    product_requests_pending: number
    codes_total: number
    codes_available: number
    codes_claimed: number
    codes_withdrawn: number
    codes_with_expiry: number
    claims_total: number
    claims_7d: number
    claims_voided: number
    queue_waiting: number
    queue_offers_active: number
  }
  carpool: {
    products_total: number
    products_active: number
    requests_pending: number
    rides_total: number
    rides_open: number
    rides_departed: number
    members_total: number
    chain_blocks_total: number
  }
  users: {
    total: number
    new_7d: number
    tl2_plus: number
    passkeys_total: number
    api_tokens_active: number
  }
  support: {
    reports_total: number
    reports_open: number
    feedback_total: number
    feedback_open: number
    appeals_total: number
    appeals_open: number
    faqs_total: number
    faqs_site: number
    faqs_product: number
  }
}

type OverviewResponse = {
  cached: boolean
  computed_at: number
  next_refresh_at: number
  trigger_source: string
  cooldown_remaining_ms?: number
  data: AdminOverviewStats
}

function MetricBox({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="rounded-lg border bg-muted/20 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      {sub ? <div className="mt-0.5 text-[11px] text-muted-foreground">{sub}</div> : null}
    </div>
  )
}

/**
 * 管理员全量数据总览面板：
 * 默认每 24 小时自动刷新一次（直接读取数据库快照避免高频聚合压垮库），
 * 支持管理员点击右上角「手动刷新数据」立即重算。
 */
export function AdminOverviewPanel({ version }: { version: number }) {
  const [res, setRes] = useState<OverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await request<OverviewResponse>('/api/admin/stats/overview')
      setRes(r)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载全站数据总览失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load, version])

  const manualRefresh = async () => {
    setRefreshing(true)
    try {
      const r = await request<OverviewResponse>('/api/admin/stats/overview/refresh', { method: 'POST' })
      setRes(r)
      if (r.cooldown_remaining_ms) {
        toast(`刚刚刷新过，请 ${Math.ceil(r.cooldown_remaining_ms / 1000)} 秒后再手动刷新`)
      } else {
        toast.success('已手动重算并更新全站数据快照')
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '手动刷新失败')
    } finally {
      setRefreshing(false)
    }
  }

  const d = res?.data

  return (
    <div className="flex flex-col gap-5">
      {/* 顶部缓存状态与手动刷新控制条 */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Database className="size-4" />
                全站数据总览（每日缓存快照）
              </CardTitle>
              <CardDescription>
                汇总管理员可见的全部核心统计；默认每 24 小时自动刷新一次以保护数据库，如需最新实时数据可点击手动刷新。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {res ? (
                <Badge variant={res.cached ? 'secondary' : 'default'}>
                  {res.cached ? '命中每日缓存' : res.trigger_source === 'manual' ? '已手动刷新' : '刚刚生成'}
                </Badge>
              ) : null}
              <Button size="sm" onClick={manualRefresh} disabled={refreshing || loading}>
                <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                {refreshing ? '重算中…' : '手动刷新数据'}
              </Button>
            </div>
          </div>
          {res ? (
            <div className="mt-1 flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span>上次统计：{new Date(res.computed_at).toLocaleString()}</span>
              <span>下次自动刷新：{new Date(res.next_refresh_at).toLocaleString()}</span>
            </div>
          ) : null}
        </CardHeader>
      </Card>

      {loading || !d ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : (
        <>
          {/* 专项突出面板：累计没收 LDC 统计 */}
          <Card className="border-amber-500/40 bg-amber-500/5">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base text-amber-800 dark:text-amber-300">
                <ShieldAlert className="size-4" />
                累计没收 LDC 专项统计
              </CardTitle>
              <CardDescription>
                统计全站管理员已执行没收（forfeited）的接力押金与信用押金总额。
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-amber-500/30 bg-background p-3.5">
                <div className="text-xs text-muted-foreground">总共没收 LDC</div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-300">
                  {ldc(d.forfeited_ldc.total_cents)} LDC
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">累计 {d.forfeited_ldc.total_count} 笔</div>
              </div>
              <div className="rounded-lg border bg-background p-3.5">
                <div className="text-xs text-muted-foreground">接力押金没收</div>
                <div className="mt-1 text-xl font-semibold tabular-nums">
                  {ldc(d.forfeited_ldc.relay_cents)} LDC
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">{d.forfeited_ldc.relay_count} 笔</div>
              </div>
              <div className="rounded-lg border bg-background p-3.5">
                <div className="text-xs text-muted-foreground">信用押金没收</div>
                <div className="mt-1 text-xl font-semibold tabular-nums">
                  {ldc(d.forfeited_ldc.trust_cents)} LDC
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">{d.forfeited_ldc.trust_count} 笔</div>
              </div>
            </CardContent>
          </Card>

          {/* 1. 资金与 LDC 全景 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Coins className="size-4" />
                资金与 LDC 账务统计
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <MetricBox
                label="LDC 奖励已发"
                value={`${ldc(d.finance.payouts_sent_cents)} LDC`}
                sub={`${d.finance.payouts_sent_count} 笔已到账`}
              />
              <MetricBox
                label="LDC 奖励待发 / 失败"
                value={`${ldc(d.finance.payouts_pending_cents)} LDC`}
                sub={`失败 ${d.finance.payouts_failed_count} 笔`}
              />
              <MetricBox
                label="接力押金托管 / 已退"
                value={`${ldc(d.finance.relay_held_cents)} LDC`}
                sub={`累计已退 ${ldc(d.finance.relay_refunded_cents)} LDC`}
              />
              <MetricBox
                label="信用押金生效 / 已退"
                value={`${ldc(d.finance.trust_active_cents)} LDC`}
                sub={`累计已退 ${ldc(d.finance.trust_refunded_cents)} LDC`}
              />
              <MetricBox
                label="打赏与付费直购"
                value={`${ldc(d.finance.tips_paid_cents + d.finance.paid_orders_cents)} LDC`}
                sub={`打赏 ${d.finance.tips_paid_count} 笔 · 直购 ${d.finance.paid_orders_completed} 笔`}
              />
            </CardContent>
          </Card>

          {/* 2. 邀请码与号池统计 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Ticket className="size-4" />
                邀请码与产品号池统计
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricBox
                label="邀请码产品"
                value={`${d.invite_pool.products_active} / ${d.invite_pool.products_total}`}
                sub={`待审产品申请 ${d.invite_pool.product_requests_pending} 条`}
              />
              <MetricBox
                label="当前可用邀请码"
                value={d.invite_pool.codes_available}
                sub={`总数 ${d.invite_pool.codes_total} · 带有效期 ${d.invite_pool.codes_with_expiry}`}
              />
              <MetricBox
                label="已领完 / 已下架销毁"
                value={`${d.invite_pool.codes_claimed} / ${d.invite_pool.codes_withdrawn}`}
                sub={`累计领取 ${d.invite_pool.claims_total}（近7天 ${d.invite_pool.claims_7d}）`}
              />
              <MetricBox
                label="接力排队与留码"
                value={d.invite_pool.queue_waiting}
                sub={`生效留码 ${d.invite_pool.queue_offers_active} · 作废领取 ${d.invite_pool.claims_voided}`}
              />
            </CardContent>
          </Card>

          {/* 3. 拼车与协议区块链存证统计 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <CarFront className="size-4" />
                拼车池与区块链存证统计
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricBox
                label="拼车产品池"
                value={`${d.carpool.products_active} / ${d.carpool.products_total}`}
                sub={`待审产品申请 ${d.carpool.requests_pending} 条`}
              />
              <MetricBox
                label="拼车车次"
                value={d.carpool.rides_total}
                sub={`招募中 ${d.carpool.rides_open} · 已发车封链 ${d.carpool.rides_departed}`}
              />
              <MetricBox label="拼车成员总人次" value={d.carpool.members_total} sub="所有车次累计上车人数" />
              <MetricBox label="区块链协议存证区块" value={d.carpool.chain_blocks_total} sub="SHA-256 链上存证总数" />
            </CardContent>
          </Card>

          {/* 4. 用户安全 & 工单 QA */}
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="size-4" />
                  用户与安全凭证
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-3">
                <MetricBox label="注册用户总数" value={d.users.total} sub={`近 7 天新增 ${d.users.new_7d}`} />
                <MetricBox label="高信任用户（TL ≥ 2）" value={d.users.tl2_plus} sub="核心活跃社区成员" />
                <MetricBox label="Passkey 绑定数" value={d.users.passkeys_total} />
                <MetricBox label="有效 API 令牌" value={d.users.api_tokens_active} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Inbox className="size-4" />
                  工单、反馈与疑难解答
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-3">
                <MetricBox
                  label="邀请码问题报告"
                  value={d.support.reports_total}
                  sub={`待处理 ${d.support.reports_open}`}
                />
                <MetricBox
                  label="网站反馈"
                  value={d.support.feedback_total}
                  sub={`待处理 ${d.support.feedback_open}`}
                />
                <MetricBox
                  label="二次分享申诉"
                  value={d.support.appeals_total}
                  sub={`待处理 ${d.support.appeals_open}`}
                />
                <MetricBox
                  label="疑难解答 QA"
                  value={d.support.faqs_total}
                  sub={`全站 ${d.support.faqs_site} · 产品专属 ${d.support.faqs_product}`}
                />
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  )
}
