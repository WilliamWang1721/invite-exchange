import { useEffect, useRef, useState } from 'react'
import { BellRing, Repeat, Timer, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { CopyButton } from '@/components/copy-button'
import { CodeExpiry, RedeemCountdown } from '@/components/redeem-countdown'
import { api, ApiError, type QueueOffer, type QueueServed, type RelayNotice, type User } from '@/lib/api'
import { chime, unlockAudio } from '@/lib/queue-alerts'

const POLL_MS = 15_000

function seenKey(userId: number) {
  return `queue-served-seen:${userId}`
}

function readSeen(userId: number): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(seenKey(userId)) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

function markSeen(userId: number, ids: string[]) {
  const seen = readSeen(userId)
  ids.forEach((id) => seen.add(id))
  localStorage.setItem(seenKey(userId), JSON.stringify([...seen].slice(-100)))
}

function notify(title: string, body: string) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return
  try {
    new Notification(title, { body })
  } catch {
    // 有的手机浏览器不能直接 new Notification
  }
}

function clock(t: number) {
  return new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function left(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return m > 0 ? `${m} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`
}

const ldc = (cents: number) => (cents / 100).toFixed(2).replace(/\.?0+$/, '')

// 付款核对的通知（不是退款）：late_paid = 付了钱但当时没记上，现在补记好了；paid_mismatch = LDC 实收金额和单子对不上，等管理员核对
const isPayNotice = (n: RelayNotice) => n.kind === 'late_paid' || n.kind === 'paid_mismatch'

function payNoticeState(n: RelayNotice) {
  if (n.kind === 'paid_mismatch') return '这笔押金还没记上。管理员会核对后处理，不用重复付款'
  if (n.deposit_status === 'paid') return '已付，可以去广场领码了（排队的会按顺序给你发码）'
  if (n.deposit_status === 'used') return '已用这笔押金领到码'
  if (n.deposit_status === 'refunded') return '已退回'
  return '已补记'
}

function noticeReason(n: RelayNotice) {
  if (n.kind === 'late_paid')
    return '你付的押金当时没被系统及时记上，所以领码时还提示要付押金。系统已经向 LINUX DO Credit 核对过，确认你付了，已经补记为已付。抱歉耽误你了。'
  if (n.kind === 'paid_mismatch')
    return 'LINUX DO Credit 显示你付了款，但金额和押金单上的不一致，系统没有自动记上。管理员会核对并处理，你的钱不会丢。'
  if (n.kind === 'chains_dead')
    return '这个产品的接力链全部断了（领到码的人都没有把自己的码放回来），排队和押金暂时用不上，所以系统自动把押金退给你。'
  if (n.kind === 'idle') return '你付的押金一直没用上（没在排队，也没用它领码），所以系统自动把押金退给你。'
  return '系统自动把这笔押金退给你。'
}

function noticeState(n: RelayNotice) {
  if (n.deposit_status === 'refunded')
    return `已退回${n.refunded_at ? `（${new Date(n.refunded_at).toLocaleString('zh-CN', { hour12: false })}）` : ''}`
  return '正在退回。如果这次没退成，系统会自动重试，你不用做什么'
}

/**
 * 排队中时每隔一会儿看一次有没有排到。排到了：响铃、系统通知、弹窗，限时点「领取」；
 * 剩三分之一时间时再提醒一次；超时没领告诉 TA 是排回队尾还是被移出了队列。
 * 系统自动退了押金（链全断、押金一直没用上）时弹出通知，写清楚为什么退、退多少、退到哪。
 */
export function QueueWatcher({
  user,
  version,
  onServed,
  onGoShare,
}: {
  user: User | null
  version: number
  onServed: () => void
  onGoShare: () => void
}) {
  const [shown, setShown] = useState<QueueServed[]>([])
  const [offers, setOffers] = useState<QueueOffer[]>([])
  const [notices, setNotices] = useState<RelayNotice[]>([])
  const [offerOpen, setOfferOpen] = useState(true)
  const [claiming, setClaiming] = useState(false)
  const [extraMinutes, setExtraMinutes] = useState(0)
  const [tickNow, setTickNow] = useState(() => Date.now())
  const onServedRef = useRef(onServed)
  const pollRef = useRef<() => void>(() => {})
  const offersRef = useRef<QueueOffer[]>([])
  useEffect(() => {
    onServedRef.current = onServed
  }, [onServed])

  useEffect(() => {
    window.addEventListener('pointerdown', unlockAudio, { once: true })
    return () => window.removeEventListener('pointerdown', unlockAudio)
  }, [])

  useEffect(() => {
    if (!user) return
    let stopped = false
    let active = false
    let last = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const tick = async () => {
      clearTimeout(timer)
      try {
        // 网页在后台时少查：每次轮询改成 1 分钟（排到了等领取时不放慢）
        if (active && !offersRef.current.length && document.visibilityState === 'hidden' && Date.now() - last < 60_000) {
          timer = setTimeout(tick, POLL_MS)
          return
        }
        last = Date.now()
        const r = await api.myQueue()
        if (stopped) return
        setExtraMinutes(r.redeem_extra_minutes)

        // 新排到的：响铃、通知、弹窗
        const seen = readSeen(user.id)
        const freshOffers = r.offers.filter((o) => !seen.has(`offer:${o.id}`))
        if (freshOffers.length) {
          markSeen(user.id, freshOffers.map((o) => `offer:${o.id}`))
          chime()
          for (const o of freshOffers) {
            notify(`轮到你了：${o.product}`, `请在 ${clock(o.expires_at)} 前回到网页点「领取」，超时会转给下一位`)
          }
          setOfferOpen(true)
        }
        offersRef.current = r.offers
        setOffers(r.offers)

        // 超时没领的：告诉一次
        const freshMissed = r.missed.filter((m) => !seen.has(`missed:${m.id}`))
        if (freshMissed.length) {
          markSeen(user.id, freshMissed.map((m) => `missed:${m.id}`))
          for (const m of freshMissed) {
            toast.warning(
              m.still_queued
                ? `${m.product}：排到了但超时没领，码已转给下一位，你排回了队尾`
                : `${m.product}：两次排到都没领，已移出队列。押金还在，可以有码时直接领，或在「我的」里退回；一直没用上系统也会自动退回`,
              { duration: 15_000 },
            )
          }
          onServedRef.current()
        }

        // 系统自动退押金的通知：新来的发一次系统通知，弹窗一直留到点「知道了」
        const freshNotices = (r.notices ?? []).filter((n) => !seen.has(`notice:${n.id}`))
        if (freshNotices.length) {
          markSeen(user.id, freshNotices.map((n) => `notice:${n.id}`))
          for (const n of freshNotices) notify(`押金自动退回：${n.product}`, n.simulated ? '模拟押金已退回，未发生真实 LDC 退款' : `${ldc(n.amount_cents)} LDC 原路退回你的 LINUX DO Credit 账户`)
          onServedRef.current()
        }
        setNotices(r.notices ?? [])

        // 以前自动发的码（旧版本）也照样弹窗
        const fresh = r.served.filter((s) => !seen.has(s.id))
        if (fresh.length) {
          markSeen(user.id, fresh.map((s) => s.id))
          setShown((cur) => [...cur, ...fresh.filter((f) => !cur.some((c) => c.id === f.id))])
          onServedRef.current()
        }
        active = r.waiting.length > 0 || r.offers.length > 0
        if (active) timer = setTimeout(tick, POLL_MS)
      } catch {
        if (!stopped) timer = setTimeout(tick, POLL_MS * 2)
      }
    }
    pollRef.current = () => void tick()
    const onVisible = () => {
      // 只有在排队时，切回网页才马上查一次
      if (active && document.visibilityState === 'visible') void tick()
    }
    void tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [user, version])

  const offer = offers[0] ?? null

  // 倒计时；剩三分之一时间时再提醒一次；到点后重新查一次
  useEffect(() => {
    if (!offer || !user) return
    const id = setInterval(() => {
      const t = Date.now()
      setTickNow(t)
      const window = offer.expires_at - offer.offered_at
      const key = `remind:${offer.id}`
      if (offer.expires_at - t <= window / 3 && offer.expires_at > t && !readSeen(user.id).has(key)) {
        markSeen(user.id, [key])
        chime()
        notify(`快超时了：${offer.product}`, `还剩 ${left(offer.expires_at - t)}，超时这个码就转给下一位了`)
        setOfferOpen(true)
      }
      if (t >= offer.expires_at) pollRef.current()
    }, 1000)
    return () => clearInterval(id)
  }, [offer, user])

  const claim = async () => {
    if (!offer) return
    setClaiming(true)
    try {
      const r = await api.claimQueueOffer(offer.id)
      if (user) markSeen(user.id, [r.claim.id])
      setOffers((cur) => cur.filter((o) => o.id !== offer.id))
      offersRef.current = offersRef.current.filter((o) => o.id !== offer.id)
      setExtraMinutes(r.redeem_extra_minutes)
      setShown((cur) => [
        ...cur,
        {
          id: r.claim.id,
          claim_id: r.claim.id,
          product: r.claim.product,
          code: r.claim.code,
          claimed_at: r.claim.claimed_at,
          redeem_by: r.claim.redeem_by,
          expires_at: r.claim.expires_at,
        },
      ])
      onServedRef.current()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '领取失败，请再试一次')
      pollRef.current()
    } finally {
      setClaiming(false)
    }
  }

  const notice = notices[0] ?? null
  const readNotice = (n: RelayNotice) => {
    setNotices((cur) => cur.filter((x) => x.id !== n.id))
    api.readNotice(n.id).catch(() => {})
  }

  const current = shown[0] ?? null
  const close = () => setShown((cur) => cur.slice(1))
  const remaining = offer ? offer.expires_at - tickNow : 0

  return (
    <>
      {offer && !offerOpen && !current ? (
        <div className="fixed inset-x-0 bottom-4 z-50 mx-auto w-[min(100%-2rem,32rem)]">
          <Alert className="shadow-lg">
            <BellRing />
            <AlertTitle>轮到你了：{offer.product}</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>还剩 {left(remaining)}，超时转给下一位</span>
              <Button size="sm" onClick={() => setOfferOpen(true)}>
                去领取
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      <Dialog open={!!offer && offerOpen && !current} onOpenChange={(o) => !o && !claiming && setOfferOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BellRing className="size-5" />
              轮到你了：{offer?.product}
            </DialogTitle>
            <DialogDescription>
              码已经给你留好了。请在 {offer ? clock(offer.expires_at) : ''} 前点「领取」，并尽快完成兑换。
            </DialogDescription>
          </DialogHeader>
          <Alert>
            <Timer />
            <AlertTitle>还剩 {left(remaining)}</AlertTitle>
            <AlertDescription>
              超时没领，这个码会转给下一位，你排回队尾；第二次超时会被移出队列。
              {extraMinutes > 0 ? ` 排队领到的码，兑换时间比普通领取多给 ${extraMinutes} 分钟。` : ''}
            </AlertDescription>
          </Alert>
          <DialogFooter>
            <Button variant="outline" disabled={claiming} onClick={() => setOfferOpen(false)}>
              稍后
            </Button>
            <Button disabled={claiming || remaining <= 0} onClick={claim}>
              {claiming ? '领取中…' : '领取'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!notice && !offer && !current} onOpenChange={(o) => !o && notice && readNotice(notice)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Undo2 className="size-5" />
              {notice && isPayNotice(notice)
                ? `${notice.kind === 'late_paid' ? '押金已补记' : '押金付款待核对'}：${notice.product}`
                : `押金${notice?.deposit_status === 'refunded' ? '已' : '正在'}自动退回：${notice?.product ?? ''}`}
            </DialogTitle>
            <DialogDescription>{notice ? noticeReason(notice) : ''}</DialogDescription>
          </DialogHeader>
          {notice && isPayNotice(notice) ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">押金</dt>
              <dd className="font-medium">{ldc(notice.amount_cents)} LDC</dd>
              <dt className="text-muted-foreground">现在</dt>
              <dd>{payNoticeState(notice)}</dd>
            </dl>
          ) : notice ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">退多少</dt>
              <dd className="font-medium">{ldc(notice.amount_cents)} LDC（押金全额）</dd>
              <dt className="text-muted-foreground">退到哪</dt>
              <dd>{notice.simulated ? '模拟押金已退回，未发生真实 LDC 退款' : '原路退回你付押金时用的 LINUX DO Credit 账户'}</dd>
              <dt className="text-muted-foreground">进度</dt>
              <dd>{noticeState(notice)}</dd>
            </dl>
          ) : null}
          <DialogFooter>
            <Button onClick={() => notice && readNotice(notice)}>知道了</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!current} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BellRing className="size-5" />
              领到了：{current?.product}
            </DialogTitle>
            <DialogDescription>
              请马上去兑换，随时可以在「我的 → 我领到的」里找回这个码。
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input readOnly value={current?.code ?? ''} className="font-mono" onFocus={(e) => e.target.select()} />
            <CopyButton value={current?.code ?? ''} />
          </div>
          <RedeemCountdown by={current?.redeem_by ?? null} variant="alert" />
          <CodeExpiry at={current?.expires_at} />
          <Alert>
            <Repeat />
            <AlertTitle>记得接力，押金才能退回</AlertTitle>
            <AlertDescription>
              注册好以后，把你自己的 {current?.product} 邀请码放进分享。它被别人领走、过了观察期没人反馈无效，排队押金会全部原路退回。
            </AlertDescription>
          </Alert>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                close()
                onGoShare()
              }}
            >
              去放回我的码
            </Button>
            <Button onClick={close}>好的</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
