import { useCallback, useEffect, useState } from 'react'
import { CheckCheck, Clock, Mail, MessageSquareReply, RefreshCw, Search, Send } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { UserLink } from '@/components/user-profile-dialog'
import { ApiError, request } from '@/lib/api'

type OutboundChannel =
  | 'report_feedback'
  | 'appeal'
  | 'admin_dm'
  | 'order_event'
  | 'relay_notice'
  | 'system_notice'

type AdminCenterMessage = {
  id: string
  source_table: 'user_messages' | 'relay_notices'
  channel: OutboundChannel
  can_reply: boolean
  sender_username: string
  recipient_username: string
  recipient_avatar: string | null
  content: string
  created_at: number
  read_at: number | null
  reply_content: string | null
  replied_at: number | null
  reply_handled_at: number | null
}

type MessageCenterResponse = {
  summary: {
    total: number
    read: number
    unread: number
    read_rate: number
    replied: number
    pending_replies: number
  }
  total_filtered: number
  has_more: boolean
  messages: AdminCenterMessage[]
}

const CHANNEL_LABEL: Record<OutboundChannel, string> = {
  report_feedback: '问题反馈 / 工单通知',
  appeal: '申诉处理通知',
  admin_dm: '管理员私信',
  order_event: '付费直购通知',
  relay_notice: '接力押金通知',
  system_notice: '系统通知',
}

