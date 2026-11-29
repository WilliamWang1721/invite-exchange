import { useEffect, useState } from 'react'
import { AlertTriangle, Check, Coins, Send, X } from 'lucide-react'
import { toast } from 'sonner'

import { CopyButton } from '@/components/copy-button'
import { PaidBuyDialog } from '@/components/paid-buy-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { UserLink } from '@/components/user-profile-dialog'
import { ApiError, ldc, timeAgo } from '@/lib/api'
import { extrasApi, type PaidOrder } from '@/lib/extras-api'

const STATUS_LABEL: Record<PaidOrder['status'], { text: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }> = {
  pending_payment: { text: '待买家直付', variant: 'outline' },
  buyer_paid: { text: '买家已付 · 待分享者放码', variant: 'default' },
  completed: { text: '已完成放码', variant: 'secondary' },
  canceled: { text: '已取消', variant: 'outline' },
  disputed: { text: '争议处理中', variant: 'destructive' },
}

/** 「我的 → 付费直付订单」：统一管理我作为分享者待确认放码、以及我作为买家直付购买的订单 */
export function PaidOrdersPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [asBuyer, setAsBuyer] = useState<PaidOrder[] | null>(null)
  const [asSharer, setAsSharer] = useState<PaidOrder[] | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [payOrder, setPayOrder] = useState<PaidOrder | null>(null)

  useEffect(() => {
    let cancelled = false
    extrasApi
      .myPaidOrders()
      .then((r) => {
        if (!cancelled) {
          setAsBuyer(r.as_buyer)
          setAsSharer(r.as_sharer)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAsBuyer([])
          setAsSharer([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [version])

  const confirmOrder = async (id: string) => {
    setBusyId(id)
    try {
      await extrasApi.confirmPaidOrder(id)
      toast('已确认收款并自动将邀请码发放给买家')
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '放码失败')
    } finally {
      setBusyId(null)
    }
  }

  const cancelOrder = async (id: string) => {
    setBusyId(id)
    try {
      await extrasApi.cancelPaidOrder(id)
      toast('已取消订单并释放锁码')
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '取消失败')
    } finally {
      setBusyId(null)
    }
  }

  const disputeOrder = async (id: string) => {
    setBusyId(id)
    try {
      await extrasApi.disputePaidOrder(id, '未收到对应直付款，请管理员协助核实')
      toast('已提交争议工单给管理员，请保留收付款记录')
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '提交争议失败')
    } finally {
      setBusyId(null)
    }
  }

  if (asBuyer === null || asSharer === null) {
    return <Skeleton className="h-36 w-full" />
  }

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Coins className="size-4 text-amber-600" />
            我收到的付费直付订单（作为分享者）
          </CardTitle>
          <CardDescription>买家直接向你的收款账户付款后，请核实到账并点击「确认收款并放码」。</CardDescription>
        </CardHeader>
        <CardContent>
          {asSharer.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">暂无收到的付费直付订单。</p>
          ) : (
            <div className="flex flex-col gap-3">
              {asSharer.map((o) => {
                const st = STATUS_LABEL[o.status]
                return (
                  <div key={o.id} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{o.product}</span>
                      <Badge variant="outline">{ldc(o.price_cents)} LDC</Badge>
                      <Badge variant={st.variant}>{st.text}</Badge>
                      <span className="ml-auto text-xs text-muted-foreground">{timeAgo(o.created_at)}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      {o.buyer_username ? (
                        <span className="inline-flex items-center gap-1">
                          买家：<UserLink username={o.buyer_username} avatar={o.buyer_avatar ?? null} size="xs" />
                        </span>
                      ) : null}
                      {o.buyer_note ? <span className="text-foreground">买家付款备注：{o.buyer_note}</span> : null}
                    </div>
                    {o.status === 'buyer_paid' || o.status === 'pending_payment' ? (
                      <div className="flex flex-wrap justify-end gap-2 pt-1">
                        {o.status === 'buyer_paid' ? (
                          <Button size="sm" variant="outline" disabled={busyId === o.id} onClick={() => disputeOrder(o.id)}>
                            <AlertTriangle className="size-3.5" />
                            未收到款（申诉）
                          </Button>
                        ) : null}
                        <Button size="sm" disabled={busyId === o.id} onClick={() => confirmOrder(o.id)}>
                          <Check className="size-3.5" />
                          {busyId === o.id ? '处理中…' : '确认已收款并放码'}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>我发起的付费直付订单（作为买家）</CardTitle>
          <CardDescription>分享者确认收款后，邀请码会直接显示在下方并同步到「我领到的」。</CardDescription>
        </CardHeader>
        <CardContent>
          {asBuyer.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">暂无发起的付费直付订单。</p>
          ) : (
            <div className="flex flex-col gap-3">
              {asBuyer.map((o) => {
                const st = STATUS_LABEL[o.status]
                return (
                  <div key={o.id} className="flex flex-col gap-2 rounded-lg border p-3.5 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{o.product}</span>
                      <Badge variant="outline">{ldc(o.price_cents)} LDC</Badge>
                      <Badge variant={st.variant}>{st.text}</Badge>
                      <span className="ml-auto text-xs text-muted-foreground">{timeAgo(o.created_at)}</span>
                    </div>
                    {o.sharer_username ? (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        收款分享者：<UserLink username={o.sharer_username} avatar={o.sharer_avatar ?? null} size="xs" />
                      </div>
                    ) : null}
                    {o.status === 'completed' && o.code ? (
                      <div className="flex flex-wrap items-center gap-2 rounded bg-muted/40 px-2.5 py-1.5">
                        <code className="break-all font-mono text-xs">{o.code}</code>
                        <CopyButton value={o.code} />
                      </div>
                    ) : null}
                    {o.status === 'pending_payment' ? (
                      <div className="flex flex-wrap justify-end gap-2 pt-1">
                        <Button size="sm" variant="outline" disabled={busyId === o.id} onClick={() => cancelOrder(o.id)}>
                          <X className="size-3.5" />
                          取消订单
                        </Button>
                        <Button size="sm" onClick={() => setPayOrder(o)}>
                          <Send className="size-3.5" />
                          查看收款信息并付款
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <PaidBuyDialog order={payOrder} onClose={() => setPayOrder(null)} onChanged={onChanged} />
    </div>
  )
}
