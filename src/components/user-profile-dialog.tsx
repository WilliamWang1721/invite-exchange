import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Mail, RefreshCw, Send } from 'lucide-react'
import { toast } from 'sonner'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { api, ApiError, DEPOSIT_STATUS, ldc, PAYOUT_STATUS, timeAgo, type DepositStatus, type PayoutStatus } from '@/lib/api'
import { communityApi } from '@/lib/community-api'
import { extrasApi, type AdminUserFull, type PublicUserProfile } from '@/lib/extras-api'
import { carpoolApi, type UserCarpoolReviewSummary } from '@/lib/carpool-api'
import { STAKE_STATUS, trustApi, type StakeStatus } from '@/lib/trust-api'

const EVENT_NAME = 'ie:open-user-profile'

/** 在应用任意位置触发打开某个用户的详情弹窗 */
export function openUserProfile(username: string) {
  if (!username) return
  window.dispatchEvent(new CustomEvent<string>(EVENT_NAME, { detail: username }))
}

function notifyAdminDataChanged() {
  window.dispatchEvent(new CustomEvent('ie:admin-data-changed'))
}

/** 全局通用的可点击头像+用户名组件，单击打开用户详情 */
export function UserLink({
  username,
  avatar,
  size = 'sm',
  showName = true,
  className = '',
}: {
  username: string
  avatar?: string | null
  size?: 'xs' | 'sm' | 'md'
  showName?: boolean
  className?: string
}) {
  const sz = size === 'xs' ? 'size-5' : size === 'md' ? 'size-8' : 'size-6'
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        openUserProfile(username)
      }}
      title={`查看 ${username} 的用户详情`}
      className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
    >
      <Avatar className={sz}>
        {avatar ? <AvatarImage src={avatar} alt={username} /> : null}
        <AvatarFallback className="text-[10px]">{username.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      {showName ? <span className="truncate text-sm">{username}</span> : null}
    </button>
  )
}

type AdminSection = 'overview' | 'deposits' | 'rewards' | 'codes' | 'issues'

