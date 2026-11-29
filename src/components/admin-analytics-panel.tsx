import { useEffect, useMemo, useState } from 'react'
import { Activity, CalendarDays, Clock, Flame, PauseCircle, Users } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { timeAgo } from '@/lib/api'
import { extrasApi, type ExchangeAnalytics, type ExchangeHalfDaySlot } from '@/lib/extras-api'

const DAY_OPTIONS = [14, 30, 60, 90] as const

const halfLabel = (h: 'AM' | 'PM') => (h === 'AM' ? '上午 (00:00–12:00)' : '下午 (12:00–24:00)')
const halfShort = (h: 'AM' | 'PM') => (h === 'AM' ? '上午' : '下午')

function heatClass(total: number, maxTotal: number) {
  if (total <= 0) return 'bg-muted/70 border-border/60'
  const ratio = maxTotal > 0 ? total / maxTotal : 0
  if (ratio <= 0.25) return 'bg-emerald-200 border-emerald-300 dark:bg-emerald-950 dark:border-emerald-800'
  if (ratio <= 0.5) return 'bg-emerald-400 border-emerald-500 dark:bg-emerald-800 dark:border-emerald-700'
  if (ratio <= 0.75) return 'bg-emerald-500 border-emerald-600 dark:bg-emerald-600 dark:border-emerald-500'
  return 'bg-emerald-700 border-emerald-800 dark:bg-emerald-400 dark:border-emerald-300'
}

