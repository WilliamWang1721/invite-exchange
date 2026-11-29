import { useCallback, useEffect, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, ChevronDown, ChevronUp, Coins, RefreshCw, Search, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { UserLink } from '@/components/user-profile-dialog'
import { ApiError, ldc, request } from '@/lib/api'

type LedgerCategory = 'payout' | 'relay_deposit' | 'trust_stake' | 'tip' | 'paid_order'

type LdcLedgerEntry = {
  id: string
  time: number
  category: LedgerCategory
  direction: 'in' | 'out' | 'forfeit' | 'pending'
  amount_cents: number
  status: string
  username: string
  product_name: string | null
  trade_no: string | null
  note: string
}

type LdcLedgerResponse = {
  summary: {
    in_cents: number
    out_cents: number
    forfeited_cents: number
    pending_cents: number
    total_count: number
  }
  entries: LdcLedgerEntry[]
}

const CAT_LABEL: Record<LedgerCategory, string> = {
  payout: 'LDC 奖励',
  relay_deposit: '接力押金',
  trust_stake: '信用押金',
  tip: '感谢打赏',
  paid_order: '付费直购',
}

/** 嵌入在问题看板顶部的「我的 LDC 流水信息」卡片，方便处理工单/申诉/押金纠纷时即时核对资金明细 */
export function AdminLdcLedgerCard({ version }: { version: number }) {
  const [expanded, setExpanded] = useState(false)
  const [scope, setScope] = useState<'merchant' | 'mine'>('merchant')
  const [category, setCategory] = useState<string>('all')
  const [q, setQ] = useState('')
  const [data, setData] = useState<LdcLedgerResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ scope, category, limit: '60' })
      if (q.trim()) qs.set('q', q.trim())
      const r = await request<LdcLedgerResponse>(`/api/admin/ldc/ledger?${qs.toString()}`)
      setData(r)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载 LDC 流水失败')
    } finally {
      setLoading(false)
    }
  }, [scope, category, q])

  useEffect(() => {
    load()
  }, [load, version])

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Coins className="size-4 text-amber-600" />
              我的 LDC 流水信息
            </CardTitle>
            <CardDescription>
              汇总奖励发放、接力押金、信用押金、打赏与直购流水，处理问题反馈与退款申诉时可直接核对单号与收支状态。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={scope === 'merchant' ? 'default' : 'outline'}
              onClick={() => setScope('merchant')}
            >
              商户全站流水
            </Button>
            <Button size="sm" variant={scope === 'mine' ? 'default' : 'outline'} onClick={() => setScope('mine')}>
              仅我的账号
            </Button>
            <Button size="sm" variant="outline" onClick={load} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setExpanded((v) => !v)}>
              {expanded ? (
                <>
                  收起明细
                  <ChevronUp className="size-3.5" />
                </>
              ) : (
                <>
                  展开流水明细（{data?.summary.total_count ?? 0}）
                  <ChevronDown className="size-3.5" />
                </>
              )}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {loading && !data ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : data ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-emerald-500/10 p-2.5">
              <div className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
                <ArrowDownLeft className="size-3.5" />
                入账 / 实收 LDC
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                +{ldc(data.summary.in_cents)} LDC
              </div>
            </div>
            <div className="rounded-lg border bg-rose-500/10 p-2.5">
              <div className="flex items-center gap-1 text-xs text-rose-700 dark:text-rose-300">
                <ArrowUpRight className="size-3.5" />
                支出 / 退款 LDC
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                -{ldc(data.summary.out_cents)} LDC
              </div>
            </div>
            <div className="rounded-lg border bg-amber-500/10 p-2.5">
              <div className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                <ShieldAlert className="size-3.5" />
                累计没收 LDC
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                {ldc(data.summary.forfeited_cents)} LDC
              </div>
            </div>
            <div className="rounded-lg border bg-muted/30 p-2.5">
              <div className="text-xs text-muted-foreground">待发 / 托管中 LDC</div>
              <div className="mt-1 text-lg font-semibold tabular-nums">{ldc(data.summary.pending_cents)} LDC</div>
            </div>
          </div>
        ) : null}

        {expanded ? (
          <div className="flex flex-col gap-3 border-t pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="按流水类型筛选"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="h-8 rounded-md border bg-background px-2.5 text-xs"
              >
                <option value="all">全部流水类型</option>
                <option value="payout">LDC 奖励</option>
                <option value="relay_deposit">接力押金</option>
                <option value="trust_stake">信用押金</option>
                <option value="tip">感谢打赏</option>
                <option value="paid_order">付费直购</option>
              </select>
              <div className="relative min-w-44 flex-1">
                <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="搜索用户名、产品名或 LDC 交易单号…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>

            {!data?.entries.length ? (
              <p className="py-4 text-center text-xs text-muted-foreground">当前筛选条件下暂无 LDC 流水记录。</p>
            ) : (
              <div className="flex max-h-80 flex-col gap-2 overflow-y-auto pr-1">
                {data.entries.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary">{CAT_LABEL[item.category]}</Badge>
                        <UserLink username={item.username} />
                        {item.product_name ? <span className="text-muted-foreground">· {item.product_name}</span> : null}
                        <Badge variant="outline">{item.status}</Badge>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {item.note}
                        {item.trade_no ? ` · 单号 ${item.trade_no}` : ''}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div
                        className={`font-semibold tabular-nums ${
                          item.direction === 'in'
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : item.direction === 'out'
                              ? 'text-rose-700 dark:text-rose-300'
                              : item.direction === 'forfeit'
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-muted-foreground'
                        }`}
                      >
                        {item.direction === 'in' ? '+' : item.direction === 'out' ? '-' : ''}
                        {ldc(item.amount_cents)} LDC
                      </div>
                      <div className="text-[11px] text-muted-foreground">{new Date(item.time).toLocaleString()}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
