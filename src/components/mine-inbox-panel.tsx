import { useEffect, useState } from 'react'
import { Bell, BellOff, Mail, MessageSquare, RotateCcw, Send } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { UserLink } from '@/components/user-profile-dialog'
import { ApiError, timeAgo } from '@/lib/api'
import {
  extrasApi,
  type DirectMessage,
  type NotifySettings,
  type ReshareAppeal,
  type SiteFeedback,
} from '@/lib/extras-api'
import {
  getBrowserNotifyStatus,
  isBrowserNotifyEnabled,
  requestBrowserNotifyPermission,
  sendBrowserNotify,
  setBrowserNotifyEnabled,
} from '@/lib/web-notify'

const APPEAL_STATUS: Record<string, { label: string; variant: 'outline' | 'default' | 'destructive' }> = {
  pending: { label: '待审核', variant: 'outline' },
  approved: { label: '已通过并入池', variant: 'default' },
  rejected: { label: '已驳回', variant: 'destructive' },
}

const FB_STATUS: Record<string, { label: string; variant: 'outline' | 'default' | 'destructive' }> = {
  open: { label: '待处理', variant: 'outline' },
  resolved: { label: '已解决', variant: 'default' },
  unresolved: { label: '未解决', variant: 'destructive' },
}

/** 「我的 → 消息与通知」：浏览器网页推送 + 站外轻量通知渠道 + 私信历史 + 申诉历史 + 网站反馈历史 */
export function MineInboxPanel({ version }: { version: number }) {
  const [messages, setMessages] = useState<DirectMessage[] | null>(null)
  const [appeals, setAppeals] = useState<ReshareAppeal[] | null>(null)
  const [feedback, setFeedback] = useState<SiteFeedback[] | null>(null)
  const [notify, setNotify] = useState<NotifySettings>({
    enabled: false,
    webhook_url: '',
    bark_url: '',
    tg_bot_token: '',
    tg_chat_id: '',
  })
  const [savingNotify, setSavingNotify] = useState(false)
  const [testingNotify, setTestingNotify] = useState(false)
  const [browserOn, setBrowserOn] = useState(isBrowserNotifyEnabled())
  const [browserPerm, setBrowserPerm] = useState(getBrowserNotifyStatus())
  const [replyDraft, setReplyDraft] = useState<Record<string, string>>({})
  const [replyBusy, setReplyBusy] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      extrasApi.myMessages(false).then((r) => r.messages).catch(() => [] as DirectMessage[]),
      extrasApi.myAppeals().then((r) => r.appeals).catch(() => [] as ReshareAppeal[]),
      extrasApi.myFeedback().then((r) => r.feedback).catch(() => [] as SiteFeedback[]),
      extrasApi.notifySettings().then((r) => r.settings).catch(() => null),
    ]).then(([m, a, f, n]) => {
      if (cancelled) return
      setMessages(m)
      setAppeals(a)
      setFeedback(f)
      if (n) setNotify(n)
    })
    return () => {
      cancelled = true
    }
  }, [version, reload])

  const toggleBrowserNotify = async () => {
    if (browserOn) {
      setBrowserNotifyEnabled(false)
      setBrowserOn(false)
      toast('已关闭浏览器网页推送通知')
      return
    }
    const perm = await requestBrowserNotifyPermission()
    setBrowserPerm(perm)
    if (perm === 'granted') {
      setBrowserOn(true)
      sendBrowserNotify('DO Exchange', '浏览器网页推送通知已开启！', 'ie-test')
      toast('已开启浏览器网页推送通知')
    } else if (perm === 'unsupported') {
      toast.error('当前浏览器不支持网页推送通知')
    } else {
      toast.error('浏览器拒绝了通知权限，请在浏览器地址栏设置中允许通知')
    }
  }

  const saveNotify = async () => {
    setSavingNotify(true)
    try {
      await extrasApi.saveNotifySettings(notify)
      toast('已保存站外通知渠道设置')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setSavingNotify(false)
    }
  }

  const testNotify = async () => {
    setTestingNotify(true)
    try {
      const r = await extrasApi.testNotifySettings()
      if (r.ok) {
        toast('测试通知已发送，请检查你的接收端')
      } else {
        const errs = r.results.map((x) => `${x.channel}: ${x.error ?? '失败'}`).join('；')
        toast.error(`测试发送失败：${errs}`)
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '测试发送失败')
    } finally {
      setTestingNotify(false)
    }
  }

  const sendReply = async (id: string) => {
    const text = (replyDraft[id] ?? '').trim()
    if (!text) return
    setReplyBusy(id)
    try {
      await extrasApi.replyMessage(id, text)
      toast('已发送反馈回复给管理员')
      setReplyDraft((d) => ({ ...d, [id]: '' }))
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '回复失败')
    } finally {
      setReplyBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* 1. 通知渠道设置（浏览器网页推送 + 站外轻量渠道） */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="size-4" />
            通知与推送设置
          </CardTitle>
          <CardDescription>
            收到管理员私信、申诉审核结果、网站反馈回复或码被匿名退回号池时，可通过浏览器推送或站外渠道及时提醒你。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">浏览器内网页推送通知</span>
              <span className="text-xs text-muted-foreground">
                {browserPerm === 'unsupported'
                  ? '当前浏览器不支持系统通知'
                  : browserOn
                    ? '已开启：网页在后台时也会弹出桌面系统通知'
                    : browserPerm === 'denied'
                      ? '权限已被拒绝，请在浏览器站点设置中重新允许'
                      : '点击右侧按钮授权，新消息到达时实时弹窗提醒'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {browserOn ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => sendBrowserNotify('DO Exchange · 测试通知', '浏览器网页推送通知工作正常！')}
                >
                  测试推送
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant={browserOn ? 'secondary' : 'default'}
                disabled={browserPerm === 'unsupported'}
                onClick={toggleBrowserNotify}
              >
                {browserOn ? <BellOff /> : <Bell />}
                {browserOn ? '关闭浏览器推送' : '开启浏览器推送'}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">轻量站外通知渠道（Webhook / Bark / Telegram）</span>
              <label className="flex cursor-pointer items-center gap-2 text-xs select-none">
                <input
                  type="checkbox"
                  className="size-4 rounded border"
                  checked={notify.enabled}
                  onChange={(e) => setNotify({ ...notify, enabled: e.target.checked })}
                />
                <span>启用站外推送</span>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="n-webhook">Webhook URL（POST JSON）</Label>
                <Input
                  id="n-webhook"
                  placeholder="https://your-endpoint.example.com/hook"
                  value={notify.webhook_url}
                  onChange={(e) => setNotify({ ...notify, webhook_url: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="n-bark">Bark 推送地址</Label>
                <Input
                  id="n-bark"
                  placeholder="https://api.day.app/你的Key/"
                  value={notify.bark_url}
                  onChange={(e) => setNotify({ ...notify, bark_url: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="n-tg-token">Telegram Bot Token</Label>
                <Input
                  id="n-tg-token"
                  type="password"
                  placeholder="123456:ABC-DEF..."
                  value={notify.tg_bot_token}
                  onChange={(e) => setNotify({ ...notify, tg_bot_token: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="n-tg-chat">Telegram Chat ID</Label>
                <Input
                  id="n-tg-chat"
                  placeholder="例如 123456789"
                  value={notify.tg_chat_id}
                  onChange={(e) => setNotify({ ...notify, tg_chat_id: e.target.value })}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={saveNotify} disabled={savingNotify}>
                {savingNotify ? '保存中…' : '保存通知设置'}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={testNotify} disabled={testingNotify}>
                {testingNotify ? '发送中…' : '发送测试通知'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 2. 站内消息历史 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Mail className="size-4" />
            站内消息记录
          </CardTitle>
          <CardDescription>查看管理员私信、处理结果通知与系统提醒，可随时回复管理员。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {messages === null ? (
            <Skeleton className="h-20 w-full" />
          ) : messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无站内消息。</p>
          ) : (
            messages.map((m) => (
              <div key={m.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <UserLink username={m.sender_username} avatar={m.sender_avatar} size="xs" />
                  {!m.read_at ? <Badge variant="destructive">未读</Badge> : <Badge variant="outline">已读</Badge>}
                  <span className="ml-auto">{timeAgo(m.created_at)}</span>
                </div>
                <p className="whitespace-pre-wrap text-foreground">{m.content}</p>
                {m.reply_content ? (
                  <div className="rounded bg-muted/40 p-2 text-xs text-muted-foreground">
                    我的回复：{m.reply_content}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2 pt-1">
                    <Textarea
                      maxLength={1000}
                      placeholder="回复这条消息给管理员…"
                      value={replyDraft[m.id] ?? ''}
                      onChange={(e) => setReplyDraft((d) => ({ ...d, [m.id]: e.target.value }))}
                    />
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={replyBusy === m.id || !(replyDraft[m.id] ?? '').trim()}
                        onClick={() => sendReply(m.id)}
                      >
                        <Send className="size-3.5" />
                        {replyBusy === m.id ? '发送中…' : '发送回复'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* 3. 统一工单与反馈记录（合并二次分享申诉 + 网站反馈/建议） */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="size-4" />
            我的工单与反馈记录
          </CardTitle>
          <CardDescription>统一展示你提交的所有二次分享申诉、网站问题反馈和功能建议及处理进度。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {appeals === null || feedback === null ? (
            <Skeleton className="h-20 w-full" />
          ) : appeals.length === 0 && feedback.length === 0 ? (
            <p className="text-sm text-muted-foreground">你还没有提交过申诉或网站反馈。</p>
          ) : (
            [
              ...appeals.map((a) => ({ kind: 'appeal' as const, created_at: a.created_at, item: a })),
              ...feedback.map((f) => ({ kind: 'feedback' as const, created_at: f.created_at, item: f })),
            ]
              .sort((a, b) => b.created_at - a.created_at)
              .map((entry) => {
                if (entry.kind === 'appeal') {
                  const a = entry.item
                  const st = APPEAL_STATUS[a.status] ?? { label: a.status, variant: 'outline' as const }
                  return (
                    <div key={`a-${a.id}`} className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">
                          <RotateCcw className="size-3" />
                          二次分享申诉
                        </Badge>
                        <span className="font-medium">{a.product}</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{a.code}</code>
                        <Badge variant={st.variant}>{st.label}</Badge>
                        <span className="ml-auto text-xs text-muted-foreground">{timeAgo(a.created_at)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">申诉理由：{a.reason}</p>
                      {a.admin_note ? <p className="text-xs text-foreground">管理员回复：{a.admin_note}</p> : null}
                    </div>
                  )
                }
                const f = entry.item
                const st = FB_STATUS[f.status] ?? { label: f.status, variant: 'outline' as const }
                return (
                  <div key={`f-${f.id}`} className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">网站反馈</Badge>
                      <Badge variant={st.variant}>{st.label}</Badge>
                      <span className="ml-auto text-xs text-muted-foreground">{timeAgo(f.created_at)}</span>
                    </div>
                    <p className="whitespace-pre-wrap text-foreground">{f.content}</p>
                    {f.admin_note ? <p className="text-xs text-muted-foreground">管理员回复：{f.admin_note}</p> : null}
                  </div>
                )
              })
          )}
        </CardContent>
      </Card>
    </div>
  )
}