/** 全局用户详情弹窗：普通用户查看公开资料；管理员查看 360° 完整档案并逐一操作押金/奖励/码/反馈/信用分 */
export function UserProfileDialog({ isAdmin }: { isAdmin: boolean }) {
  const [username, setUsername] = useState<string | null>(null)
  const [profile, setProfile] = useState<PublicUserProfile | null>(null)
  const [carpoolRev, setCarpoolRev] = useState<UserCarpoolReviewSummary | null>(null)
  const [full, setFull] = useState<AdminUserFull | null>(null)
  const [loading, setLoading] = useState(false)
  const [section, setSection] = useState<AdminSection>('overview')
  const [dmOpen, setDmOpen] = useState(false)
  const [dmText, setDmText] = useState('')
  const [sendForumDm, setSendForumDm] = useState(true)
  const [sending, setSending] = useState(false)
  const [adjustVal, setAdjustVal] = useState('0')
  const [adjustNote, setAdjustNote] = useState('')
  const [opBusy, setOpBusy] = useState<string | null>(null)

  useEffect(() => {
    const handler = (e: Event) => {
      const name = (e as CustomEvent<string>).detail
      if (!name) return
      setUsername(name)
      setSection('overview')
      setDmOpen(false)
      setDmText('')
    }
    window.addEventListener(EVENT_NAME, handler)
    return () => window.removeEventListener(EVENT_NAME, handler)
  }, [])

  const loadData = useCallback(
    async (targetName: string) => {
      setLoading(true)
      carpoolApi.userReviews(targetName).then(setCarpoolRev).catch(() => setCarpoolRev(null))
      try {
        if (isAdmin) {
          const data = await extrasApi.admin.userFull(targetName)
          setFull(data)
          setProfile(null)
          setAdjustVal(String(data.user.xt_adjust ?? 0))
          setAdjustNote(data.user.xt_note ?? '')
        } else {
          const r = await extrasApi.userProfile(targetName)
          setProfile(r.user)
          setFull(null)
        }
      } catch (e) {
        toast.error(e instanceof ApiError ? e.message : '没查到这个用户')
        setUsername(null)
      } finally {
        setLoading(false)
      }
    },
    [isAdmin],
  )

  useEffect(() => {
    if (!username) {
      setProfile(null)
      setCarpoolRev(null)
      setFull(null)
      return
    }
    loadData(username)
  }, [username, loadData])

  const runAdminOp = async (key: string, fn: () => Promise<unknown>, successMsg: string) => {
    if (!username) return
    setOpBusy(key)
    try {
      await fn()
      toast.success(successMsg)
      notifyAdminDataChanged()
      await loadData(username)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    } finally {
      setOpBusy(null)
    }
  }

  const sendDm = async () => {
    const targetUser = full?.user.username ?? profile?.username
    if (!targetUser || !dmText.trim()) return
    setSending(true)
    try {
      const r = await extrasApi.admin.sendMessage(targetUser, dmText.trim(), sendForumDm)
      if (r.linuxdo_dm?.sent) {
        toast(`已双重发送给 ${targetUser}（站内私信 + LinuxDO 论坛私信）`)
      } else if (sendForumDm && r.linuxdo_dm?.reason) {
        toast(`已发送站内私信给 ${targetUser}（论坛私信未发：${r.linuxdo_dm.reason}）`)
      } else {
        toast(`已向 ${targetUser} 发送站内私信，对方登录后会弹窗看到`)
      }
      setDmText('')
      setDmOpen(false)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '私信发送失败')
    } finally {
      setSending(false)
    }
  }

  const saveTrustAdjust = async () => {
    if (!full) return
    const num = Number(adjustVal)
    if (!Number.isInteger(num) || num < -100 || num > 100) {
      return toast.error('信用分调整值必须是 -100 到 100 的整数')
    }
    await runAdminOp(
      'trust-adjust',
      () => trustApi.admin.adjust(full.user.id, num, adjustNote.trim()),
      '已更新该用户的信用分调整',
    )
  }

  if (!isAdmin) {
    return (
      <Dialog open={!!username} onOpenChange={(o) => !o && !sending && setUsername(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>用户详情</DialogTitle>
            <DialogDescription>查看用户社区资料，或前往 LinuxDO 主页。</DialogDescription>
          </DialogHeader>
          {loading || !profile ? (
            <div className="flex flex-col gap-3 py-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <Avatar className="size-12">
                  {profile.avatar_url ? <AvatarImage src={profile.avatar_url} alt={profile.username} /> : null}
                  <AvatarFallback>{profile.username.slice(0, 1).toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-semibold">{profile.username}</span>
                    <Badge variant="outline">信任等级 {profile.trust_level}</Badge>
                  </div>
                  {profile.name && profile.name !== profile.username ? (
                    <p className="truncate text-sm text-muted-foreground">{profile.name}</p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">加入于 {timeAgo(profile.created_at)}</p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/40 p-3 text-center">
                <div>
                  <div className="text-lg font-semibold tabular-nums">{profile.shared_count}</div>
                  <div className="text-xs text-muted-foreground">分享码</div>
                </div>
                <div>
                  <div className="text-lg font-semibold tabular-nums">{profile.claimed_count}</div>
                  <div className="text-xs text-muted-foreground">已领取</div>
                </div>
                <div>
                  <div className="text-lg font-semibold tabular-nums">{profile.thanks_count}</div>
                  <div className="text-xs text-muted-foreground">收到感谢</div>
                </div>
              </div>


              {carpoolRev ? (
                <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1 font-medium">
                    <span>拼车双向评价（共 {carpoolRev.total} 条）</span>
                    {carpoolRev.avg_rating !== null ? (
                      <span className="text-amber-600">
                        ★ {carpoolRev.avg_rating} 分 · 好评率 {carpoolRev.positive_rate}%
                      </span>
                    ) : (
                      <span className="text-muted-foreground">暂无评价</span>
                    )}
                  </div>
                  {carpoolRev.total > 0 ? (
                    <>
                      <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                        <span>作为车主：{carpoolRev.as_driver_count} 评{carpoolRev.as_driver_avg ? `（★ ${carpoolRev.as_driver_avg}）` : ''}</span>
                        <span>作为成员：{carpoolRev.as_rider_count} 评{carpoolRev.as_rider_avg ? `（★ ${carpoolRev.as_rider_avg}）` : ''}</span>
                      </div>
                      <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto">
                        {carpoolRev.reviews.slice(0, 5).map((rv) => (
                          <div key={rv.id} className="rounded border bg-background p-2">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-medium">
                                {rv.reviewer_username}（{rv.role === 'rider_to_driver' ? '成员评车主' : '车主评成员'}）
                              </span>
                              <span className="text-amber-600">{'★'.repeat(rv.rating)}</span>
                            </div>
                            {rv.comment ? <p className="mt-0.5 text-muted-foreground">{rv.comment}</p> : null}
                          </div>
                        ))}
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}

              <Button asChild variant="outline" className="w-full">
                <a href={profile.linuxdo_url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  在 LinuxDO 打开主页
                </a>
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setUsername(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={!!username} onOpenChange={(o) => !o && !sending && !opBusy && setUsername(null)}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span>管理员 · 用户全景详情</span>
            {full ? (
              <Badge variant="outline">
                信用分 {full.trust.score}（{full.trust.name}）
              </Badge>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            查看该用户关联的全部押金、保证金、奖励、打赏、邀请码、领取、反馈与申诉记录，并可直接逐一操作。
          </DialogDescription>
        </DialogHeader>

        {loading || !full ? (
          <div className="flex flex-col gap-3 py-4">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <div className="flex max-h-[72vh] flex-col gap-4 overflow-y-auto pr-1 text-sm">
            {/* 头部基础信息 + 快捷操作 */}
            <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
              <Avatar className="size-12">
                {full.user.avatar_url ? <AvatarImage src={full.user.avatar_url} alt={full.user.username} /> : null}
                <AvatarFallback>{full.user.username.slice(0, 1).toUpperCase()}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-semibold">{full.user.username}</span>
                  <Badge variant="outline">信任等级 {full.user.trust_level}</Badge>
                  {full.user.is_admin ? <Badge variant="default">管理员</Badge> : null}
                  {full.user.linuxdo_id < 0 ? <Badge variant="secondary">测试账号</Badge> : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  UID #{full.user.id} · 加入于 {timeAgo(full.user.created_at)} · 最近登录 {timeAgo(full.user.last_login_at)}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button asChild size="sm" variant="outline">
                  <a href={full.user.linuxdo_url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-3.5" />
                    LinuxDO 主页
                  </a>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={dmOpen ? 'secondary' : 'default'}
                  onClick={() => setDmOpen((v) => !v)}
                >
                  <Mail className="size-3.5" />
                  {dmOpen ? '收起私信' : '发送私信'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={loading || !!opBusy}
                  onClick={() => username && loadData(username)}
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
            </div>

            {dmOpen ? (
              <div className="flex flex-col gap-2 rounded-md border p-3">
                <Textarea
                  maxLength={1000}
                  placeholder={`写给 ${full.user.username} 的站内私信，对方登录后将收到弹窗提示并可直接回复…`}
                  value={dmText}
                  onChange={(e) => setDmText(e.target.value)}
                />
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                  <input
                    type="checkbox"
                    className="size-4 rounded border"
                    checked={sendForumDm}
                    onChange={(e) => setSendForumDm(e.target.checked)}
                  />
                  <span>同时通过绑定的 LinuxDO 账号发送论坛私信（双重发放）</span>
                </label>
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setDmOpen(false)} disabled={sending}>
                    取消
                  </Button>
                  <Button type="button" size="sm" onClick={sendDm} disabled={sending || !dmText.trim()}>
                    <Send className="size-3.5" />
                    {sending ? '发送中…' : '发送私信'}
                  </Button>
                </div>
              </div>
            ) : null}

            {/* 分区切换 */}
            <div className="flex flex-wrap gap-1.5 border-b pb-2">
              {(
                [
                  ['overview', '概览与信用'],
                  ['deposits', `押金与保证金 (${full.deposits.length + full.stakes.length})`],
                  ['rewards', `奖励与打赏 (${full.payouts.length + full.tips.length})`],
                  ['codes', `码与领取/直付 (${full.codes.length + full.claims.length + full.paid_orders.length})`],
                  ['issues', `反馈与申诉 (${full.reports.length + full.appeals.length})`],
                ] as const
              ).map(([k, label]) => (
                <Button
                  key={k}
                  type="button"
                  size="sm"
                  variant={section === k ? 'default' : 'outline'}
                  onClick={() => setSection(k)}
                >
                  {label}
                </Button>
              ))}
            </div>

            {/* 1. 概览与信用 */}
            {section === 'overview' ? (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <StatBox label="分享码" value={full.codes.length} />
                  <StatBox label="领取记录" value={full.claims.length} />
                  <StatBox label="接力押金" value={full.deposits.length} />
                  <StatBox label="信用押金" value={full.stakes.length} />
                  <StatBox label="LDC 奖励" value={full.payouts.length} />
                  <StatBox label="打赏记录" value={full.tips.length} />
                  <StatBox label="问题反馈" value={full.reports.length} />
                  <StatBox label="直付订单" value={full.paid_orders.length} />
                </div>

                <div className="flex flex-col gap-3 rounded-lg border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">Exchange Trust 信用分调整</span>
                    <Badge variant="secondary">
                      当前总分 {full.trust.score} · {full.trust.name}
                    </Badge>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="admin-user-adjust">手动加减分（-100 ~ 100）</Label>
                      <Input
                        id="admin-user-adjust"
                        type="number"
                        min={-100}
                        max={100}
                        value={adjustVal}
                        onChange={(e) => setAdjustVal(e.target.value)}
                      />
                    </div>
                    <div className="flex flex-col gap-1 sm:col-span-2">
                      <Label htmlFor="admin-user-adjust-note">调整备注</Label>
                      <Input
                        id="admin-user-adjust-note"
                        maxLength={200}
                        placeholder="说明加减分原因（留空亦可）"
                        value={adjustNote}
                        onChange={(e) => setAdjustNote(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={opBusy === 'trust-adjust'}
                      onClick={saveTrustAdjust}
                    >
                      {opBusy === 'trust-adjust' ? '保存中…' : '保存信用分调整'}
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {/* 2. 押金与保证金 */}
            {section === 'deposits' ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">接力押金（{full.deposits.length}）</h4>
                  {full.deposits.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无已付款的接力押金记录。</p>
                  ) : (
                    full.deposits.map((d) => {
                      const st = d.status as DepositStatus
                      const canRefund = !d.closed_at && ['paid', 'used', 'refund_due', 'refund_failed'].includes(d.status)
                      const canForfeit = !d.closed_at && ['used', 'refund_failed'].includes(d.status)
                      const canClose = !d.closed_at && ['paid', 'used', 'refund_due', 'refunding', 'refund_failed'].includes(d.status)
                      return (
                        <div key={d.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">{d.product}</span>
                            <Badge variant="outline">{ldc(d.amount_cents)} LDC</Badge>
                            <Badge variant={d.status === 'refund_failed' ? 'destructive' : 'secondary'}>
                              {DEPOSIT_STATUS[st] ?? d.status}
                            </Badge>
                            {d.queued ? <Badge variant="outline">排队</Badge> : null}
                            {d.relayed ? <Badge variant="outline">已放回码</Badge> : null}
                            {d.closed_at ? <Badge variant="destructive">已人工关闭</Badge> : null}
                            <span className="ml-auto text-muted-foreground">{timeAgo(d.created_at)}</span>
                          </div>
                          {d.trade_no ? <p className="font-mono text-muted-foreground">单号：{d.id} · LDC：{d.trade_no}</p> : null}
                          {d.error ? <p className="text-destructive">错误：{d.error}</p> : null}
                          {canRefund || canForfeit || canClose ? (
                            <div className="flex flex-wrap justify-end gap-1.5 pt-1">
                              {canRefund ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={opBusy === `dep-refund-${d.id}`}
                                  onClick={() =>
                                    runAdminOp(`dep-refund-${d.id}`, () => api.admin.refundDeposit(d.id), '已退回该笔接力押金')
                                  }
                                >
                                  退回押金
                                </Button>
                              ) : null}
                              {canForfeit ? (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  disabled={opBusy === `dep-forfeit-${d.id}`}
                                  onClick={() =>
                                    runAdminOp(`dep-forfeit-${d.id}`, () => api.admin.forfeitDeposit(d.id), '已没收该笔接力押金')
                                  }
                                >
                                  没收
                                </Button>
                              ) : null}
                              {canClose ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={opBusy === `dep-close-${d.id}`}
                                  onClick={() =>
                                    runAdminOp(`dep-close-${d.id}`, () => api.admin.closeDeposit(d.id), '已关闭该笔 LDC 押金订单')
                                  }
                                >
                                  关闭订单
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">信用押金（{full.stakes.length}）</h4>
                  {full.stakes.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无已付款的信用押金记录。</p>
                  ) : (
                    full.stakes.map((s) => {
                      const st = s.status as StakeStatus
                      const canRefund = !s.closed_at && ['paid', 'refund_failed'].includes(s.status)
                      const canForfeit = !s.closed_at && ['paid', 'refund_failed'].includes(s.status)
                      const canClose = !s.closed_at && ['paid', 'refunding', 'refund_failed'].includes(s.status)
                      return (
                        <div key={s.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline">{ldc(s.amount_cents)} LDC</Badge>
                            <Badge variant={s.status === 'refund_failed' ? 'destructive' : 'secondary'}>
                              {STAKE_STATUS[st] ?? s.status}
                            </Badge>
                            {s.closed_at ? <Badge variant="destructive">已人工关闭</Badge> : null}
                            <span className="ml-auto text-muted-foreground">{timeAgo(s.created_at)}</span>
                          </div>
                          {s.error ? <p className="text-destructive">错误：{s.error}</p> : null}
                          {canRefund || canForfeit || canClose ? (
                            <div className="flex flex-wrap justify-end gap-1.5 pt-1">
                              {canRefund ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={opBusy === `stk-refund-${s.id}`}
                                  onClick={() =>
                                    runAdminOp(`stk-refund-${s.id}`, () => trustApi.admin.refundStake(s.id), '已退回该笔信用押金')
                                  }
                                >
                                  退回押金
                                </Button>
                              ) : null}
                              {canForfeit ? (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  disabled={opBusy === `stk-forfeit-${s.id}`}
                                  onClick={() =>
                                    runAdminOp(`stk-forfeit-${s.id}`, () => trustApi.admin.forfeitStake(s.id), '已没收该笔信用押金')
                                  }
                                >
                                  没收
                                </Button>
                              ) : null}
                              {canClose ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={opBusy === `stk-close-${s.id}`}
                                  onClick={() =>
                                    runAdminOp(`stk-close-${s.id}`, () => trustApi.admin.closeStake(s.id), '已关闭该笔信用押金订单')
                                  }
                                >
                                  关闭订单
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            ) : null}

            {/* 3. 奖励与打赏 */}
            {section === 'rewards' ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-medium">LDC 奖励记录（{full.payouts.length}）</h4>
                    {full.payouts.some((p) => p.status === 'pending' || p.status === 'failed') ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={opBusy === 'send-all-payouts'}
                        onClick={() =>
                          runAdminOp(
                            'send-all-payouts',
                            () => api.admin.sendUserNow(full.user.id),
                            '已触发立即发放该用户待发奖励',
                          )
                        }
                      >
                        立即发放全部待发奖励
                      </Button>
                    ) : null}
                  </div>
                  {full.payouts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无 LDC 奖励记录。</p>
                  ) : (
                    full.payouts.map((p) => {
                      const st = p.status as PayoutStatus
                      return (
                        <div key={p.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">{p.product}</span>
                            <Badge variant="outline">{p.kind === 'share' ? '首次分享' : '每次领取'}</Badge>
                            <Badge variant="outline">{ldc(p.amount_cents)} LDC</Badge>
                            <Badge variant={p.status === 'failed' ? 'destructive' : 'secondary'}>
                              {PAYOUT_STATUS[st] ?? p.status}
                            </Badge>
                            <span className="ml-auto text-muted-foreground">{timeAgo(p.created_at)}</span>
                          </div>
                          {p.error ? <p className="text-destructive">错误：{p.error}</p> : null}
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {p.status === 'pending' || p.status === 'failed' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={opBusy === `pay-now-${p.id}`}
                                onClick={() =>
                                  runAdminOp(`pay-now-${p.id}`, () => api.admin.sendPayoutNow(p.id), '已触发立即发放奖励')
                                }
                              >
                                立即发
                              </Button>
                            ) : null}
                            {p.status === 'failed' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={opBusy === `pay-retry-${p.id}`}
                                onClick={() =>
                                  runAdminOp(`pay-retry-${p.id}`, () => api.admin.retryPayout(p.id), '已重置为待发放重试')
                                }
                              >
                                重试
                              </Button>
                            ) : null}
                            {p.status === 'pending' || p.status === 'held' || p.status === 'failed' ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={opBusy === `pay-cancel-${p.id}`}
                                onClick={() =>
                                  runAdminOp(`pay-cancel-${p.id}`, () => api.admin.cancelPayout(p.id), '已取消该笔奖励')
                                }
                              >
                                取消
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">打赏记录（{full.tips.length}）</h4>
                  {full.tips.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无已付款打赏记录。</p>
                  ) : (
                    full.tips.map((t) => {
                      const canRetry = !t.closed_at && t.target === 'sharer' && ['paid', 'forward_failed'].includes(t.status)
                      const canClose = !t.closed_at && t.target === 'sharer' && ['paid', 'forwarding', 'forward_failed'].includes(t.status)
                      return (
                        <div key={t.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>
                              {t.from_username} → {t.to_username ?? '服务商'}
                            </span>
                            {t.product ? <Badge variant="outline">{t.product}</Badge> : null}
                            <Badge variant="outline">{ldc(t.amount_cents)} LDC</Badge>
                            <Badge variant={t.status === 'forward_failed' ? 'destructive' : 'secondary'}>{t.status}</Badge>
                            {t.closed_at ? <Badge variant="destructive">已人工关闭</Badge> : null}
                            <span className="ml-auto text-muted-foreground">{timeAgo(t.created_at)}</span>
                          </div>
                          {t.error ? <p className="text-destructive">错误：{t.error}</p> : null}
                          {canRetry || canClose ? (
                            <div className="flex flex-wrap justify-end gap-1.5">
                              {canRetry ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={opBusy === `tip-retry-${t.id}`}
                                  onClick={() =>
                                    runAdminOp(`tip-retry-${t.id}`, () => communityApi.adminRetryTip(t.id), '已触发打赏转交重试')
                                  }
                                >
                                  重试转交
                                </Button>
                              ) : null}
                              {canClose ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={opBusy === `tip-close-${t.id}`}
                                  onClick={() =>
                                    runAdminOp(`tip-close-${t.id}`, () => communityApi.adminCloseTip(t.id), '已关闭该笔打赏订单')
                                  }
                                >
                                  关闭订单
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            ) : null}

            {/* 4. 邀请码与领取/直付 */}
            {section === 'codes' ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">分享的邀请码（{full.codes.length}）</h4>
                  {full.codes.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无分享记录。</p>
                  ) : (
                    full.codes.map((c) => (
                      <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs">
                        <span className="font-medium text-foreground">{c.product}</span>
                        {c.code ? <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{c.code}</code> : <span className="text-muted-foreground">（已清除）</span>}
                        <Badge variant="outline">
                          已领 {c.used}/{c.max_uses}
                        </Badge>
                        <Badge variant={c.status === 'available' ? 'default' : 'secondary'}>{c.status}</Badge>
                        <span className="ml-auto text-muted-foreground">{timeAgo(c.created_at)}</span>
                        {c.status !== 'withdrawn' ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={opBusy === `code-del-${c.id}`}
                            onClick={() =>
                              runAdminOp(`code-del-${c.id}`, () => api.admin.removeCode(c.id), '已撤下该邀请码')
                            }
                          >
                            撤下
                          </Button>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">领取记录（{full.claims.length}）</h4>
                  {full.claims.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无领取记录。</p>
                  ) : (
                    full.claims.map((x) => (
                      <div key={x.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs">
                        <span className="font-medium text-foreground">{x.product}</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{x.code}</code>
                        <span className="text-muted-foreground">分享者：</span>
                        <UserLink username={x.sharer_username} size="xs" />
                        {x.void_at ? <Badge variant="destructive">已作废</Badge> : null}
                        {x.thanked_at ? <Badge variant="outline">已感谢</Badge> : null}
                        <span className="ml-auto text-muted-foreground">{timeAgo(x.claimed_at)}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">付费直付订单（{full.paid_orders.length}）</h4>
                  {full.paid_orders.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无付费直付订单。</p>
                  ) : (
                    full.paid_orders.map((o) => (
                      <div key={o.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs">
                        <span className="font-medium text-foreground">{o.product}</span>
                        <Badge variant="outline">{ldc(o.price_cents)} LDC</Badge>
                        <Badge variant="secondary">{o.status}</Badge>
                        <span className="text-muted-foreground">
                          买家 {o.buyer_username} → 分享者 {o.sharer_username}
                        </span>
                        <span className="ml-auto text-muted-foreground">{timeAgo(o.created_at)}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : null}

            {/* 5. 反馈与申诉 */}
            {section === 'issues' ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">问题反馈（{full.reports.length}）</h4>
                  {full.reports.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无关联的问题反馈。</p>
                  ) : (
                    full.reports.map((r) => (
                      <div key={r.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">{r.product}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{r.code}</code>
                          <Badge variant={r.status === 'open' ? 'destructive' : 'secondary'}>
                            {r.resolution === 'return_to_pool' ? '已退回号池' : r.status}
                          </Badge>
                          <span className="text-muted-foreground">
                            反馈人 {r.reporter_username} / 分享者 {r.sharer_username}
                          </span>
                          <span className="ml-auto text-muted-foreground">{timeAgo(r.created_at)}</span>
                        </div>
                        {r.reason ? <p className="text-foreground">{r.reason}</p> : null}
                        {r.status === 'open' ? (
                          <div className="flex flex-wrap justify-end gap-1.5 pt-1">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={opBusy === `rep-ret-${r.id}`}
                              onClick={() =>
                                runAdminOp(
                                  `rep-ret-${r.id}`,
                                  () => api.admin.resolveReport(r.id, 'return_to_pool'),
                                  '已允许退回号池（不扣信用分）',
                                )
                              }
                            >
                              允许退回(返池)
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={opBusy === `rep-dis-${r.id}`}
                              onClick={() =>
                                runAdminOp(`rep-dis-${r.id}`, () => api.admin.resolveReport(r.id, 'dismiss'), '已驳回反馈')
                              }
                            >
                              驳回
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={opBusy === `rep-con-${r.id}`}
                              onClick={() =>
                                runAdminOp(`rep-con-${r.id}`, () => api.admin.resolveReport(r.id, 'confirm'), '已判定无效并撤码')
                              }
                            >
                              判定无效
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">申诉记录（{full.appeals.length}）</h4>
                  {full.appeals.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无申诉记录。</p>
                  ) : (
                    full.appeals.map((a) => (
                      <div key={a.id} className="flex flex-col gap-1 rounded-lg border p-3 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline">{a.category}</Badge>
                          {a.product ? <span className="font-medium text-foreground">{a.product}</span> : null}
                          <Badge variant="secondary">{a.status}</Badge>
                          <span className="ml-auto text-muted-foreground">{timeAgo(a.created_at)}</span>
                        </div>
                        <p className="text-foreground">{a.reason}</p>
                        {a.admin_note ? <p className="text-muted-foreground">备注：{a.admin_note}</p> : null}
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => setUsername(null)} disabled={sending || !!opBusy}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function StatBox({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-2.5 text-center">
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  )
}
