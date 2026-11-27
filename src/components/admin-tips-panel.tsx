import { useState } from 'react'
import { RotateCw } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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
  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-6">
        {avatar ? <AvatarImage src={avatar} /> : null}
        <AvatarFallback className="text-xs">{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="text-sm">{name}</span>
    </div>
  )
}

// 管理员：感谢打赏。打赏服务商的直接进站长商户；打赏贡献者的付款后自动转给分享者，转交失败的可以在这里重试。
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
            打赏贡献者的 LDC 先付到站长商户，付款成功后自动原样转给分享者；转交失败会自动重试几次，也可以手动重试。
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
                        <Badge variant={STATUS[t.status].variant}>{t.target === 'platform' && t.status === 'paid' ? '已收到' : STATUS[t.status].label}</Badge>
                        {t.status === 'forward_failed' && t.error ? (
                          <span className="max-w-56 text-xs text-muted-foreground">{t.error}（已试 {t.attempts} 次）</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{timeAgo(t.paid_at ?? t.created_at)}</TableCell>
                    <TableCell className="text-right">
                      {t.target === 'sharer' && (t.status === 'forward_failed' || t.status === 'paid') ? (
                        <Button size="sm" variant="outline" disabled={busy === t.id} onClick={() => retry(t.id)}>
                          <RotateCw />
                          {t.status === 'paid' ? '立即转交' : '重试'}
                        </Button>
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
