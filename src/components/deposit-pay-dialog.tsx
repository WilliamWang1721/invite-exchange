import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, LogOut } from 'lucide-react'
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

import { api, ApiError, ldc, type NewClaim, type Product } from '@/lib/api'
import { goPay, MAPP } from '@/lib/mapp'

const AUTO_REVEAL_SECONDS = 10
const POLL_INTERVAL_MS = 2500

type Phase = 'confirm' | 'waiting' | 'countdown' | 'claiming'

// 接力押金付款弹窗：点击付款后保持弹窗，付款到账后显示加载页与 10 秒倒计时，自动领取并展示邀请码
export function DepositPayDialog({
  product,
  onClose,
  onChanged,
  onClaimed,
}: {
  product: Product | null
  onClose: () => void
  onChanged: () => void
  onClaimed: (claim: NewClaim) => void
}) {
  const [phase, setPhase] = useState<Phase>('confirm')
  const [paying, setPaying] = useState(false)
  const [checking, setChecking] = useState(false)
  const [orderId, setOrderId] = useState<string | null>(null)
  const [payUrl, setPayUrl] = useState<string | null>(null)
  const [countdown, setCountdown] = useState(AUTO_REVEAL_SECONDS)
  const cancelledRef = useRef(false)
  const claimedRef = useRef(false)
  const callbacksRef = useRef({ onClose, onChanged, onClaimed })
  callbacksRef.current = { onClose, onChanged, onClaimed }

  // 每次打开或切换产品时重置状态
  useEffect(() => {
    cancelledRef.current = false
    claimedRef.current = false
    setPhase('confirm')
    setPaying(false)
    setChecking(false)
    setOrderId(null)
    setPayUrl(null)
    setCountdown(AUTO_REVEAL_SECONDS)
    return () => {
      cancelledRef.current = true
    }
  }, [product?.key])

  const handleExit = useCallback(() => {
    if (phase === 'claiming') return
    cancelledRef.current = true
    callbacksRef.current.onClose()
  }, [phase])

  // 检查押金是否已到账
  const checkPaid = useCallback(
    async (manual = false) => {
      if (!orderId || cancelledRef.current) return
      if (manual) setChecking(true)
      try {
        const r = await api.myDeposits()
        if (cancelledRef.current) return
        const paid = r.deposits.find((d) => d.id === orderId && d.status === 'paid')
        if (paid) {
          callbacksRef.current.onChanged()
          setCountdown(AUTO_REVEAL_SECONDS)
          setPhase('countdown')
        } else if (manual) {
          toast('暂未收到付款确认，请完成付款后稍等几秒再试')
        }
      } catch {
        if (manual) toast.error('查询付款状态失败，请稍后再试')
      } finally {
        if (manual) setChecking(false)
      }
    },
    [orderId],
  )

  // 等待付款阶段：定时轮询 + 切回页面/微应用到账事件时立即检查
  useEffect(() => {
    if (!product || phase !== 'waiting' || !orderId) return
    const timer = window.setInterval(() => {
      void checkPaid(false)
    }, POLL_INTERVAL_MS)
    const onCheck = () => {
      void checkPaid(false)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkPaid(false)
    }
    window.addEventListener('focus', onCheck)
    document.addEventListener('visibilitychange', onVisible)
    if (MAPP) window.addEventListener('mapp:refresh', onCheck)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onCheck)
      document.removeEventListener('visibilitychange', onVisible)
      if (MAPP) window.removeEventListener('mapp:refresh', onCheck)
    }
  }, [product, phase, orderId, checkPaid])

  // 付款成功后的 10 秒倒计时，归零后自动领取并展示邀请码
  useEffect(() => {
    if (!product || phase !== 'countdown') return
    if (countdown <= 0) {
      if (claimedRef.current) return
      claimedRef.current = true
      setPhase('claiming')
      api
        .claim(product.key)
        .then((r) => {
          if (cancelledRef.current) return
          callbacksRef.current.onChanged()
          callbacksRef.current.onClose()
          callbacksRef.current.onClaimed(r.claim)
        })
        .catch((e) => {
          if (cancelledRef.current) return
          toast.error(e instanceof ApiError ? e.message : '自动获取邀请码失败，请回到广场点击「领一个」')
          callbacksRef.current.onChanged()
          callbacksRef.current.onClose()
        })
      return
    }
    const timer = window.setTimeout(() => {
      setCountdown((prev) => prev - 1)
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [product, phase, countdown])

  // 发起付款：网页端在新标签页打开付款页，当前页保持弹窗等待到账
  const doPay = async () => {
    if (!product) return
    setPaying(true)
    try {
      const r = await api.payDeposit(product.key)
      setOrderId(r.id)
      setPayUrl(r.url ?? null)
      if (MAPP) {
        await goPay(r)
      } else if (r.url) {
        const opened = window.open(r.url, '_blank', 'noopener,noreferrer')
        if (!opened) {
          toast('浏览器拦截了新窗口，请点击弹窗里的「打开付款页面」继续付款')
        }
      }
      setPhase('waiting')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'has_deposit') {
        callbacksRef.current.onClose()
        callbacksRef.current.onChanged()
      }
      toast.error(e instanceof ApiError ? e.message : '没打开付款页面')
    } finally {
      setPaying(false)
    }
  }

  const progressPct = Math.round(((AUTO_REVEAL_SECONDS - countdown) / AUTO_REVEAL_SECONDS) * 100)

  return (
    <Dialog open={!!product} onOpenChange={(o) => !o && !paying && handleExit()}>
      <DialogContent>
        {phase === 'confirm' ? (
          <>
            <DialogHeader>
              <DialogTitle>领 {product?.name} 要先付押金</DialogTitle>
              <DialogDescription>
                这是接力产品：领码前通过 LINUX DO Credit 付 {ldc(product?.deposit_cents)} LDC 押金。
              </DialogDescription>
            </DialogHeader>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm text-muted-foreground">
              <li>点击付款后会在新页面打开付款页，当前弹窗会保持打开；付好后倒计时 10 秒自动显示邀请码。</li>
              <li>用领到的码注册后，把你自己的 {product?.name} 邀请码放进分享。</li>
              <li>你的码被别人领走、过了观察期没人反馈无效，押金原路退回。</li>
            </ol>
            <p className="text-sm text-muted-foreground">
              没领到码，或领到的码被确认无效，可以在「我的 → 押金」里自己退回；押金一直没用上，系统也会自动退回并通知你。
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={handleExit} disabled={paying}>
                先不领
              </Button>
              <Button onClick={doPay} disabled={paying}>
                {paying ? '正在打开付款页…' : `去付 ${ldc(product?.deposit_cents)} LDC`}
              </Button>
            </DialogFooter>
          </>
        ) : phase === 'waiting' ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Loader2 className="size-5 animate-spin text-primary" />
                等待付款完成
              </DialogTitle>
              <DialogDescription>
                请在新打开的 LINUX DO Credit 页面完成 {ldc(product?.deposit_cents)} LDC 押金付款，本页会自动检测付款状态。
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-3 rounded-lg border bg-muted/40 px-4 py-6 text-center">
              <Loader2 className="size-8 animate-spin text-primary" />
              <div className="text-sm font-medium">正在等待付款确认…</div>
              <p className="text-xs text-muted-foreground">
                付款完成后将自动进入加载倒计时，10 秒后为你显示 {product?.name} 邀请码内容。
              </p>
              {payUrl && !MAPP ? (
                <Button asChild variant="outline" size="sm" className="mt-1">
                  <a href={payUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />
                    打开付款页面
                  </a>
                </Button>
              ) : null}
            </div>
            <Alert>
              <AlertTriangle className="size-4" />
              <AlertTitle>暂时不想立即查看邀请码？</AlertTitle>
              <AlertDescription>
                如需过会再显示邀请码，可随时点击下方「手动退出」；付好的押金会保留，之后回到广场点击「领一个」即可领取。
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <Button variant="outline" onClick={handleExit}>
                <LogOut />
                手动退出
              </Button>
              <Button onClick={() => void checkPaid(true)} disabled={checking}>
                {checking ? '检查中…' : '我已付款，立即检查'}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="size-5 text-emerald-600 dark:text-emerald-400" />
                付款成功，正在准备邀请码
              </DialogTitle>
              <DialogDescription>
                {product?.name} 的押金已到账，请保持当前窗口打开。
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-primary/40 bg-primary/5 px-5 py-6 text-center">
              <Loader2 className="size-9 animate-spin text-primary" />
              <div className="text-lg font-semibold tracking-tight text-primary">
                {phase === 'claiming'
                  ? '正在获取邀请码内容…'
                  : `倒计时 ${countdown} 秒后自动显示邀请码内容`}
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-primary/15">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-1000 ease-linear"
                  style={{ width: `${phase === 'claiming' ? 100 : progressPct}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {phase === 'claiming'
                  ? '即将为你打开邀请码展示窗口，请稍候…'
                  : '倒计时结束后将自动为你领取并弹出邀请码内容'}
              </p>
            </div>
            <Alert>
              <AlertTriangle className="size-4" />
              <AlertTitle>如需要过会再显示邀请码，请手动退出</AlertTitle>
              <AlertDescription>
                如果你现在不方便使用邀请码，请点击下方「手动退出」关闭弹窗，以防后面找不到邀请码展示页面。押金会为你保留，稍后可随时在广场点击「领一个」查看。
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <Button variant="outline" onClick={handleExit} disabled={phase === 'claiming'}>
                <LogOut />
                手动退出
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
