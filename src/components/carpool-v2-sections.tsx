import { useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  LogOut,
  MessageSquare,
  PackageCheck,
  Send,
  ShieldAlert,
  Star,
} from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, ldc, parseLdc } from '@/lib/api'
import { carpoolApi, type CarpoolMember, type CarpoolReview } from '@/lib/carpool-api'

const DRIVER_TAGS = ['发车准时', '响应迅速', '稳定不翻车', '沟通顺畅', '按协议履约']
const RIDER_TAGS = ['付款爽快', '遵守协议', '沟通配合', '长期稳客']

export function ReconsentBanner({
  rideId,
  myNeedsReconsent,
  pendingCount,
  isDriver,
  onDone,
}: {
  rideId: string
  myNeedsReconsent: boolean
  pendingCount: number
  isDriver: boolean
  onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  if (!myNeedsReconsent && !(isDriver && pendingCount > 0)) return null

  const confirmReconsent = async () => {
    setBusy(true)
    try {
      const r = await carpoolApi.reconsent(rideId)
      toast.success(`已重新同意新版协议并写入区块 #${r.chain_block.block_index}`)
      onDone()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '重新签署失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Alert variant="destructive">
      <AlertTriangle className="size-4" />
      <AlertTitle>协议防篡改保护：协议已修订，需全员重新确认</AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-xs">
        {myNeedsReconsent ? (
          <>
            <span>车主修改了本车协议，请仔细核对下方绿色/红色 Diff 高亮变动；重新同意前本车不会发车。</span>
            <div>
              <Button size="sm" onClick={confirmReconsent} disabled={busy}>
                {busy ? '签署上链中…' : '我已核对 Diff，同意新版协议'}
              </Button>
            </div>
          </>
        ) : (
          <span>当前还有 {pendingCount} 名已上车成员尚未重新同意新版协议，全员同意后方可发车。</span>
        )}
      </AlertDescription>
    </Alert>
  )
}

export function DriverBondBanner({
  rideId,
  bondCents,
  bondStatus,
  isDriver,
  onDone,
}: {
  rideId: string
  bondCents: number
  bondStatus: string
  isDriver: boolean
  onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  if (!bondCents || bondStatus === 'none') return null

  const payBond = async () => {
    setBusy(true)
    try {
      const r = await carpoolApi.createLdcOrder({ ride_id: rideId, kind: 'driver_bond' })
      if (r.pay_url) {
        window.open(r.pay_url, '_blank', 'noopener,noreferrer')
        toast('已打开 LDC 保证金支付页，付完后自动解锁发车')
      } else {
        toast.success('保证金已缴纳，周期正常完结后自动退还')
        onDone()
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发起保证金支付失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Alert variant={bondStatus === 'pending' ? 'destructive' : 'default'}>
      <ShieldAlert className="size-4" />
      <AlertTitle>
        低信用车主 LDC 履约保证金：{ldc(bondCents)} LDC（
        {bondStatus === 'paid'
          ? '已缴纳托管中'
          : bondStatus === 'refunded'
            ? '周期完结已退还'
            : bondStatus === 'forfeited'
              ? '违约已没收'
              : '待缴纳'}
        ）
      </AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>C/D 级车主需缴纳履约保证金方可发车，周期正常完结后自动退还，翻车违约将没收。</span>
        {isDriver && bondStatus === 'pending' ? (
          <Button size="sm" onClick={payBond} disabled={busy}>
            <Coins className="size-3.5" />
            {busy ? '处理中…' : `缴纳 ${ldc(bondCents)} LDC 保证金`}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  )
}

export function LeaveRideBox({
  rideId,
  platformPenaltyCents,
  onLeft,
}: {
  rideId: string
  platformPenaltyCents: number
  onLeft: () => void
}) {
  const [open, setOpen] = useState(false)
  const [driverPenalty, setDriverPenalty] = useState('0')
  const [penaltyNote, setPenaltyNote] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)

  const submitLeave = async () => {
    if (!agreed) return toast.error('请先勾选确认承担双重违约金')
    setBusy(true)
    try {
      const r = await carpoolApi.leaveRide(rideId, {
        driver_penalty_cents: parseLdc(driverPenalty) ?? 0,
        penalty_note: penaltyNote.trim(),
        agreed_penalty: true,
      })
      if (r.payment_required && r.pay_url) {
        window.open(r.pay_url, '_blank', 'noopener,noreferrer')
        toast(r.message ?? '请先完成平台 LDC 违约金支付，支付后再次点击确认退车')
      } else {
        toast.success('已完成退车并释放车位，违约金记录已写入区块链存证')
        setOpen(false)
        onLeft()
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '退车失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-amber-800 dark:text-amber-300">
          需要退车？（需支付平台违约金 {ldc(platformPenaltyCents)} LDC + 与车主协商违约金）
        </span>
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>
          <LogOut className="size-3.5" />
          {open ? '收起' : '申请退车'}
        </Button>
      </div>
      {open ? (
        <div className="mt-3 flex flex-col gap-2.5 border-t pt-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label className="text-xs">平台违约金（固定）</Label>
              <Input value={`${ldc(platformPenaltyCents)} LDC`} disabled className="h-8 text-xs" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">与车主协商违约金（LDC）</Label>
              <Input
                value={driverPenalty}
                onChange={(e) => setDriverPenalty(e.target.value)}
                placeholder="填写与车主商定的金额，如 5"
                className="h-8 text-xs"
              />
            </div>
          </div>
          <Input
            value={penaltyNote}
            onChange={(e) => setPenaltyNote(e.target.value)}
            placeholder="协商说明（例如：已与车主私信沟通同意退车）"
            className="h-8 text-xs"
          />
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="size-3.5" />
            <span>我已知悉退车需支付平台违约金与车主协商违约金，并同意上链留存记录</span>
          </label>
          <div className="flex justify-end">
            <Button size="sm" variant="destructive" onClick={submitLeave} disabled={busy || !agreed}>
              {busy ? '处理中…' : '确认支付违约金并退车'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function DeliveryAndCompleteSection({
  rideId,
  status,
  deliveryNote,
  deliveredAt,
  isDriver,
  isMember,
  myDeliveryConfirmed,
  onDone,
}: {
  rideId: string
  status: string
  deliveryNote?: string
  deliveredAt?: number | null
  isDriver: boolean
  isMember: boolean
  myDeliveryConfirmed: boolean
  onDone: () => void
}) {
  const [note, setNote] = useState(deliveryNote ?? '')
  const [busy, setBusy] = useState(false)

  if (!['departed', 'completed'].includes(status)) return null

  const submitDeliver = async () => {
    if (!note.trim()) return toast.error('请填写权益发放说明')
    setBusy(true)
    try {
      await carpoolApi.deliverRide(rideId, note.trim())
      toast.success('已标记权益发放并通知全车成员')
      onDone()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const confirmDelivery = async () => {
    setBusy(true)
    try {
      await carpoolApi.confirmDelivery(rideId)
      toast.success('已确认收到权益且可用，欢迎在下方给车主评价')
      onDone()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '确认失败')
    } finally {
      setBusy(false)
    }
  }

  const completeRide = async () => {
    setBusy(true)
    try {
      await carpoolApi.completeRide(rideId)
      toast.success('本周期已标记履约完结并写入区块链存证')
      onDone()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '完结失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <PackageCheck className="size-4 text-primary" />
          <span>发车交付与周期验收</span>
        </div>
        {status === 'completed' ? (
          <Badge className="bg-emerald-600 text-white">已履约完结</Badge>
        ) : isDriver ? (
          <Button size="sm" variant="outline" onClick={completeRide} disabled={busy}>
            标记本周期履约完结
          </Button>
        ) : null}
      </div>

      {deliveredAt ? (
        <div className="rounded bg-background p-2 text-xs">
          <span className="font-medium text-emerald-700 dark:text-emerald-400">
            车主已于 {new Date(deliveredAt).toLocaleString()} 发放权益：
          </span>
          <span>{deliveryNote}</span>
        </div>
      ) : null}

      {isDriver && status === 'departed' ? (
        <div className="flex gap-2">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="填写发放说明（如：已向各成员邮箱发送家庭组邀请）"
            className="h-8 text-xs"
          />
          <Button size="sm" onClick={submitDeliver} disabled={busy}>
            标记已发放
          </Button>
        </div>
      ) : null}

      {isMember && status === 'departed' ? (
        <div className="flex items-center justify-between gap-2">
          {myDeliveryConfirmed ? (
            <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3.5" />
              你已确认收到权益且可用
            </span>
          ) : (
            <>
              <span className="text-muted-foreground">收到车主发放的权益并验证可用后，请点击确认验收：</span>
              <Button size="sm" onClick={confirmDelivery} disabled={busy}>
                确认已上车可用
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}

export function BidirectionalReviewSection({
  rideId,
  status,
  isDriver,
  isMember,
  driverId,
  driverUsername,
  members,
  reviews,
  onDone,
}: {
  rideId: string
  status: string
  isDriver: boolean
  isMember: boolean
  driverId: number
  driverUsername: string
  members: CarpoolMember[]
  reviews: CarpoolReview[]
  onDone: () => void
}) {
  const [targetUserId, setTargetUserId] = useState<number>(isDriver ? (members[0]?.user_id ?? 0) : driverId)
  const [rating, setRating] = useState(5)
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)

  if (!['departed', 'completed'].includes(status)) return null

  const quickTags = isDriver ? RIDER_TAGS : DRIVER_TAGS
  const toggleTag = (tag: string) =>
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]))

  const submitReview = async () => {
    const target = isDriver ? targetUserId || members[0]?.user_id : driverId
    if (!target) return toast.error('请选择要评价的成员')
    setBusy(true)
    try {
      await carpoolApi.submitReview(rideId, {
        target_user_id: target,
        rating,
        tags: selectedTags,
        comment: comment.trim(),
      })
      toast.success('评价已提交，将同步体现在对方个人资料与信用评级中')
      setComment('')
      setSelectedTags([])
      onDone()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '评价失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3 text-xs">
      <div className="flex items-center gap-1.5 text-sm font-medium">
        <Star className="size-4 text-amber-500" />
        <span>双向互评（成员评车主 / 车主评成员 · 计入个人主页与信用等级）</span>
      </div>

      {(isDriver && members.length > 0) || isMember ? (
        <div className="flex flex-col gap-2 rounded-md bg-muted/30 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {isDriver ? (
              <div className="flex items-center gap-2">
                <Label className="text-xs">评价成员：</Label>
                <select
                  className="h-7 rounded border bg-background px-2 text-xs"
                  value={targetUserId || members[0]?.user_id || ''}
                  onChange={(e) => setTargetUserId(Number(e.target.value))}
                >
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      #{m.seat_no} {m.username}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <span className="font-medium">评价车主：{driverUsername}</span>
            )}
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setRating(s)}
                  className={`p-0.5 ${s <= rating ? 'text-amber-500' : 'text-muted-foreground/40'}`}
                >
                  <Star className="size-4 fill-current" />
                </button>
              ))}
              <span className="ml-1 font-medium">{rating} 星</span>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {quickTags.map((tag) => (
              <Button
                key={tag}
                type="button"
                size="sm"
                variant={selectedTags.includes(tag) ? 'default' : 'outline'}
                className="h-6 px-2 text-[11px]"
                onClick={() => toggleTag(tag)}
              >
                {tag}
              </Button>
            ))}
          </div>

          <div className="flex gap-2">
            <Textarea
              rows={2}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="写下你的真实拼车履约体验（可选）"
              className="text-xs"
            />
          </div>
          <div className="flex justify-end">
            <Button size="sm" onClick={submitReview} disabled={busy}>
              {busy ? '提交中…' : '提交评价'}
            </Button>
          </div>
        </div>
      ) : null}

      {reviews.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {reviews.map((rv) => (
            <div key={rv.id} className="rounded-md bg-muted/20 p-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span>
                  <strong>{rv.reviewer_username}</strong> 评价 <strong>{rv.target_username}</strong>（
                  {rv.role === 'rider_to_driver' ? '成员评车主' : '车主评成员'}）
                </span>
                <span className="font-medium text-amber-600">{'★'.repeat(rv.rating)}</span>
              </div>
              {rv.comment ? <p className="mt-1 text-muted-foreground">{rv.comment}</p> : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground">暂无互评记录</p>
      )}
    </div>
  )
}

export function InSiteCarpoolDmBox({
  rideId,
  isDriver,
  members,
  driverUsername,
}: {
  rideId: string
  isDriver: boolean
  members: CarpoolMember[]
  driverUsername: string
}) {
  const [recipientId, setRecipientId] = useState<number>(members[0]?.user_id ?? 0)
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)

  if (isDriver && members.length === 0) return null

  const send = async () => {
    if (!content.trim()) return toast.error('请输入站内私信内容')
    setBusy(true)
    try {
      await carpoolApi.sendMessage(rideId, {
        recipient_id: isDriver ? recipientId || members[0]?.user_id : undefined,
        content: content.trim(),
      })
      toast.success('已发送 DO Exchange 站内私信（沟通已留痕）')
      setContent('')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发送失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <MessageSquare className="size-4 text-primary" />
          站内私信直连（无需暴露外部隐私账号 · 全程留痕）
        </span>
        {isDriver ? (
          <select
            className="h-7 rounded border bg-background px-2 text-xs"
            value={recipientId || members[0]?.user_id || ''}
            onChange={(e) => setRecipientId(Number(e.target.value))}
          >
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                发给成员：#{m.seat_no} {m.username}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-muted-foreground">收件人：车主 {driverUsername}</span>
        )}
      </div>
      <div className="flex gap-2">
        <Input
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="输入要沟通的内容，对方将在站内消息中心即时收到…"
          className="h-8 text-xs"
        />
        <Button size="sm" onClick={send} disabled={busy}>
          <Send className="size-3.5" />
          发送
        </Button>
      </div>
    </div>
  )
}
