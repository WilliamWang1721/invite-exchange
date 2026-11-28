import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { LoadMore } from '@/components/load-more'
import { ApiError, DEPOSIT_STATUS, ldc, timeAgo, type DepositStatus } from '@/lib/api'
import { APPEAL_KIND_LABEL, APPEAL_STATUS_LABEL, appealsApi, type AdminAppeal } from '@/lib/appeals-api'
import { usePaged } from '@/lib/use-paged'

type Filter = 'open' | 'handled' | 'all'

function AppealItem({ a, onDone }: { a: AdminAppeal; onDone: () => void }) {
  const [resolution, setResolution] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const open = a.status === 'open' || a.status === 'handling'
  const act = async (action: 'approve' | 'reject', refund: boolean) => {
    const key = `${action}${refund ? '-refund' : ''}`
    if (refund && !window.confirm(`确定把 ${a.username} 的押金 ${ldc(a.amount_cents)} LDC 原路退回吗？会马上调用 LDC 退款。`)) return
    setBusy(key)
    try {
      const r = await appealsApi.resolve(a.id, { action, resolution: resolution.trim(), refund })
      toast.success(action === 'reject' ? '已驳回，截图已删除' : r.refunded ? '已通过并退回押金，截图已删除' : '已通过，截图已删除')
      onDone()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '处理失败')
      onDone()
    } finally {
      setBusy(null)
    }
  }
  return (
    <article className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={open ? 'secondary' : 'outline'}>{APPEAL_STATUS_LABEL[a.status]}</Badge>
        <span className="font-medium">{APPEAL_KIND_LABEL[a.kind]}</span>
        <span className="text-xs text-muted-foreground">
          {a.username}（LINUX DO {a.linuxdo_id}）· {timeAgo(a.created_at)}
        </span>
      </div>
      {a.deposit_id ? (
        <p className="text-sm">
          押金：{a.product} · {ldc(a.amount_cents)} LDC · 现在
          {a.deposit_status ? DEPOSIT_STATUS[a.deposit_status as DepositStatus] ?? a.deposit_status : '未知'}
          {a.trade_no ? ` · LDC 单号 ${a.trade_no}` : ''}
          {a.paid_at ? ` · ${timeAgo(a.paid_at)}付的` : ''}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">没有关联押金</p>
      )}
      <p className="whitespace-pre-wrap break-words text-sm">{a.content}</p>
      {a.image_ids.length ? (
        <div className="flex flex-wrap gap-2">
          {a.image_ids.map((img, i) => (
            <a key={img} href={appealsApi.imageUrl(a.id, img)} target="_blank" rel="noreferrer" className="block">
              <img
                src={appealsApi.imageUrl(a.id, img)}
                alt={`截图 ${i + 1}`}
                className="h-32 max-w-48 rounded-md border object-contain"
              />
            </a>
          ))}
        </div>
      ) : a.image_count ? (
        <p className="text-xs text-muted-foreground">附了 {a.image_count} 张截图，处理完已删除</p>
      ) : null}
      {a.refund_error ? <p className="text-sm text-destructive">上次退押金没成功：{a.refund_error}</p> : null}
      {open ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`res-${a.id}`}>处理说明（用户会看到）</Label>
          <Textarea
            id={`res-${a.id}`}
            rows={2}
            maxLength={500}
            value={resolution}
            onChange={(e) => setResolution(e.target.value)}
            placeholder="比如：确认是接力断了，押金已原路退回 / 截图里看不出问题，请补充说明"
          />
          <div className="flex flex-wrap gap-2">
            {a.deposit_id ? (
              <Button size="sm" disabled={!!busy || resolution.trim().length < 2} onClick={() => act('approve', true)}>
                {busy === 'approve-refund' ? '退款中…' : '通过并退押金'}
              </Button>
            ) : null}
            <Button size="sm" variant="outline" disabled={!!busy || resolution.trim().length < 2} onClick={() => act('approve', false)}>
              通过（不退押金）
            </Button>
            <Button size="sm" variant="outline" disabled={!!busy || resolution.trim().length < 2} onClick={() => act('reject', false)}>
              驳回
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">处理后截图会立刻删除。退押金按原单原额原路退回，只退一次。</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {a.handled_by ? `${a.handled_by} ` : ''}
          {a.handled_at ? `${timeAgo(a.handled_at)}处理` : ''}
          {a.refunded ? '，已退押金' : ''}
          {a.resolution ? `：${a.resolution}` : ''}
        </p>
      )}
    </article>
  )
}

export function AdminAppealsPanel({ version }: { version: number }) {
  const [status, setStatus] = useState<Filter>('open')
  const list = usePaged<AdminAppeal>(
    (page) => appealsApi.list(status, page).then((r) => ({ items: r.appeals, has_more: r.has_more })),
    status,
    version,
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>申诉</CardTitle>
        <CardDescription>用户附截图提交的申诉。核实后通过（可原路退押金）或驳回；处理完截图立刻删除。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex gap-2">
          {(['open', 'handled', 'all'] as const).map((s) => (
            <Button key={s} size="sm" variant={status === s ? 'default' : 'outline'} onClick={() => setStatus(s)}>
              {{ open: '待处理', handled: '已处理', all: '全部' }[s]}
            </Button>
          ))}
        </div>
        {list.items === null ? (
          <Skeleton className="h-32" />
        ) : !list.items.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">没有这类申诉。</p>
        ) : (
          list.items.map((a) => <AppealItem key={a.id} a={a} onDone={list.reload} />)
        )}
        {list.items ? <LoadMore shown={list.items.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>
    </Card>
  )
}
