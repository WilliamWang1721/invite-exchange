import { useEffect, useState } from 'react'
import { AlertTriangle, Check, MessageSquare, RotateCcw, ShieldAlert, X } from 'lucide-react'
import { toast } from 'sonner'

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
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { UserLink } from '@/components/user-profile-dialog'
import { api, ApiError, ldc, timeAgo, type Report, type RelayAlert } from '@/lib/api'
import { extrasApi, type DirectMessage, type ReshareAppeal, type SiteFeedback } from '@/lib/extras-api'

type IssueFilter = 'all' | 'reports' | 'feedback' | 'appeals' | 'replies' | 'relay'

const REPORT_CAT: Record<string, string> = {
  code_invalid: '码不可用',
  wrong_product: '想换其他码但点错了',
  unwanted: '不想要（已放回号池并扣信用分）',
  personal_reason: '因个人原因无法兑换',
  other: '其他问题',
}

const FEEDBACK_CAT: Record<string, string> = {
  bug: '问题反馈',
  suggestion: '功能建议',
  general: '其他反馈',
}

/** 统一「问题处理」中心：合并无效反馈、网站反馈、二次分享申诉、用户私信回复、接力告警 */
export function AdminIssuesPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [filter, setFilter] = useState<IssueFilter>('all')
  const [status, setStatus] = useState<'open' | 'all'>('open')
  const [loading, setLoading] = useState(true)
  const [reports, setReports] = useState<Report[]>([])
  const [feedback, setFeedback] = useState<SiteFeedback[]>([])
  const [appeals, setAppeals] = useState<ReshareAppeal[]>([])
  const [replies, setReplies] = useState<DirectMessage[]>([])
  const [relayAlerts, setRelayAlerts] = useState<RelayAlert[]>([])

  // 处理带备注并可通知用户的操作弹窗（申诉通过/驳回、网站反馈已解决/未解决、私信回复处理）
  const [actionTarget, setActionTarget] = useState<{
    kind: 'approve_appeal' | 'reject_appeal' | 'resolve_feedback' | 'unresolve_feedback' | 'handle_reply'
    id: string
    title: string
  } | null>(null)
  const [adminNote, setAdminNote] = useState('')
  const [notifyUser, setNotifyUser] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    Promise.all([
      api.admin.reports(status).then((r) => r.reports).catch(() => [] as Report[]),
      extrasApi.admin.feedback(status).then((r) => r.feedback).catch(() => [] as SiteFeedback[]),
      extrasApi.admin.appeals(status === 'open' ? 'pending' : 'all').then((r) => r.appeals).catch(() => [] as ReshareAppeal[]),
      extrasApi.admin.messages(true, status).then((r) => r.messages).catch(() => [] as DirectMessage[]),
      api.admin.relayQueue().then((r) => (status === 'open' ? r.alerts : [...r.alerts, ...r.handled])).catch(() => [] as RelayAlert[]),
    ])
      .then(([rep, fb, app, msg, rel]) => {
        if (cancelled) return
        setReports(rep)
        setFeedback(fb)
        setAppeals(app)
        setReplies(msg)
        setRelayAlerts(rel)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [version, status])

  const resolveReport = async (id: string, action: 'confirm' | 'dismiss') => {
    try {
      await api.admin.resolveReport(id, action)
      toast(action === 'confirm' ? '已确认无效并撤下邀请码' : '已驳回无效反馈')
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    }
  }

  const handleReply = async (id: string) => {
    try {
      await extrasApi.admin.handleMessageReply(id)
      toast('已标记私信回复为已处理')
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    }
  }

  const resolveRelay = async (id: string) => {
    try {
      await api.admin.resolveRelayAlert(id)
      toast('已标记接力告警为已处理')
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    }
  }

  const runAction = async () => {
    if (!actionTarget) return
    setBusy(true)
    try {
      const note = adminNote.trim() || undefined
      if (actionTarget.kind === 'approve_appeal') {
        await extrasApi.admin.approveAppeal(actionTarget.id, note, notifyUser)
        toast(notifyUser ? '已通过申诉并通知用户，邀请码已重新进入号池' : '已通过申诉，邀请码已重新进入号池')
      } else if (actionTarget.kind === 'reject_appeal') {
        await extrasApi.admin.rejectAppeal(actionTarget.id, note, notifyUser)
        toast(notifyUser ? '已驳回申诉并通知用户' : '已驳回二次分享申诉')
      } else if (actionTarget.kind === 'resolve_feedback') {
        await extrasApi.admin.resolveFeedback(actionTarget.id, { status: 'resolved', admin_note: note, notify_user: notifyUser })
        toast(notifyUser ? '已标记为已解决，并将反馈内容发给用户' : '已标记为已解决')
      } else if (actionTarget.kind === 'unresolve_feedback') {
        await extrasApi.admin.resolveFeedback(actionTarget.id, { status: 'unresolved', admin_note: note, notify_user: notifyUser })
        toast(notifyUser ? '已标记为未解决，并将说明内容发给用户' : '已标记为未解决')
      } else if (actionTarget.kind === 'handle_reply') {
        await extrasApi.admin.handleMessageReply(actionTarget.id, notifyUser ? note : undefined)
        toast(notifyUser && note ? '已标记处理并向用户发回补充私信' : '已标记私信回复为已处理')
      }
      setActionTarget(null)
      setAdminNote('')
      setNotifyUser(true)
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const totalCount = reports.length + feedback.length + appeals.length + replies.length + relayAlerts.length
  const show = (k: Exclude<IssueFilter, 'all'>) => filter === 'all' || filter === k

  return (
    <Card>
      <CardHeader>
        <CardTitle>问题处理</CardTitle>
        <CardDescription>
          统一汇总所有需要管理员处理的事项：无效反馈、网站反馈、二次分享申诉、用户私信回复与接力告警。
        </CardDescription>
        <CardAction>
          <div className="flex gap-1">
            <Button size="sm" variant={status === 'open' ? 'default' : 'outline'} onClick={() => setStatus('open')}>
              待处理
            </Button>
            <Button size="sm" variant={status === 'all' ? 'default' : 'outline'} onClick={() => setStatus('all')}>
              全部
            </Button>
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['all', '全部', totalCount],
              ['reports', '无效反馈', reports.length],
              ['feedback', '网站反馈', feedback.length],
              ['appeals', '二次分享申诉', appeals.length],
              ['replies', '私信回复', replies.length],
              ['relay', '接力告警', relayAlerts.length],
            ] as const
          ).map(([k, label, count]) => (
            <Button
              key={k}
              size="sm"
              variant={filter === k ? 'default' : 'outline'}
              onClick={() => setFilter(k)}
              className="gap-1.5"
            >
              {label}
              {count > 0 ? (
                <Badge variant={filter === k ? 'secondary' : k === 'reports' || k === 'relay' ? 'destructive' : 'outline'}>
                  {count}
                </Badge>
              ) : null}
            </Button>
          ))}
        </div>

        {loading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : totalCount === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {status === 'open' ? '当前没有待处理的问题。' : '暂无任何记录。'}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {/* 1. 无效反馈 */}
            {show('reports') &&
              reports.map((r) => (
                <div key={`rep-${r.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={!r.category || r.category === 'code_invalid' ? 'destructive' : 'outline'}>
                      <ShieldAlert className="size-3" />
                      {!r.category || r.category === 'code_invalid'
                        ? '无效反馈 · 码不可用'
                        : `问题报告 · ${REPORT_CAT[r.category] ?? r.category}`}
                    </Badge>
                    <span className="font-medium">{r.product}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{r.code}</code>
                    {r.self_return ? <Badge variant="outline">领取人退还</Badge> : null}
                    {r.held_cents > 0 ? <Badge variant="outline">暂扣 {ldc(r.held_cents)} LDC</Badge> : null}
                    {r.status !== 'open' ? (
                      <Badge variant="secondary">{r.status === 'confirmed' ? '已确认无效' : '已驳回'}</Badge>
                    ) : null}
                    <span className="ml-auto text-xs text-muted-foreground">{timeAgo(r.created_at)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      反馈人：<UserLink username={r.reporter_username} avatar={r.reporter_avatar} size="xs" />
                    </span>
                    <span className="inline-flex items-center gap-1">
                      分享者：<UserLink username={r.sharer_username} avatar={r.sharer_avatar} size="xs" />
                    </span>
                  </div>
                  {r.reason ? <p className="text-foreground">反馈说明：{r.reason}</p> : null}
                  {r.status === 'open' ? (
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <Button size="sm" variant="outline" onClick={() => resolveReport(r.id, 'dismiss')}>
                        码没问题（驳回）
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => resolveReport(r.id, 'confirm')}>
                        确认无效
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}

            {/* 2. 二次分享申诉 */}
            {show('appeals') &&
              appeals.map((a) => (
                <div key={`app-${a.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      <RotateCcw className="size-3" />
                      二次分享申诉
                    </Badge>
                    <span className="font-medium">{a.product}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{a.code}</code>
                    {a.mode === 'multi' ? <Badge variant="secondary">{a.uses} 次</Badge> : null}
                    {a.status !== 'pending' ? (
                      <Badge variant={a.status === 'approved' ? 'default' : 'destructive'}>
                        {a.status === 'approved' ? '已通过并入池' : '已驳回'}
                      </Badge>
                    ) : null}
                    <span className="ml-auto text-xs text-muted-foreground">{timeAgo(a.created_at)}</span>
                  </div>
                  {a.username ? (
                    <div className="flex items-center gap-1 text-xs text-muted-foreground">
                      申诉人：<UserLink username={a.username} avatar={a.avatar_url} size="xs" />
                    </div>
                  ) : null}
                  <p className="whitespace-pre-wrap text-foreground">申诉理由：{a.reason}</p>
                  {a.admin_note ? <p className="text-xs text-muted-foreground">管理员备注：{a.admin_note}</p> : null}
                  {a.status === 'pending' ? (
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setActionTarget({ kind: 'reject_appeal', id: a.id, title: `驳回 ${a.product} 的二次分享申诉` })
                          setAdminNote('')
                        }}
                      >
                        <X className="size-3.5" />
                        驳回
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          setActionTarget({ kind: 'approve_appeal', id: a.id, title: `允许 ${a.product} 的码再次进入号池` })
                          setAdminNote('')
                        }}
                      >
                        <Check className="size-3.5" />
                        允许再次进入号池
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}

            {/* 3. 网站反馈 */}
            {show('feedback') &&
              feedback.map((f) => (
                <div key={`fb-${f.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">
                      <MessageSquare className="size-3" />
                      网站反馈
                    </Badge>
                    <Badge variant="outline">{FEEDBACK_CAT[f.category] ?? f.category}</Badge>
                    {f.status === 'resolved' ? <Badge variant="default">已解决</Badge> : null}
                    {f.status === 'unresolved' ? <Badge variant="destructive">未解决</Badge> : null}
                    <span className="ml-auto text-xs text-muted-foreground">{timeAgo(f.created_at)}</span>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    提交人：<UserLink username={f.username} avatar={f.avatar_url} size="xs" />
                  </div>
                  <p className="whitespace-pre-wrap text-foreground">{f.content}</p>
                  {f.admin_note ? <p className="text-xs text-muted-foreground">管理员回复：{f.admin_note}</p> : null}
                  {f.status !== 'resolved' ? (
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setActionTarget({ kind: 'unresolve_feedback', id: f.id, title: '标记网站反馈为未解决并回复用户' })
                          setAdminNote(f.admin_note ?? '')
                          setNotifyUser(true)
                        }}
                      >
                        <X className="size-3.5" />
                        标记未解决
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          setActionTarget({ kind: 'resolve_feedback', id: f.id, title: '标记网站反馈为已解决并回复用户' })
                          setAdminNote(f.admin_note ?? '')
                          setNotifyUser(true)
                        }}
                      >
                        <Check className="size-3.5" />
                        标记已解决
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}

            {/* 4. 用户私信回复 */}
            {show('replies') &&
              replies.map((m) => (
                <div key={`msg-${m.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">私信回复</Badge>
                    {m.reply_handled_at ? <Badge variant="secondary">已处理</Badge> : null}
                    <span className="ml-auto text-xs text-muted-foreground">
                      {timeAgo(m.replied_at ?? m.created_at)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {m.recipient_username ? (
                      <span className="inline-flex items-center gap-1">
                        回复用户：<UserLink username={m.recipient_username} avatar={m.recipient_avatar} size="xs" />
                      </span>
                    ) : null}
                    <span className="inline-flex items-center gap-1">
                      原发送管理员：<UserLink username={m.sender_username} avatar={m.sender_avatar} size="xs" />
                    </span>
                  </div>
                  <div className="rounded bg-muted/40 p-2 text-xs text-muted-foreground">原私信：{m.content}</div>
                  <p className="whitespace-pre-wrap text-foreground">用户回复：{m.reply_content}</p>
                  {!m.reply_handled_at ? (
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleReply(m.id)}
                      >
                        仅标记已处理
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          setActionTarget({ kind: 'handle_reply', id: m.id, title: '处理并向用户发回补充信息' })
                          setAdminNote('')
                          setNotifyUser(true)
                        }}
                      >
                        <Check className="size-3.5" />
                        回复并标记已处理
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}

            {/* 5. 接力告警 */}
            {show('relay') &&
              relayAlerts.map((a) => (
                <div key={`rel-${a.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="destructive">
                      <AlertTriangle className="size-3" />
                      接力告警
                    </Badge>
                    {a.product ? <span className="font-medium">{a.product}</span> : null}
                    <Badge variant="outline">{a.kind}</Badge>
                    {a.resolved_at ? <Badge variant="secondary">已处理</Badge> : null}
                    <span className="ml-auto text-xs text-muted-foreground">{timeAgo(a.created_at)}</span>
                  </div>
                  <p className="text-foreground">{a.detail}</p>
                  {!a.resolved_at ? (
                    <div className="flex justify-end pt-1">
                      <Button size="sm" variant="outline" onClick={() => resolveRelay(a.id)}>
                        <Check className="size-3.5" />
                        标记已处理
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
          </div>
        )}
      </CardContent>

      <Dialog open={!!actionTarget} onOpenChange={(o) => !o && !busy && setActionTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{actionTarget?.title}</DialogTitle>
            <DialogDescription>
              填写解决内容或处理说明；勾选通知后，系统会通过站内私信弹窗推送给该用户。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Textarea
              maxLength={500}
              placeholder="填写要反馈给用户的解决内容、进展或原因说明（可选）"
              value={adminNote}
              onChange={(e) => setAdminNote(e.target.value)}
            />
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
              <input
                type="checkbox"
                className="size-4 rounded border"
                checked={notifyUser}
                onChange={(e) => setNotifyUser(e.target.checked)}
              />
              <span>同时通过站内私信向用户发送处理结果与说明（对方登录时弹窗可见）</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionTarget(null)} disabled={busy}>
              取消
            </Button>
            <Button onClick={runAction} disabled={busy}>
              {busy ? '处理中…' : '确认并提交'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
