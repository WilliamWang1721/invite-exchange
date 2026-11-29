import { useState } from 'react'
import { Coins, Copy, ExternalLink, Send, X } from 'lucide-react'
import { toast } from 'sonner'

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
import { UserLink } from '@/components/user-profile-dialog'
import { ApiError, ldc, timeUntil } from '@/lib/api'
import { extrasApi, type PaidOrder } from '@/lib/extras-api'

/** 广场付费邀请码 P2P 直付弹窗：使用分享者的 LDC 商户直付链接，买家直接支付后通知分享者放码（平台不中转资金） */
export function PaidBuyDialog({
  order,
  onClose,
  onChanged,
}: {
  order: PaidOrder | null
  onClose: () => void
  onChanged: () => void
}) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const copyPayment = async () => {
    if (!order) return
    try {
      await navigator.clipboard.writeText(order.pay_url || order.payment_info)
      toast(order.pay_url ? '已复制 LDC 直付链接' : '已复制分享者收款信息')
    } catch {
      toast.error('复制失败，请手动选中复制')
    }
  }

  const markPaid = async () => {
    if (!order) return
    setBusy(true)
    try {
      await extrasApi.markPaidOrderPaid(order.id, note.trim() || undefined)
      toast('已标记付款并通知分享者，分享者确认收款后邀请码会自动发到你的「我的 → 付费直付订单」')
      setNote('')
      onChanged()
      onClose()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '标记付款失败')
    } finally {
      setBusy(false)
    }
  }

  const cancelOrder = async () => {
    if (!order) return
    setBusy(true)
    try {
      await extrasApi.cancelPaidOrder(order.id)
      toast('已取消订单并释放锁定的邀请码')
      setNote('')
      onChanged()
      onClose()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '取消失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!order} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Coins className="size-4 text-amber-600" />
            直接向分享者付款（平台不中转）
          </DialogTitle>
          <DialogDescription>
            {order
              ? `已为你锁定「${order.product}」的 1 个邀请码${order.expires_at > Date.now() ? `（剩余 ${timeUntil(order.expires_at)}自动释放）` : ''}。请通过下方 LINUX DO Credit 直付链接完成支付。`
              : ''}
          </DialogDescription>
        </DialogHeader>

        {order ? (
          <div className="flex flex-col gap-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-amber-50/50 p-3 dark:bg-amber-950/20">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">应付金额：</span>
                <span className="text-lg font-bold tabular-nums text-amber-700 dark:text-amber-400">
                  {ldc(order.price_cents)} LDC
                </span>
              </div>
              {order.sharer_username ? (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>收款分享者：</span>
                  <UserLink username={order.sharer_username} avatar={order.sharer_avatar ?? null} size="xs" />
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label>LINUX DO Credit 商户直付</Label>
                <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={copyPayment}>
                  <Copy className="size-3.5" />
                  {order.pay_url ? '复制直付链接' : '复制收款信息'}
                </Button>
              </div>
              <div className="whitespace-pre-wrap break-all rounded-lg border bg-muted/40 p-3 font-mono text-xs text-foreground">
                {order.payment_info}
              </div>
              {order.pay_url && order.status === 'pending_payment' ? (
                <Button asChild className="w-full">
                  <a href={order.pay_url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-4" />
                    前往 LINUX DO Credit 付款（{ldc(order.price_cents)} LDC）
                  </a>
                </Button>
              ) : null}
            </div>

            {order.status === 'buyer_paid' ? (
              <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                <Badge variant="secondary" className="mb-1">已标记付款 · 等待分享者确认放码</Badge>
                <p>已向分享者发送站内弹窗通知，对方确认收款后邀请码会自动发放到你的「我的 → 付费直付订单」和「我领到的」。</p>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="paid-buyer-note">付款备注（选填，例如 LDC 订单号后四位）</Label>
                <Input
                  id="paid-buyer-note"
                  maxLength={200}
                  placeholder="付款完成后可填入订单号后四位，方便分享者核对"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            )}
          </div>
        ) : null}

        <DialogFooter className="flex-wrap gap-2">
          {order?.status === 'pending_payment' ? (
            <>
              <Button variant="outline" onClick={cancelOrder} disabled={busy}>
                <X className="size-3.5" />
                取消订单
              </Button>
              <Button onClick={markPaid} disabled={busy}>
                <Send className="size-3.5" />
                {busy ? '提交中…' : '我已直接付款，通知分享者放码'}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={onClose}>
              关闭
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
