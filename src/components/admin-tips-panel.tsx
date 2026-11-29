import { useState } from 'react'
import { RotateCw } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { UserLink } from '@/components/user-profile-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import { ApiError, ldc, timeAgo } from '@/lib/api'
import { LoadMore } from '@/components/load-more'
import { usePaged } from '@/lib/use-paged'
import { communityApi, type AdminTip, type AdminTipSummary, type TipStatus } from '@/lib/community-api'

const STATUS: Record<TipStatus, { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }> = {
  pending: { label: '未付款', variant: 'outline' },
  paid: { label: '已付', variant: 'secondary' },
  forwarding: { label: '正在转交', variant: 'secondary' },
  forwarded: { label: '已转给贡献者', variant: 'default' },
  forward_failed: { label: '转交失败', variant: 'destructive' },
}

function Who({ name, avatar }: { name: string; avatar: string | null }) {
  return <UserLink username={name} avatar={avatar} size="sm" />
}

// 管理员：服务商打赏和历史中转打赏；贡献者的新直付打赏不经过本站。
export function AdminTipsPanel({ version }: { version: number }) {
  const [summary, setSummary] = useState<AdminTipSummary | null>(null)
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // 统计只跟着第一页来，翻页不重复算
  const list = usePaged<AdminTip>(
    (page) =>
      communityApi.adminTips(page).then((r) => {
        if (r.summary) setSummary(r.summary)
        setConfigured(r.configured)
        return { items: r.tips, has_more: r.has_more }
      }),
    '',
    version,
  )
  const tips = list.items

  const retry = async (id: string) => {
    setBusy(id)
    try {
      const r = await communityApi.adminRetryTip(id)
      if (r.status === 'forwarded') toast('已转给贡献者')
      else toast.error(r.error ?? '还是没转成功')
      list.reload()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '重试失败')
    } finally {
      setBusy(null)
    }
  }

  const closeOrder = async (id: string) => {
    setBusy(id)
    try {
      await communityApi.adminCloseTip(id)
      toast('已关闭此打赏订单，系统将不再继续尝试')
      list.reload()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '关闭失败')
    } finally {
      setBusy(null)
    }
  }

  const s = summary
  return (
    <div className="flex flex-col gap-4">
      {configured === false ? (
        <Alert>
          <AlertTitle>还没接上 LINUX DO Credit</AlertTitle>
          <AlertDescription>在「凭证」里填好 LDC 商户的 Client ID 和 Secret 后，用户才能打赏。</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>打赏服务商</CardDescription>
            <CardTitle className="tabular-nums">{ldc(s?.platform_cents)} LDC</CardTitle>
            <CardDescription>{s?.platform_count ?? 0} 笔</CardDescription>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>已转给贡献者</CardDescription>
            <CardTitle className="tabular-nums">{ldc(s?.forwarded_cents)} LDC</CardTitle>
            <CardDescription>{s?.forwarded_count ?? 0} 笔</CardDescription>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>待转给贡献者</CardDescription>
            <CardTitle className="tabular-nums">{ldc(s?.owed_cents)} LDC</CardTitle>
            <CardDescription>{s?.failed_count ? `其中 ${s.failed_count} 笔转交失败` : '没有失败的'}</CardDescription>
          </CardHeader>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>最近的打赏</CardTitle>
          <CardDescription>
            贡献者的新打赏直接付到其 LDC 账户，不在此记账。这里保留服务商打赏和历史中转订单；历史转交失败仍会自动重试，也可手动重试。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!tips?.length ? (
            <p className="py-6 text-center text-sm text-muted-foreground">还没有人打赏</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>谁打赏</TableHead>
                  <TableHead>给谁</TableHead>
                  <TableHead>金额</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>时间</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {tips.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>
                      <Who name={t.from_username} avatar={t.from_avatar} />
                    </TableCell>
                    <TableCell>
                      {t.target === 'platform' ? (
                        <span className="text-sm">服务商</span>
                      ) : (
                        <div className="flex flex-col gap-0.5">
                          <Who name={t.to_username ?? '?'} avatar={t.to_avatar} />
                          {t.product ? <span className="text-xs text-muted-foreground">{t.product}</span> : null}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">{ldc(t.amount_cents)} LDC</TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-0.5">
                        <Badge variant={t.closed_at ? 'secondary' : STATUS[t.status].variant}>
                          {t.closed_at ? '已关闭（不再尝试）' : t.target === 'platform' && t.status === 'paid' ? '已收到' : STATUS[t.status].label}
                        </Badge>
                        {t.error ? (
                          <span className="max-w-56 text-xs text-muted-foreground">{t.error}{t.closed_at ? '' : `（已试 ${t.attempts} 次）`}</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{timeAgo(t.paid_at ?? t.created_at)}</TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {!t.closed_at && t.target === 'sharer' && (t.status === 'forward_failed' || t.status === 'paid') ? (
                        <div className="flex justify-end gap-1.5">
                          <Button size="sm" variant="outline" disabled={busy === t.id} onClick={() => retry(t.id)}>
                            <RotateCw />
                            {t.status === 'paid' ? '立即转交' : '重试'}
                          </Button>
                          <Button
                            size="sm"
                            variant={t.error && /(不存在|已完成)/.test(t.error) ? 'destructive' : 'ghost'}
                            disabled={busy === t.id}
                            onClick={() => closeOrder(t.id)}
                          >
                            关闭此订单
                          </Button>
                        </div>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {tips ? <LoadMore shown={tips.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
        </CardContent>
      </Card>
    </div>
  )
}