export function AdminMessageCenterPanel({ version }: { version: number }) {
  const [readStatus, setReadStatus] = useState<'all' | 'unread' | 'read' | 'replied'>('all')
  const [channel, setChannel] = useState<string>('all')
  const [keyword, setKeyword] = useState('')
  const [data, setData] = useState<MessageCenterResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [replyingId, setReplyingId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        read_status: readStatus,
        channel,
        limit: '80',
      })
      if (keyword.trim()) qs.set('q', keyword.trim())
      const r = await request<MessageCenterResponse>(`/api/admin/messages/center?${qs.toString()}`)
      setData(r)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载管理员消息中心失败')
    } finally {
      setLoading(false)
    }
  }, [readStatus, channel, keyword])

  useEffect(() => {
    load()
  }, [load, version])

  const sendReply = async (msgId: string) => {
    if (!replyText.trim()) return toast.error('请输入回复内容')
    setBusy(true)
    try {
      await request(`/api/admin/messages/${encodeURIComponent(msgId)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ content: replyText.trim() }),
      })
      toast.success('已向用户发送回复')
      setReplyingId(null)
      setReplyText('')
      await load()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '回复失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Mail className="size-4" />
                管理员消息中心（全渠道发出记录与已读回执）
              </CardTitle>
              <CardDescription>
                集中查看通过问题反馈、网站反馈、申诉处理、管理员私信、直购订单与接力系统发给用户的所有消息，实时掌握对方是否已读。
              </CardDescription>
            </div>
            <Button size="sm" variant="outline" onClick={load} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {/* 顶部汇总 KPI */}
          {data ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-lg border bg-muted/20 p-3">
                <div className="text-xs text-muted-foreground">累计发出消息</div>
                <div className="mt-1 text-xl font-semibold tabular-nums">{data.summary.total}</div>
              </div>
              <div className="rounded-lg border bg-emerald-500/10 p-3">
                <div className="text-xs text-emerald-700 dark:text-emerald-300">对方已读</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                  {data.summary.read}
                </div>
              </div>
              <div className="rounded-lg border bg-amber-500/10 p-3">
                <div className="text-xs text-amber-700 dark:text-amber-300">对方未读</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                  {data.summary.unread}
                </div>
              </div>
              <div className="rounded-lg border bg-muted/20 p-3">
                <div className="text-xs text-muted-foreground">整体已读率</div>
                <div className="mt-1 text-xl font-semibold tabular-nums">{data.summary.read_rate}%</div>
              </div>
              <div className="rounded-lg border bg-muted/20 p-3">
                <div className="text-xs text-muted-foreground">用户回复（待处理）</div>
                <div className="mt-1 text-xl font-semibold tabular-nums">
                  {data.summary.replied}
                  <span className="ml-1 text-xs font-normal text-muted-foreground">
                    （{data.summary.pending_replies}）
                  </span>
                </div>
              </div>
            </div>
          ) : null}

          {/* 筛选栏 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['all', '全部'],
                  ['unread', '对方未读'],
                  ['read', '对方已读'],
                  ['replied', '用户已回复'],
                ] as const
              ).map(([k, label]) => (
                <Button
                  key={k}
                  size="sm"
                  variant={readStatus === k ? 'default' : 'outline'}
                  onClick={() => setReadStatus(k)}
                >
                  {label}
                </Button>
              ))}
            </div>

            <select
              aria-label="按发送渠道筛选"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="h-8 rounded-md border bg-background px-2.5 text-xs"
            >
              <option value="all">全部发送渠道</option>
              <option value="report_feedback">问题反馈 / 工单通知</option>
              <option value="appeal">申诉处理通知</option>
              <option value="admin_dm">管理员私信</option>
              <option value="order_event">付费直购通知</option>
              <option value="relay_notice">接力押金通知</option>
              <option value="system_notice">系统通知</option>
            </select>

            <div className="relative min-w-48 flex-1">
              <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索接收用户、发送人或消息内容…"
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>

          {/* 消息列表 */}
          {loading ? (
            <div className="flex flex-col gap-2.5">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : !data?.messages.length ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              当前筛选条件下暂无发出消息记录。
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {data.messages.map((m) => (
                <div key={m.id} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="secondary">{CHANNEL_LABEL[m.channel] ?? m.channel}</Badge>
                      <span className="text-muted-foreground">发给：</span>
                      <UserLink username={m.recipient_username} />
                      <span className="text-muted-foreground">· 发送人：{m.sender_username}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {m.read_at ? (
                        <Badge className="bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/15 dark:text-emerald-300">
                          <CheckCheck className="mr-1 size-3" />
                          对方已读 · {new Date(m.read_at).toLocaleString()}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">
                          <Clock className="mr-1 size-3" />
                          对方未读
                        </Badge>
                      )}
                      <span className="text-muted-foreground">{new Date(m.created_at).toLocaleString()}</span>
                    </div>
                  </div>

                  <div className="rounded-md bg-muted/30 p-2.5 text-xs leading-relaxed whitespace-pre-wrap">
                    {m.content}
                  </div>

                  {m.reply_content ? (
                    <div className="flex flex-col gap-1.5 rounded-md border border-primary/25 bg-primary/5 p-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                        <span className="flex items-center gap-1">
                          <MessageSquareReply className="size-3.5 text-primary" />
                          用户回复（{m.replied_at ? new Date(m.replied_at).toLocaleString() : ''}）
                        </span>
                        {m.reply_handled_at ? (
                          <Badge variant="outline">已处理</Badge>
                        ) : (
                          <Badge variant="destructive">待回复</Badge>
                        )}
                      </div>
                      <div className="whitespace-pre-wrap text-foreground/90">{m.reply_content}</div>
                    </div>
                  ) : null}

                  {m.can_reply ? (
                    <div className="flex flex-col gap-2">
                      {replyingId === m.id ? (
                        <div className="flex flex-col gap-2">
                          <Textarea
                            rows={2}
                            value={replyText}
                            onChange={(e) => setReplyText(e.target.value)}
                            placeholder={`继续向 ${m.recipient_username} 发送跟进回复…`}
                            className="text-xs"
                          />
                          <div className="flex justify-end gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setReplyingId(null)
                                setReplyText('')
                              }}
                              disabled={busy}
                            >
                              取消
                            </Button>
                            <Button size="sm" onClick={() => sendReply(m.id)} disabled={busy}>
                              <Send className="size-3.5" />
                              {busy ? '发送中…' : '发送回复'}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => {
                              setReplyingId(m.id)
                              setReplyText('')
                            }}
                          >
                            <Send className="size-3" />
                            继续跟进回复
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
