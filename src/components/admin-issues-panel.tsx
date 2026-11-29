import { useEffect, useState } from 'react'
import { AlertTriangle, Check, CheckCheck, Clock, Mail, MessageSquare, RotateCcw, Search, Send, ShieldAlert, Undo2, X, XCircle } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { openUserProfile, UserLink } from '@/components/user-profile-dialog'
import { AdminLdcLedgerCard } from '@/components/admin-ldc-ledger-card'
import { api, ApiError, ldc, timeAgo, type AdminUser, type Report, type RelayAlert } from '@/lib/api'
import { extrasApi, type DirectMessage, type ReshareAppeal, type SiteFeedback } from '@/lib/extras-api'

type IssueFilter = 'all' | 'reports' | 'feedback' | 'appeals' | 'replies' | 'relay'
type IssueTab = 'open' | 'in_progress' | 'all'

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

const isLdcClosedHint = (text?: string | null) => Boolean(text && /(不存在|已完成)/.test(text))

/** 统一「问题处理」中心：合并无效反馈、网站反馈、二次分享/下架重诉申诉、用户私信回复、接力告警 */
export function AdminIssuesPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [filter, setFilter] = useState<IssueFilter>('all')
  const [status, setStatus] = useState<IssueTab>('open')
  const [inProgressCount, setInProgressCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [reports, setReports] = useState<Report[]>([])
  const [feedback, setFeedback] = useState<SiteFeedback[]>([])
  const [appeals, setAppeals] = useState<ReshareAppeal[]>([])
  const [replies, setReplies] = useState<DirectMessage[]>([])
  const [relayAlerts, setRelayAlerts] = useState<RelayAlert[]>([])
  const [keyword, setKeyword] = useState('')
  const [userQuery, setUserQuery] = useState('')
  const [userResults, setUserResults] = useState<AdminUser[] | null>(null)
  const [userSearching, setUserSearching] = useState(false)
  const [selected, setSelected] = useState<Record<string, 'feedback' | 'reply' | 'relay'>>({})
  const [batchBusy, setBatchBusy] = useState(false)

  const searchUsers = async () => {
    const q = userQuery.trim()
    if (!q) return
    setUserSearching(true)
    try {
      const r = await api.admin.users(q, { limit: 12, offset: 0 })
      setUserResults(r.users)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '搜索用户失败')
    } finally {
      setUserSearching(false)
    }
  }

  useEffect(() => {
    setSelected({})
  }, [filter, status, keyword])

  // 处理带备注并可通知用户的操作弹窗（申诉通过/驳回、网站反馈已解决/未解决、私信回复处理）
  const [actionTarget, setActionTarget] = useState<{
    kind: 'approve_appeal' | 'refund_terminate_relay' | 'reject_appeal' | 'resolve_feedback' | 'unresolve_feedback' | 'handle_reply'
    id: string
    title: string
  } | null>(null)
  const [adminNote, setAdminNote] = useState('')
  const [notifyUser, setNotifyUser] = useState(true)
  const [sendForumDm, setSendForumDm] = useState(true)
  const [busy, setBusy] = useState(false)

  // 无效反馈处理前的明确二次确认弹窗（清楚列出每项具体后果）
  const [reportConfirm, setReportConfirm] = useState<{ report: Report; action: 'confirm' | 'dismiss' | 'return_to_pool' } | null>(null)
  const [reportBusy, setReportBusy] = useState(false)

  // 关闭 LDC 异常订单确认弹窗（从接力告警直接关闭）
  const [closingAlert, setClosingAlert] = useState<RelayAlert | null>(null)
  const [closingBusy, setClosingBusy] = useState(false)

  // 快速向反馈人/分享者/网站反馈提交者发消息（支持站内消息 / LinuxDO 论坛私信 / 双重发送单选）
  const [contactTarget, setContactTarget] = useState<{
    username: string
    title: string
    description: string
    subject: string
    issue?: { issue_type: 'report' | 'appeal' | 'feedback'; issue_id: string; issue_action: 'more_info' | 'notify' }
  } | null>(null)
  const [contactText, setContactText] = useState('')
  const [contactChannel, setContactChannel] = useState<'both' | 'site' | 'linuxdo'>('both')
  const [contactBusy, setContactBusy] = useState(false)
  const [presets, setPresets] = useState<string[]>([])

  useEffect(() => {
    extrasApi.admin
      .replyPresets()
      .then((r) => setPresets(r.presets))
      .catch(() => {})
  }, [])

  const saveAsPreset = async (text: string) => {
    const t = text.trim()
    if (!t) return
    if (presets.includes(t)) return toast('这条套话已在预设库中')
    try {
      const r = await extrasApi.admin.saveReplyPresets([...presets, t])
      setPresets(r.presets)
      toast('已自动存为常用回复套话')
    } catch {
      toast.error('保存预设套话失败')
    }
  }

  const openContact = (
    username: string,
    title: string,
    description: string,
    subject: string,
    presetText: string,
    issue?: { issue_type: 'report' | 'appeal' | 'feedback'; issue_id: string; issue_action: 'more_info' | 'notify' },
  ) => {
    setContactTarget({ username, title, description, subject, issue })
    setContactText(presetText)
    setContactChannel('both')
  }

  const sendContact = async () => {
    if (!contactTarget || !contactTarget.username.trim() || !contactText.trim()) return
    setContactBusy(true)
    try {
      const r = await extrasApi.admin.sendMessage(
        contactTarget.username,
        contactText.trim(),
        contactChannel !== 'site',
        contactChannel,
        contactTarget.subject,
        contactTarget.issue,
      )
      const movedHint = contactTarget.issue ? '，该事项已移入「处理中」清单' : ''
      if (contactChannel === 'both') {
        toast(
          r.linuxdo_dm?.sent
            ? `已向 ${contactTarget.username} 双重发送（站内消息 + LinuxDO 论坛私信）${movedHint}`
            : `已向 ${contactTarget.username} 发送站内消息（论坛私信未发：${r.linuxdo_dm?.reason ?? '未配置'}）${movedHint}`,
        )
      } else if (contactChannel === 'linuxdo') {
        toast(`已通过 LinuxDO 论坛私信发送给 ${contactTarget.username}${movedHint}`)
      } else {
        toast(`已向 ${contactTarget.username} 发送站内消息${movedHint}`)
      }
      const hadIssue = Boolean(contactTarget.issue)
      setContactTarget(null)
      setContactText('')
      if (hadIssue) onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发送失败')
    } finally {
      setContactBusy(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const reportStatus = status === 'in_progress' ? 'in_progress' : status
    const reportStage = status === 'open' ? 'waiting' : undefined
    const appealStatus = status === 'open' ? 'pending' : status === 'in_progress' ? 'in_progress' : 'all'
    const feedbackStatus = status === 'in_progress' ? 'in_progress' : status
    const msgStatus = status === 'all' ? 'all' : 'open'

    Promise.all([
      api.admin.reports(reportStatus, undefined, reportStage).then((r) => r.reports).catch(() => [] as Report[]),
      extrasApi.admin.feedback(feedbackStatus, reportStage).then((r) => r.feedback).catch(() => [] as SiteFeedback[]),
      extrasApi.admin.appeals(appealStatus, reportStage).then((r) => r.appeals).catch(() => [] as ReshareAppeal[]),
      status === 'in_progress'
        ? Promise.resolve([] as DirectMessage[])
        : extrasApi.admin.messages(true, msgStatus).then((r) => r.messages).catch(() => [] as DirectMessage[]),
      status === 'in_progress'
        ? Promise.resolve([] as RelayAlert[])
        : api.admin.relayQueue().then((r) => (status === 'open' ? r.alerts : [...r.alerts, ...r.handled])).catch(() => [] as RelayAlert[]),
      api.admin.summary().then((s) => s.in_progress_issues ?? 0).catch(() => 0),
    ])
      .then(([rep, fb, app, msg, rel, inProg]) => {
        if (cancelled) return
        setReports(rep)
        setFeedback(fb)
        setAppeals(app)
        setReplies(msg)
        setRelayAlerts(rel)
        setInProgressCount(inProg)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [version, status])

  const resolveReport = async (id: string, action: 'confirm' | 'dismiss' | 'return_to_pool') => {
    setReportBusy(true)
    try {
      await api.admin.resolveReport(id, action)
      toast(
        action === 'confirm'
          ? '已判定邀请码无效：码已下架、未发奖励已取消、反馈人领取资格已退还'
          : action === 'return_to_pool'
            ? '已允许通过退回：邀请码已放回可用号池、反馈人领取资格已退还，且不扣信用分'
            : '已驳回反馈：邀请码与领取记录保留，符合条件的暂扣奖励已恢复发放',
      )
      setReportConfirm(null)
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    } finally {
      setReportBusy(false)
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

  const confirmCloseAlertOrder = async () => {
    if (!closingAlert?.ref_id) return
    setClosingBusy(true)
    try {
      await api.admin.closeDeposit(closingAlert.ref_id)
      toast('已关闭该 LDC 订单，系统将不再继续尝试，相关告警已同步消除')
      setClosingAlert(null)
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '关闭订单失败')
    } finally {
      setClosingBusy(false)
    }
  }

  const runAction = async () => {
    if (!actionTarget) return
    setBusy(true)
    try {
      const note = adminNote.trim() || undefined
      const dmSuffix = (dm?: { sent: boolean; reason?: string }) =>
        dm?.sent ? '（站内消息 + LinuxDO 论坛私信双重发放成功）' : sendForumDm && dm?.reason ? `（站内已发；论坛私信未发：${dm.reason}）` : ''
      if (actionTarget.kind === 'approve_appeal') {
        const r = await extrasApi.admin.approveAppeal(actionTarget.id, note, notifyUser, sendForumDm)
        toast((notifyUser ? '已通过申诉并通知用户' : '已通过申诉，邀请码已重新进入号池') + dmSuffix(r.linuxdo_dm))
      } else if (actionTarget.kind === 'refund_terminate_relay') {
        await extrasApi.admin.refundTerminateRelayAppeal(actionTarget.id, note, notifyUser)
        toast('已原路退回押金并终止该接力链（不扣信用分），已向用户发送首页弹窗通知')
      } else if (actionTarget.kind === 'reject_appeal') {
        const r = await extrasApi.admin.rejectAppeal(actionTarget.id, note, notifyUser, sendForumDm)
        toast((notifyUser ? '已驳回申诉并通知用户' : '已驳回申诉') + dmSuffix(r.linuxdo_dm))
      } else if (actionTarget.kind === 'resolve_feedback') {
        const r = await extrasApi.admin.resolveFeedback(actionTarget.id, { status: 'resolved', admin_note: note, notify_user: notifyUser, send_linuxdo_dm: sendForumDm })
        toast((notifyUser ? '已标记为已解决并通知用户' : '已标记为已解决') + dmSuffix(r.linuxdo_dm))
      } else if (actionTarget.kind === 'unresolve_feedback') {
        const r = await extrasApi.admin.resolveFeedback(actionTarget.id, { status: 'unresolved', admin_note: note, notify_user: notifyUser, send_linuxdo_dm: sendForumDm })
        toast((notifyUser ? '已标记为未解决并通知用户' : '已标记为未解决') + dmSuffix(r.linuxdo_dm))
      } else if (actionTarget.kind === 'handle_reply') {
        const r = await extrasApi.admin.handleMessageReply(actionTarget.id, notifyUser ? note : undefined, sendForumDm)
        toast((notifyUser && note ? '已标记处理并向用户发回回复' : '已标记私信回复为已处理') + dmSuffix(r.linuxdo_dm))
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

  const kw = keyword.trim().toLowerCase()
  const matchText = (...parts: (string | null | undefined)[]) =>
    !kw || parts.some((p) => (p ?? '').toLowerCase().includes(kw))

  const fReports = reports.filter((r) => matchText(r.product, r.code, r.reporter_username, r.sharer_username, r.reason, r.category))
  const fAppeals = appeals.filter((a) => matchText(a.product, a.code, a.username, a.reason, a.admin_note, a.category))
  const fFeedback = feedback.filter((f) => matchText(f.username, f.category, f.content, f.admin_note))
  const fReplies = replies.filter((m) => matchText(m.recipient_username, m.sender_username, m.content, m.reply_content))
  const fRelayAlerts = relayAlerts.filter((a) => matchText(a.product, a.kind, a.detail))

  const toggleSel = (key: string, kind: 'feedback' | 'reply' | 'relay') =>
    setSelected((prev) => {
      const next = { ...prev }
      if (next[key]) delete next[key]
      else next[key] = kind
      return next
    })

  const selectedEntries = Object.entries(selected)
  const runBatchHandle = async () => {
    if (!selectedEntries.length) return
    setBatchBusy(true)
    let ok = 0
    let fail = 0
    for (const [key, kind] of selectedEntries) {
      const id = key.slice(key.indexOf(':') + 1)
      try {
        if (kind === 'feedback') await extrasApi.admin.resolveFeedback(id, { status: 'resolved', notify_user: false, send_linuxdo_dm: false })
        else if (kind === 'reply') await extrasApi.admin.handleMessageReply(id, undefined, false)
        else if (kind === 'relay') await api.admin.resolveRelayAlert(id)
        ok++
      } catch {
        fail++
      }
    }
    setBatchBusy(false)
    setSelected({})
    toast(fail ? `批量处理完成：成功 ${ok} 条，失败 ${fail} 条` : `已批量标记 ${ok} 条为已处理`)
    onChanged()
  }

  const totalCount = fReports.length + fFeedback.length + fAppeals.length + fReplies.length + fRelayAlerts.length
  const show = (k: Exclude<IssueFilter, 'all'>) => filter === 'all' || filter === k

  return (
    <div className="flex flex-col gap-4">
      <AdminLdcLedgerCard version={version} />
      <Card>
      <CardHeader>
        <CardTitle>问题处理</CardTitle>
        <CardDescription>
          统一汇总所有需要管理员处理的事项：无效反馈、网站反馈、申诉（二次分享 / 下架重诉 / 断链退款）、用户私信回复与接力告警。要求补充信息或通知后会自动进入「处理中」清单。
        </CardDescription>
        <CardAction>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                openContact(
                  '',
                  '主动向用户发送消息',
                  '输入目标用户的 LinuxDO 用户名，支持站内消息与 LinuxDO 论坛私信双重发送。',
                  '管理员通知',
                  '',
                )
              }
            >
              <Mail className="size-3.5" />
              发消息
            </Button>
            <Button size="sm" variant={status === 'open' ? 'default' : 'outline'} onClick={() => setStatus('open')}>
              待处理
            </Button>
            <Button
              size="sm"
              variant={status === 'in_progress' ? 'default' : 'outline'}
              onClick={() => setStatus('in_progress')}
              className="gap-1.5"
            >
              <Clock className="size-3.5" />
              处理中
              {inProgressCount > 0 ? (
                <Badge variant={status === 'in_progress' ? 'secondary' : 'outline'} className="h-4 px-1 text-[11px]">
                  {inProgressCount}
                </Badge>
              ) : null}
            </Button>
            <Button size="sm" variant={status === 'all' ? 'default' : 'outline'} onClick={() => setStatus('all')}>
              全部
            </Button>
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {/* 恢复的用户全景快速检索面板 */}
        <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-52 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchUsers()}
                placeholder="搜索用户（用户名/昵称），点开直接查看该用户的押金、奖励、邀请码、反馈并逐一操作…"
                className="h-8 bg-background pl-8 text-xs"
              />
            </div>
            <Button size="sm" variant="secondary" onClick={searchUsers} disabled={userSearching || !userQuery.trim()}>
              <Search className="size-3.5" />
              {userSearching ? '检索中…' : '查找用户档案'}
            </Button>
            {userResults !== null ? (
              <Button size="sm" variant="ghost" onClick={() => { setUserResults(null); setUserQuery('') }}>
                收起
              </Button>
            ) : null}
          </div>
          {userResults !== null ? (
            userResults.length === 0 ? (
              <p className="text-xs text-muted-foreground">没有找到匹配「{userQuery}」的用户。</p>
            ) : (
              <div className="grid gap-2 pt-1 sm:grid-cols-2">
                {userResults.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between gap-2 rounded-md border bg-background p-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <UserLink username={u.username} avatar={u.avatar_url} size="xs" />
                        <Badge variant="outline" className="h-4 px-1 text-[10px]">L{u.trust_level}</Badge>
                      </div>
                      <p className="mt-1 truncate text-[11px] text-muted-foreground">
                        分享 {u.codes} · 送出 {u.given} · 领取 {u.received}
                        {u.unpaid_cents ? ` · 待发 ${ldc(u.unpaid_cents)} LDC` : ''}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => openUserProfile(u.username)}>
                      查看详情 & 操作
                    </Button>
                  </div>
                ))}
              </div>
            )
          ) : null}
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              ['all', '全部', totalCount],
              ['reports', '无效反馈', fReports.length],
              ['feedback', '网站反馈', fFeedback.length],
              ['appeals', '申诉（二次分享 / 下架重诉 / 断链退款）', fAppeals.length],
              ['replies', '私信回复', fReplies.length],
              ['relay', '接力告警', fRelayAlerts.length],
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="按用户名、产品名、邀请码或内容关键词实时筛选…"
              className="h-8 pl-8 text-xs"
            />
          </div>
          {selectedEntries.length > 0 ? (
            <div className="flex items-center gap-1.5">
              <Button size="sm" onClick={runBatchHandle} disabled={batchBusy}>
                <CheckCheck className="size-3.5" />
                {batchBusy ? '批量处理中…' : `批量标记已处理（${selectedEntries.length}）`}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected({})} disabled={batchBusy}>
                清空勾选
              </Button>
            </div>
          ) : null}
        </div>

        {loading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : totalCount === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {status === 'open'
              ? '当前没有待处理的问题。'
              : status === 'in_progress'
                ? '当前没有处理中的问题。'
                : '暂无任何记录。'}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {/* 1. 无效反馈 */}
            {show('reports') &&
              fReports.map((r) => (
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
                    {r.status === 'open' && r.in_progress_at ? <Badge variant="secondary">处理中</Badge> : null}
                    {r.more_info_requested_at ? (
                      <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400">
                        已要求补充信息 · {timeAgo(r.more_info_requested_at)}
                      </Badge>
                    ) : null}
                    {r.notified_at ? (
                      <Badge variant="outline">已通知分享者 · {timeAgo(r.notified_at)}</Badge>
                    ) : null}
                    {r.status !== 'open' ? (
                      <Badge variant="secondary">
                        {r.resolution === 'return_to_pool'
                          ? '已允许退回号池（不扣分）'
                          : r.resolution === 'appeal_approved'
                            ? '上诉通过已恢复'
                            : r.status === 'confirmed'
                              ? '已确认无效'
                              : '已驳回'}
                      </Badge>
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
                      <Button
                        size="sm"
                        variant={r.more_info_requested_at ? 'secondary' : 'outline'}
                        onClick={() =>
                          openContact(
                            r.reporter_username,
                            `要求反馈人 ${r.reporter_username} 提交更多凭证`,
                            '发送后本条反馈将自动移入「处理中」清单并记录已要求补充信息的时间。',
                            `无效反馈补充凭证：${r.product}`,
                            `【无效反馈需要补充信息】关于你反馈的「${r.product}」邀请码问题，请直接通过本弹窗回复站内私信提交相关凭证或报错说明，以便管理员进一步核实处理。`,
                            { issue_type: 'report', issue_id: r.id, issue_action: 'more_info' },
                          )
                        }
                      >
                        <Mail className="size-3.5" />
                        {r.more_info_requested_at ? '再次要求补充信息' : '要求反馈人提交更多信息'}
                      </Button>
                      <Button
                        size="sm"
                        variant={r.notified_at ? 'secondary' : 'outline'}
                        onClick={() =>
                          openContact(
                            r.sharer_username,
                            `通知分享者 ${r.sharer_username} 正在处理`,
                            '发送后本条反馈将自动移入「处理中」清单并标记已通知分享者。',
                            `邀请码问题处理通知：${r.product}`,
                            `【邀请码问题处理中】你分享的「${r.product}」邀请码收到了使用问题反馈，目前管理员正在核实处理中，请耐心等待处理结果；如有需要补充说明可直接回复本消息。`,
                            { issue_type: 'report', issue_id: r.id, issue_action: 'notify' },
                          )
                        }
                      >
                        <Send className="size-3.5" />
                        {r.notified_at ? '再次通知分享者' : '通知分享者处理中'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        title="允许退回：将该邀请码重新放回可用号池、退还反馈人领取资格，且不扣任何一方信用分"
                        onClick={() => setReportConfirm({ report: r, action: 'return_to_pool' })}
                      >
                        <Undo2 className="size-3.5" />
                        允许通过退回（返池 · 不扣分）
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        title="关闭反馈、保留该邀请码与原领取记录，并恢复分享者被暂扣的 LDC 奖励"
                        onClick={() => setReportConfirm({ report: r, action: 'dismiss' })}
                      >
                        驳回反馈（保留码 · 恢复奖励）
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        title="永久撤下该邀请码、取消该码未发放奖励，并作废反馈人本次领取以便其重新领码"
                        onClick={() => setReportConfirm({ report: r, action: 'confirm' })}
                      >
                        判定无效（撤码 · 退还领取资格）
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}

            {/* 2. 申诉（二次分享 / 下架重诉 / 断链退款） */}
            {show('appeals') &&
              fAppeals.map((a) => (
                <div key={`app-${a.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={a.category === 'relay_break' ? 'destructive' : 'outline'}>
                      <RotateCcw className="size-3" />
                      {a.category === 'relay_break'
                        ? '断链退款申诉'
                        : a.category === 'takedown_appeal'
                          ? '下架重新上诉'
                          : '二次分享申诉'}
                    </Badge>
                    <span className="font-medium">{a.product}</span>
                    {a.category === 'relay_break' ? (
                      a.amount_cents ? <Badge variant="secondary">押金 {ldc(a.amount_cents)} LDC</Badge> : null
                    ) : (
                      <>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{a.code}</code>
                        {a.mode === 'multi' ? <Badge variant="secondary">{a.uses} 次</Badge> : null}
                      </>
                    )}
                    {a.status === 'pending' && a.in_progress_at ? <Badge variant="secondary">处理中</Badge> : null}
                    {a.more_info_requested_at ? (
                      <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400">
                        已要求补充信息 · {timeAgo(a.more_info_requested_at)}
                      </Badge>
                    ) : null}
                    {a.notified_at ? (
                      <Badge variant="outline">已通知申诉人 · {timeAgo(a.notified_at)}</Badge>
                    ) : null}
                    {a.status !== 'pending' ? (
                      <Badge variant={a.status === 'approved' ? 'default' : 'destructive'}>
                        {a.status === 'approved'
                          ? a.category === 'relay_break'
                            ? '已退款并终止链条'
                            : '已通过并入池'
                          : '已驳回'}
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
                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    {a.username && a.status === 'pending' ? (
                      <Button
                        size="sm"
                        variant={a.more_info_requested_at ? 'secondary' : 'outline'}
                        onClick={() =>
                          openContact(
                            a.username!,
                            `要求申诉人 ${a.username} 补充信息`,
                            '发送后本条申诉将自动移入「处理中」清单并标记已要求补充信息。',
                            `申诉补充材料：${a.product}`,
                            `【申诉需要补充信息】关于你提交的「${a.product}」申诉，请直接回复本消息补充相关截图或说明，以便管理员核实处理。`,
                            { issue_type: 'appeal', issue_id: a.id, issue_action: 'more_info' },
                          )
                        }
                      >
                        <Mail className="size-3.5" />
                        {a.more_info_requested_at ? '再次要求补充信息' : '要求补充信息'}
                      </Button>
                    ) : null}
                    {a.username ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          openContact(
                            a.username!,
                            `向申诉人 ${a.username} 发消息`,
                            '选择发送方式：站内消息 + LinuxDO 论坛私信双重发送，或单独发送。',
                            `申诉沟通：${a.product}`,
                            `【关于你的申诉】针对「${a.product}」的申诉，`,
                            a.status === 'pending'
                              ? { issue_type: 'appeal', issue_id: a.id, issue_action: 'notify' }
                              : undefined,
                          )
                        }
                      >
                        <Send className="size-3.5" />
                        向申诉人发消息
                      </Button>
                    ) : null}
                    {a.status === 'pending' ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setActionTarget({
                              kind: 'reject_appeal',
                              id: a.id,
                              title: `驳回 ${a.product} 的${
                                a.category === 'relay_break'
                                  ? '断链退款申诉'
                                  : a.category === 'takedown_appeal'
                                    ? '下架重新上诉'
                                    : '二次分享申诉'
                              }`,
                            })
                            setAdminNote('')
                          }}
                        >
                          <X className="size-3.5" />
                          驳回
                        </Button>
                        {a.category === 'relay_break' ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setActionTarget({
                                kind: 'refund_terminate_relay',
                                id: a.id,
                                title: `退款并终止「${a.product}」接力链（不扣信用分）`,
                              })
                              setAdminNote('')
                              setNotifyUser(true)
                            }}
                          >
                            <Check className="size-3.5" />
                            退款并终止（不扣信用分）
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() => {
                              setActionTarget({
                                kind: 'approve_appeal',
                                id: a.id,
                                title:
                                  a.category === 'takedown_appeal'
                                    ? `通过下架重诉：允许 ${a.product} 的码重入号池并恢复信用分`
                                    : `允许 ${a.product} 的码再次进入号池`,
                              })
                              setAdminNote('')
                            }}
                          >
                            <Check className="size-3.5" />
                            {a.category === 'takedown_appeal' ? '通过并恢复入池' : '允许再次进入号池'}
                          </Button>
                        )}
                      </>
                    ) : null}
                  </div>
                </div>
              ))}

            {/* 3. 网站反馈 */}
            {show('feedback') &&
              fFeedback.map((f) => (
                <div key={`fb-${f.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    {f.status !== 'resolved' ? (
                      <input
                        type="checkbox"
                        aria-label="勾选批量处理"
                        className="size-3.5 accent-primary"
                        checked={Boolean(selected[`fb:${f.id}`])}
                        onChange={() => toggleSel(`fb:${f.id}`, 'feedback')}
                      />
                    ) : null}
                    <Badge variant="secondary">
                      <MessageSquare className="size-3" />
                      网站反馈
                    </Badge>
                    <Badge variant="outline">{FEEDBACK_CAT[f.category] ?? f.category}</Badge>
                    {f.status === 'open' && f.in_progress_at ? <Badge variant="secondary">处理中</Badge> : null}
                    {f.more_info_requested_at ? (
                      <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400">
                        已要求补充信息 · {timeAgo(f.more_info_requested_at)}
                      </Badge>
                    ) : null}
                    {f.notified_at ? (
                      <Badge variant="outline">已通知提交者 · {timeAgo(f.notified_at)}</Badge>
                    ) : null}
                    {f.status === 'resolved' ? <Badge variant="default">已解决</Badge> : null}
                    {f.status === 'unresolved' ? <Badge variant="destructive">未解决</Badge> : null}
                    <span className="ml-auto text-xs text-muted-foreground">{timeAgo(f.created_at)}</span>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    提交人：<UserLink username={f.username} avatar={f.avatar_url} size="xs" />
                  </div>
                  <p className="whitespace-pre-wrap text-foreground">{f.content}</p>
                  {f.admin_note ? <p className="text-xs text-muted-foreground">管理员回复：{f.admin_note}</p> : null}
                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    {f.status === 'open' ? (
                      <Button
                        size="sm"
                        variant={f.more_info_requested_at ? 'secondary' : 'outline'}
                        onClick={() =>
                          openContact(
                            f.username,
                            `要求反馈提交者 ${f.username} 补充信息`,
                            '发送后本条反馈将自动移入「处理中」清单并标记已要求补充信息。',
                            '网站反馈补充信息',
                            `【关于你的网站反馈】针对你提交的反馈：「${f.content.length > 60 ? `${f.content.slice(0, 60)}…` : f.content}」，请补充更多细节或复现步骤以便我们排查。`,
                            { issue_type: 'feedback', issue_id: f.id, issue_action: 'more_info' },
                          )
                        }
                      >
                        <Mail className="size-3.5" />
                        {f.more_info_requested_at ? '再次要求补充信息' : '要求补充信息'}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        openContact(
                          f.username,
                          `向网站反馈提交者 ${f.username} 发消息`,
                          '选择发送方式：仅站内消息、仅 LinuxDO 论坛私信，或同时通过两种方式双重发送。',
                          '网站反馈回复',
                          `【关于你的网站反馈】针对你提交的反馈：「${f.content.length > 60 ? `${f.content.slice(0, 60)}…` : f.content}」，`,
                          f.status === 'open'
                            ? { issue_type: 'feedback', issue_id: f.id, issue_action: 'notify' }
                            : undefined,
                        )
                      }
                    >
                      <Send className="size-3.5" />
                      向提交者发消息
                    </Button>
                    {f.status !== 'resolved' ? (
                      <>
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
                      </>
                    ) : null}
                  </div>
                </div>
              ))}

            {/* 4. 用户私信回复 */}
            {show('replies') &&
              fReplies.map((m) => (
                <div key={`msg-${m.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    {!m.reply_handled_at ? (
                      <input
                        type="checkbox"
                        aria-label="勾选批量处理"
                        className="size-3.5 accent-primary"
                        checked={Boolean(selected[`msg:${m.id}`])}
                        onChange={() => toggleSel(`msg:${m.id}`, 'reply')}
                      />
                    ) : null}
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
                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    {m.recipient_username ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          openContact(
                            m.recipient_username!,
                            `向用户 ${m.recipient_username} 发消息`,
                            '选择发送方式：站内消息 + LinuxDO 论坛私信双重发送，或单独发送。',
                            '管理员回复',
                            '',
                          )
                        }
                      >
                        <Mail className="size-3.5" />
                        向用户发消息
                      </Button>
                    ) : null}
                    {!m.reply_handled_at ? (
                      <>
                        <Button size="sm" variant="outline" onClick={() => handleReply(m.id)}>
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
                      </>
                    ) : null}
                  </div>
                </div>
              ))}

            {/* 5. 接力告警 */}
            {show('relay') &&
              fRelayAlerts.map((a) => {
                const canCloseOrder = !a.resolved_at && Boolean(a.ref_id) && (a.kind === 'refund_failed' || a.kind === 'refund_stuck')
                const highlightClose = canCloseOrder && isLdcClosedHint(a.detail)
                return (
                  <div key={`rel-${a.id}`} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      {!a.resolved_at ? (
                        <input
                          type="checkbox"
                          aria-label="勾选批量处理"
                          className="size-3.5 accent-primary"
                          checked={Boolean(selected[`rel:${a.id}`])}
                          onChange={() => toggleSel(`rel:${a.id}`, 'relay')}
                        />
                      ) : null}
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
                      <div className="flex flex-wrap justify-end gap-2 pt-1">
                        {canCloseOrder ? (
                          <Button
                            size="sm"
                            variant={highlightClose ? 'destructive' : 'outline'}
                            onClick={() => setClosingAlert(a)}
                          >
                            <XCircle className="size-3.5" />
                            关闭此订单（不再尝试）
                          </Button>
                        ) : null}
                        <Button size="sm" variant="outline" onClick={() => resolveRelay(a.id)}>
                          <Check className="size-3.5" />
                          标记已处理
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )
              })}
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
            {presets.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">一键填入预设套话：</span>
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setAdminNote((prev) => (prev.trim() ? `${prev.trim()}
${p}` : p))}
                      className="max-w-full truncate rounded-md border bg-muted/40 px-2 py-1 text-left text-xs hover:bg-muted"
                      title={p}
                    >
                      {p.length > 26 ? `${p.slice(0, 26)}…` : p}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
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
            {notifyUser ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                <input
                  type="checkbox"
                  className="size-4 rounded border"
                  checked={sendForumDm}
                  onChange={(e) => setSendForumDm(e.target.checked)}
                />
                <span>同步通过绑定的 LinuxDO 账号向对方发送论坛私信（双重发放）</span>
              </label>
            ) : null}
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

      <Dialog open={!!reportConfirm} onOpenChange={(o) => !o && !reportBusy && setReportConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {reportConfirm?.action === 'confirm'
                ? '确认判定该邀请码无效？'
                : reportConfirm?.action === 'return_to_pool'
                  ? '确认允许通过退回号池？'
                  : '确认驳回这条无效反馈？'}
            </DialogTitle>
            <DialogDescription>
              {reportConfirm ? `产品「${reportConfirm.report.product}」 · 码 ${reportConfirm.report.code}` : ''}
            </DialogDescription>
          </DialogHeader>
          {reportConfirm?.action === 'confirm' ? (
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
              <li>立即从号池<strong>永久撤下</strong>这个邀请码，并取消其关联的排队留码；</li>
              <li><strong>取消</strong>该邀请码尚未发放的 LDC 分享/领取奖励；</li>
              <li><strong>作废</strong>反馈人（{reportConfirm.report.reporter_username}）本次领取记录，恢复其再次领取该产品的资格。</li>
            </ul>
          ) : reportConfirm?.action === 'return_to_pool' ? (
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
              <li>将该邀请码<strong>重新放回可用号池</strong>（补回 1 次可用次数）；</li>
              <li><strong>作废</strong>反馈人（{reportConfirm.report.reporter_username}）本次领取记录，恢复其重新领取资格，并退回关联的未完成接力押金状态；</li>
              <li><strong>不扣除</strong>反馈人与分享者（{reportConfirm.report.sharer_username}）任何信用分，并自动站内通知双方。</li>
            </ul>
          ) : reportConfirm ? (
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
              <li>关闭此条无效反馈，<strong>保留</strong>该邀请码及反馈人的原领取记录不变；</li>
              <li>若该邀请码没有其他待处理反馈，自动<strong>恢复发放</strong>被暂扣的 LDC 奖励。</li>
            </ul>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReportConfirm(null)} disabled={reportBusy}>
              取消
            </Button>
            <Button
              variant={reportConfirm?.action === 'confirm' ? 'destructive' : 'default'}
              disabled={reportBusy}
              onClick={() => reportConfirm && resolveReport(reportConfirm.report.id, reportConfirm.action)}
            >
              {reportBusy
                ? '执行中…'
                : reportConfirm?.action === 'confirm'
                  ? '确认撤码并退还领取资格'
                  : reportConfirm?.action === 'return_to_pool'
                    ? '确认退回号池（不扣分）'
                    : '确认驳回并恢复奖励'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!closingAlert} onOpenChange={(o) => !o && !closingBusy && setClosingAlert(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>关闭此 LDC 订单？</DialogTitle>
            <DialogDescription>
              确认后系统会将该笔押金单标记为已关闭，以后不再自动向 LDC 发起退款或查单，同时自动关闭这条告警。
            </DialogDescription>
          </DialogHeader>
          {closingAlert ? (
            <p className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">{closingAlert.detail}</p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setClosingAlert(null)} disabled={closingBusy}>
              取消
            </Button>
            <Button variant="destructive" onClick={confirmCloseAlertOrder} disabled={closingBusy}>
              {closingBusy ? '关闭中…' : '确认关闭此订单'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!contactTarget} onOpenChange={(o) => !o && !contactBusy && setContactTarget(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{contactTarget?.title}</DialogTitle>
            <DialogDescription>{contactTarget?.description}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">目标用户（LinuxDO 用户名）</span>
              <Input
                placeholder="输入目标用户的 LinuxDO 用户名"
                value={contactTarget?.username ?? ''}
                onChange={(e) =>
                  setContactTarget((prev) => (prev ? { ...prev, username: e.target.value } : prev))
                }
              />
            </div>
            {presets.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">一键填入预设词语 / 套话：</span>
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setContactText((prev) => (prev.trim() ? `${prev.trim()}
${p}` : p))}
                      className="max-w-full truncate rounded-md border bg-muted/40 px-2 py-1 text-left text-xs hover:bg-muted"
                      title={p}
                    >
                      {p.length > 28 ? `${p.slice(0, 28)}…` : p}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">消息内容</span>
                {contactText.trim() ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs"
                    onClick={() => saveAsPreset(contactText)}
                  >
                    + 存为常用套话
                  </Button>
                ) : null}
              </div>
              <Textarea
                maxLength={1000}
                className="min-h-28"
                placeholder="输入要发送给用户的消息内容…"
                value={contactText}
                onChange={(e) => setContactText(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5 rounded-md border bg-muted/30 p-3 text-xs">
              <span className="font-medium text-foreground">发送渠道（单选）：</span>
              {(
                [
                  ['both', '站内消息 + LinuxDO 论坛私信（双重同时发送）'],
                  ['site', '仅发送站内消息（对方登录网站时弹窗查看并可回复）'],
                  ['linuxdo', '仅通过绑定的 LinuxDO 账号发送论坛私信'],
                ] as const
              ).map(([val, label]) => (
                <label key={val} className="flex cursor-pointer items-center gap-2 text-muted-foreground select-none">
                  <input
                    type="radio"
                    name="contact-channel"
                    value={val}
                    checked={contactChannel === val}
                    onChange={() => setContactChannel(val)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setContactTarget(null)} disabled={contactBusy}>
              取消
            </Button>
            <Button onClick={sendContact} disabled={contactBusy || !contactTarget?.username.trim() || !contactText.trim()}>
              <Send className="size-3.5" />
              {contactBusy ? '发送中…' : '立即发送'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
    </div>
  )
}
