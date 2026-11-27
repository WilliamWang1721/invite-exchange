import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadMore } from '@/components/load-more'
import { ApiError, timeAgo } from '@/lib/api'
import { feedbackApi, type Feedback, type FeedbackStatus } from '@/lib/feedback-api'
import { usePaged } from '@/lib/use-paged'

export function AdminFeedbackPanel({ version }: { version: number }) {
  const [status, setStatus] = useState<FeedbackStatus>('open')
  const [busy, setBusy] = useState<string | null>(null)
  const list = usePaged<Feedback>((page) => feedbackApi.list(status, page).then((r) => ({ items: r.feedback, has_more: r.has_more })), status, version)
  const resolve = async (id: string) => {
    setBusy(id)
    try {
      await feedbackApi.resolve(id)
      toast.success('已标记为已处理')
      list.reload()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '处理失败')
    } finally {
      setBusy(null)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>网站反馈</CardTitle>
        <CardDescription>用户从右上角提交的错误报告和问题建议，仅管理员可见。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex gap-2">
          {(['open', 'resolved', 'all'] as const).map((s) => <Button key={s} size="sm" variant={status === s ? 'default' : 'outline'} onClick={() => setStatus(s)}>
            {{ open: '待处理', resolved: '已处理', all: '全部' }[s]}
          </Button>)}
        </div>
        {list.items === null ? <Skeleton className="h-32" /> : !list.items.length ? <p className="py-6 text-center text-sm text-muted-foreground">还没有这类反馈。</p> : list.items.map((f) => (
          <article key={f.id} className="flex flex-col gap-2 rounded-lg border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{f.kind === 'bug' ? '错误报告' : '问题建议'}</Badge>
              <h3 className="min-w-0 break-words font-medium">{f.title}</h3>
              <Badge variant={f.status === 'open' ? 'secondary' : 'outline'}>{f.status === 'open' ? '待处理' : '已处理'}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{f.username} · {timeAgo(f.created_at)}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{f.content}</p>
            {f.status === 'open' ? <Button size="sm" variant="outline" className="self-start" disabled={busy === f.id} onClick={() => resolve(f.id)}>标记为已处理</Button> : null}
          </article>
        ))}
        {list.items ? <LoadMore shown={list.items.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>
    </Card>
  )
}