/** 管理员数据看板：半天粒度广场交换热力图 + 产品/全站活跃与空窗期时间轴 */
export function AdminAnalyticsPanel({ version }: { version: number }) {
  const [days, setDays] = useState<number>(30)
  const [productKey, setProductKey] = useState<string>('')
  const [data, setData] = useState<ExchangeAnalytics | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeSlot, setActiveSlot] = useState<ExchangeHalfDaySlot | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    // 浏览器本地时区偏移（分钟，东八区为 +480）
    const tzOffset = -new Date().getTimezoneOffset()
    extrasApi.admin
      .exchangeAnalytics({ days, product_key: productKey || undefined, tz_offset: tzOffset })
      .then((r) => {
        if (!cancelled) {
          setData(r)
          setActiveSlot(null)
        }
      })
      .catch(() => {
        if (!cancelled) setData(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [days, productKey, version])

  const { dayColumns, maxTotal } = useMemo(() => {
    if (!data) return { dayColumns: [] as { date: string; am: ExchangeHalfDaySlot; pm: ExchangeHalfDaySlot }[], maxTotal: 0 }
    const cols: { date: string; am: ExchangeHalfDaySlot; pm: ExchangeHalfDaySlot }[] = []
    let maxT = 0
    for (let i = 0; i + 1 < data.slots.length; i += 2) {
      const am = data.slots[i]
      const pm = data.slots[i + 1]
      if (am.total > maxT) maxT = am.total
      if (pm.total > maxT) maxT = pm.total
      cols.push({ date: am.date, am, pm })
    }
    return { dayColumns: cols, maxTotal: maxT }
  }, [data])

  const selectedProductName = useMemo(() => {
    if (!productKey) return '全部产品'
    return data?.products.find((p) => p.key === productKey)?.name ?? productKey
  }, [data, productKey])

  return (
    <div className="flex flex-col gap-5">
      {/* 顶部筛选栏 */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Activity className="size-4" />
                广场交换热力图与活跃时间轴
              </CardTitle>
              <CardDescription>
                以半天（上午 / 下午）为单位统计广场邀请码分享与领取活跃度，快速识别高峰时段与无人交换空窗期。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="选择产品"
                value={productKey}
                onChange={(e) => setProductKey(e.target.value)}
                className="h-8 rounded-md border bg-background px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">全部产品（广场总览）</option>
                {(data?.products ?? []).map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name}
                    {p.active ? '' : '（已下架）'}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1">
                {DAY_OPTIONS.map((d) => (
                  <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} onClick={() => setDays(d)}>
                    近 {d} 天
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-5">
          {loading ? (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
              </div>
              <Skeleton className="h-36 w-full" />
              <Skeleton className="h-44 w-full" />
            </div>
          ) : !data ? (
            <p className="py-8 text-center text-sm text-muted-foreground">暂时无法加载交换统计数据。</p>
          ) : (
            <>
              {/* 4 个核心指标 */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Flame className="size-3.5 text-emerald-600" />
                    累计交换（{selectedProductName}）
                  </div>
                  <div className="mt-1 text-2xl font-semibold tabular-nums">{data.summary.total_exchanges}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    分享 {data.summary.total_shares} · 领取 {data.summary.total_claims}
                  </div>
                </div>

                <div className="rounded-lg border p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Users className="size-3.5 text-blue-600" />
                    去重参与人数
                  </div>
                  <div className="mt-1 text-2xl font-semibold tabular-nums">{data.summary.unique_users}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">近 {data.days} 天有分享或领取行为</div>
                </div>

                <div className="rounded-lg border p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CalendarDays className="size-3.5 text-amber-600" />
                    活跃半天占比
                  </div>
                  <div className="mt-1 text-2xl font-semibold tabular-nums">{data.summary.active_ratio}%</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {data.summary.active_half_days} / {data.summary.total_half_days} 个半天有交换
                  </div>
                </div>

                <div className="rounded-lg border p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock className="size-3.5 text-rose-600" />
                    最长无人空窗
                  </div>
                  <div className="mt-1 text-2xl font-semibold tabular-nums">
                    {(data.summary.longest_idle_half_days / 2).toFixed(1)} 天
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    最近交换：{data.summary.last_exchange_at ? timeAgo(data.summary.last_exchange_at) : '尚无记录'}
                  </div>
                </div>
              </div>

              {/* 模块 1：半天粒度热力图 */}
              <div className="flex flex-col gap-2.5 rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">广场半天交换热力图</h3>
                    <p className="text-xs text-muted-foreground">
                      每一列代表一天，上下两格分别为「上午」和「下午」；颜色越深代表该半天交换越活跃，灰色代表无人交换。
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>无人</span>
                    <span className="size-3 rounded-[3px] border bg-muted/70" />
                    <span className="size-3 rounded-[3px] border bg-emerald-200 dark:bg-emerald-950" />
                    <span className="size-3 rounded-[3px] border bg-emerald-400 dark:bg-emerald-800" />
                    <span className="size-3 rounded-[3px] border bg-emerald-500 dark:bg-emerald-600" />
                    <span className="size-3 rounded-[3px] border bg-emerald-700 dark:bg-emerald-400" />
                    <span>高峰</span>
                  </div>
                </div>

                <div className="overflow-x-auto pb-1">
                  <div className="inline-flex min-w-full flex-col gap-1.5">
                    {/* 日期刻度行 */}
                    <div className="flex items-center gap-1 pl-12">
                      {dayColumns.map((col, idx) => {
                        const step = days <= 14 ? 2 : days <= 30 ? 5 : 10
                        const showLabel = idx === 0 || idx === dayColumns.length - 1 || idx % step === 0
                        return (
                          <div key={col.date} className="w-5 shrink-0 text-center text-[10px] text-muted-foreground">
                            {showLabel ? col.date.slice(5) : ''}
                          </div>
                        )
                      })}
                    </div>
                    {/* 上午行 */}
                    <div className="flex items-center gap-1">
                      <span className="w-11 shrink-0 text-right pr-1 text-[11px] text-muted-foreground">上午</span>
                      {dayColumns.map((col) => (
                        <button
                          key={`${col.date}-AM`}
                          type="button"
                          onMouseEnter={() => setActiveSlot(col.am)}
                          onClick={() => setActiveSlot(col.am)}
                          title={`${col.date} 上午：共 ${col.am.total} 次（分享 ${col.am.shares}，领取 ${col.am.claims}，${col.am.active_users} 人参与）`}
                          className={`h-5 w-5 shrink-0 rounded-[4px] border transition-transform hover:scale-110 ${heatClass(col.am.total, maxTotal)} ${
                            activeSlot?.start_ms === col.am.start_ms ? 'ring-2 ring-primary ring-offset-1' : ''
                          }`}
                        />
                      ))}
                    </div>
                    {/* 下午行 */}
                    <div className="flex items-center gap-1">
                      <span className="w-11 shrink-0 text-right pr-1 text-[11px] text-muted-foreground">下午</span>
                      {dayColumns.map((col) => (
                        <button
                          key={`${col.date}-PM`}
                          type="button"
                          onMouseEnter={() => setActiveSlot(col.pm)}
                          onClick={() => setActiveSlot(col.pm)}
                          title={`${col.date} 下午：共 ${col.pm.total} 次（分享 ${col.pm.shares}，领取 ${col.pm.claims}，${col.pm.active_users} 人参与）`}
                          className={`h-5 w-5 shrink-0 rounded-[4px] border transition-transform hover:scale-110 ${heatClass(col.pm.total, maxTotal)} ${
                            activeSlot?.start_ms === col.pm.start_ms ? 'ring-2 ring-primary ring-offset-1' : ''
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* 选中/悬停半天详情条 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs">
                  {activeSlot ? (
                    <>
                      <span className="font-medium">
                        {activeSlot.date} {halfLabel(activeSlot.half)}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={activeSlot.total > 0 ? 'default' : 'secondary'}>
                          {activeSlot.total > 0 ? `共 ${activeSlot.total} 次交换` : '该半天无人交换'}
                        </Badge>
                        <span>分享 {activeSlot.shares}</span>
                        <span>领取 {activeSlot.claims}</span>
                        <span>活跃人数 {activeSlot.active_users} 人</span>
                      </div>
                    </>
                  ) : (
                    <span className="text-muted-foreground">悬停或点击上方任意半天方块 / 下方时间轴柱条查看该时段明细。</span>
                  )}
                </div>
              </div>

              {/* 模块 2：产品/全站交换活跃时间轴 + 无人交换空窗期 */}
              <div className="flex flex-col gap-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">交换活跃时间轴（{selectedProductName}）</h3>
                    <p className="text-xs text-muted-foreground">
                      按时间顺序直观呈现每个半天的分享量（蓝）、领取量（绿）以及中间无人交换的静默空窗期（浅灰底条）。
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <span className="size-2.5 rounded-sm bg-blue-500" />
                      分享
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="size-2.5 rounded-sm bg-emerald-500" />
                      领取
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="size-2.5 rounded-sm border border-dashed border-muted-foreground/50 bg-muted" />
                      无人交换
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto pb-1">
                  <div className="flex h-36 min-w-full items-end gap-[2px] border-b pb-1">
                    {data.slots.map((slot) => {
                      const pct = maxTotal > 0 ? Math.max(slot.total > 0 ? 10 : 0, Math.round((slot.total / maxTotal) * 100)) : 0
                      const sharePct = slot.total > 0 ? Math.round((slot.shares / slot.total) * pct) : 0
                      const claimPct = Math.max(0, pct - sharePct)
                      const isSel = activeSlot?.start_ms === slot.start_ms
                      return (
                        <button
                          key={`${slot.date}-${slot.half}`}
                          type="button"
                          onMouseEnter={() => setActiveSlot(slot)}
                          onClick={() => setActiveSlot(slot)}
                          title={`${slot.date} ${halfShort(slot.half)}：分享 ${slot.shares} / 领取 ${slot.claims}（${slot.active_users} 人）`}
                          className={`group relative flex h-full min-w-[6px] flex-1 flex-col justify-end rounded-t-sm transition-colors ${
                            isSel ? 'bg-primary/15' : 'hover:bg-muted/60'
                          }`}
                        >
                          {slot.total === 0 ? (
                            <div className="h-1.5 w-full rounded-t-sm border-t border-dashed border-muted-foreground/35 bg-muted/60" />
                          ) : (
                            <div className="flex w-full flex-col justify-end" style={{ height: `${pct}%` }}>
                              {sharePct > 0 ? (
                                <div className="w-full rounded-t-[2px] bg-blue-500/85" style={{ height: `${Math.max(15, (sharePct / pct) * 100)}%` }} />
                              ) : null}
                              {claimPct > 0 ? (
                                <div className="w-full bg-emerald-500/90" style={{ height: `${Math.max(15, (claimPct / pct) * 100)}%` }} />
                              ) : null}
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
                    <span>{data.slots[0]?.date} 上午</span>
                    <span>{data.slots[Math.floor(data.slots.length / 2)]?.date}</span>
                    <span>{data.slots[data.slots.length - 1]?.date} 下午</span>
                  </div>
                </div>

                {/* 无人交换空窗期摘要 */}
                <div className="flex flex-col gap-2 pt-1">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <PauseCircle className="size-3.5" />
                    连续无人交换空窗期（≥ 1 天）
                  </div>
                  {data.gaps.length === 0 ? (
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">
                      所选周期内「{selectedProductName}」持续有人交换，未出现连续超过 1 天的无人交换空窗。
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {data.gaps.map((g, idx) => (
                        <Badge key={`${g.start_date}-${g.start_half}-${idx}`} variant="outline" className="gap-1.5 font-normal">
                          <span>
                            {g.start_date} {halfShort(g.start_half)} → {g.end_date} {halfShort(g.end_half)}
                          </span>
                          <span className="text-muted-foreground">（空窗 {(g.half_days / 2).toFixed(1)} 天）</span>
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
