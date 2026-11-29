import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, Clock, Coins, Heart, Hourglass, Inbox, Link2, Repeat, ShieldCheck, UserRound, Users } from 'lucide-react'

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
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { api, ldc, timeAgo, type Chain, type Product } from '@/lib/api'

/** 产品完整详情弹窗：完整描述、规则与押金/奖励/有效期、实时余量统计 + 接力链可视化 + 直接领取操作 */
export function ChainDialog({
  product,
  onClose,
  action,
}: {
  product: Product | null
  onClose: () => void
  action?: ReactNode
}) {
  const [data, setData] = useState<{ key: string; chains: Chain[]; relays: number } | null>(null)
  const key = product?.key ?? null
  const isRelay = product?.deposit_base_cents !== null && product?.deposit_base_cents !== undefined

  useEffect(() => {
    if (!key || !isRelay) return
    let live = true
    api
      .chains(key)
      .then((r) => live && setData({ key, ...r }))
      .catch(() => live && setData({ key, chains: [], relays: 0 }))
    return () => {
      live = false
    }
  }, [key, isRelay])

  const ready = data && data.key === key ? data : null

  return (
    <Dialog open={!!product} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span>{product?.name}</span>
            {product ? (
              <Badge variant={product.available > 0 ? 'default' : 'secondary'}>
                {product.available > 0
                  ? product.mode === 'multi'
                    ? `剩 ${product.available} 次`
                    : `可领 ${product.available}`
                  : '已领完'}
              </Badge>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            {product?.last_shared_at
              ? `最近分享于 ${timeAgo(product.last_shared_at)}`
              : '还没有人分享，欢迎来当第一个分享者'}
          </DialogDescription>
        </DialogHeader>

        {product ? (
          <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto pr-1 text-sm">
            {/* 完整描述（不截断） */}
            {product.description ? (
              <div className="whitespace-pre-wrap rounded-lg border bg-muted/30 p-3 text-foreground">
                {product.description}
              </div>
            ) : null}

            {/* 实时统计概览 */}
            <div className={`grid gap-2 ${isRelay ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
              <div className="rounded-lg border p-2.5 text-center">
                <div className="text-lg font-semibold tabular-nums">{product.available}</div>
                <div className="text-xs text-muted-foreground">{product.mode === 'multi' ? '剩余可用次数' : '池中可领'}</div>
              </div>
              <div className="rounded-lg border p-2.5 text-center">
                <div className="text-lg font-semibold tabular-nums">{product.claimed}</div>
                <div className="text-xs text-muted-foreground">累计已送出</div>
              </div>
              {isRelay ? (
                <>
                  <div className="rounded-lg border p-2.5 text-center">
                    <div className="text-lg font-semibold tabular-nums">{product.relay_chains}</div>
                    <div className="text-xs text-muted-foreground">运行接力链</div>
                  </div>
                  <div className="rounded-lg border p-2.5 text-center">
                    <div className="text-lg font-semibold tabular-nums">{product.queue_count}</div>
                    <div className="text-xs text-muted-foreground">当前排队人数</div>
                  </div>
                </>
              ) : (
                <div className="rounded-lg border p-2.5 text-center">
                  <div className="text-lg font-semibold tabular-nums">{product.available_codes}</div>
                  <div className="text-xs text-muted-foreground">在池码数</div>
                </div>
              )}
            </div>

            {/* 规则与参数详情 */}
            <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">
                  {product.mode === 'multi' ? `一码多用 · 每码最多 ${product.max_uses} 人` : '一次性码'}
                </Badge>
                {product.min_trust_level > 0 ? (
                  <Badge variant="outline">
                    <ShieldCheck className="size-3" />
                    最低 LINUX DO {product.min_trust_level} 级
                  </Badge>
                ) : (
                  <Badge variant="outline">不限信任等级</Badge>
                )}
                {product.max_codes_per_user ? (
                  <Badge variant="outline">每人最多分享 {product.max_codes_per_user} 个</Badge>
                ) : null}
                {(product.paid_price_cents ?? 0) > 0 ? (
                  <Badge variant="outline" className="border-amber-500/60 text-amber-700 dark:text-amber-400">
                    付费直付{' '}
                    {product.price_adjust_allowed
                      ? `${ldc(product.price_adjust_min_cents ?? product.paid_price_cents)}~${ldc(product.price_adjust_max_cents ?? product.paid_price_cents)}`
                      : ldc(product.paid_price_cents)}{' '}
                    LDC
                  </Badge>
                ) : null}
                {product.expiry_mode && product.expiry_mode !== 'none' ? (
                  <Badge variant="outline">
                    <Clock className="size-3" />
                    有效期：{product.expiry_mode === 'required' ? '必填（过期自动销毁）' : '选填'}
                    {product.expiry_duration_hours ? ` · 固定 ${product.expiry_duration_hours} 小时` : ''}
                  </Badge>
                ) : null}
              </div>

              {product.format_hint ? (
                <p>
                  <span className="font-medium text-foreground">邀请码格式：</span>
                  {product.format_hint}
                </p>
              ) : null}

              {product.redeem_window_minutes > 0 ? (
                <p>
                  <span className="font-medium text-foreground">建议兑换时限：</span>
                  领到后 {product.redeem_window_minutes} 分钟内完成兑换
                </p>
              ) : null}

              {product.share_reward_cents || product.claim_reward_cents ? (
                <p className="flex items-center gap-1 text-foreground">
                  <Coins className="size-3.5 shrink-0" />
                  <span>
                    分享奖励：
                    {[
                      product.share_reward_cents ? `首次被领 +${ldc(product.share_reward_cents)} LDC` : '',
                      product.claim_reward_cents ? `每次被领 +${ldc(product.claim_reward_cents)} LDC` : '',
                    ]
                      .filter(Boolean)
                      .join('，')}
                  </span>
                </p>
              ) : null}

              {isRelay ? (
                <p className="flex items-start gap-1 text-foreground">
                  <Repeat className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    接力押金：基准 {ldc(product.deposit_base_cents)} LDC
                    {product.deposit_tiers.length
                      ? `（分档：${product.deposit_tiers
                          .map((t) => `${t.level}级 ${t.cents ? `${ldc(t.cents)} LDC` : '免押金'}`)
                          .join('、')}）`
                      : ''}
                    {product.waiting_relays > 0 ? `；当前有 ${product.waiting_relays} 人已领码待放回。` : ''}
                  </span>
                </p>
              ) : null}

              {product.mine_available > 0 || product.i_claimed || product.my_queue_pos ? (
                <p className="flex flex-wrap items-center gap-2 text-foreground">
                  <Heart className="size-3.5 shrink-0" />
                  {product.i_claimed ? <span>你已领过该产品</span> : null}
                  {product.mine_available > 0 ? (
                    <span>
                      池中含你分享的 {product.mine_available} {product.mode === 'multi' ? '次' : '个'}
                    </span>
                  ) : null}
                  {product.my_queue_pos ? (
                    <span className="inline-flex items-center gap-1">
                      <Users className="size-3.5" />
                      你当前排队第 {product.my_queue_pos} 位
                    </span>
                  ) : null}
                </p>
              ) : null}
            </div>

            {/* 接力链实时视图（仅接力产品显示） */}
            {isRelay ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <Link2 className="size-4" />
                    实时接力链
                  </span>
                  {ready ? (
                    <span className="text-xs text-muted-foreground">
                      {ready.chains.length} 条运行中 · 累计接力 {ready.relays} 次
                    </span>
                  ) : null}
                </div>
                {!ready ? (
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-12" />
                    <Skeleton className="h-12" />
                  </div>
                ) : ready.chains.length ? (
                  <div className="flex flex-col rounded-lg border px-3">
                    {ready.chains.map((ch, i) => (
                      <div key={i}>
                        {i > 0 ? <Separator /> : null}
                        <div className="flex flex-col gap-2 py-3">
                          <div className="flex items-center gap-2 text-sm">
                            <span className="font-medium">第 {i + 1} 条</span>
                            <span className="text-muted-foreground">{ch.length} 人</span>
                            <Badge variant={ch.state === 'pool' ? 'default' : 'outline'} className="ml-auto">
                              {ch.state === 'pool' ? '码在池子里，等人领' : '等链尾的人放回码'}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-1 overflow-x-auto pb-1">
                            {ch.earlier ? (
                              <>
                                <span className="shrink-0 text-xs text-muted-foreground">前面还有 {ch.earlier} 人</span>
                                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                              </>
                            ) : null}
                            {ch.nodes.map((n, j) => (
                              <div key={j} className="flex shrink-0 items-center gap-1">
                                {j > 0 ? <ChevronRight className="size-4 text-muted-foreground" /> : null}
                                <Avatar
                                  className={`size-8 ${n.me ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : ''}`}
                                  title={n.me ? '你' : undefined}
                                >
                                  {n.avatar ? <AvatarImage src={n.avatar} alt="" referrerPolicy="no-referrer" /> : null}
                                  <AvatarFallback>
                                    <UserRound className="size-4" />
                                  </AvatarFallback>
                                </Avatar>
                              </div>
                            ))}
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                              {ch.state === 'pool' ? <Inbox className="size-4" /> : <Hourglass className="size-4" />}
                              {ch.state === 'pool' ? '池子' : '还没放回'}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border p-3 text-center text-xs text-muted-foreground">
                    现在没有在运行的接力链。
                  </p>
                )}
                <p className="text-xs text-muted-foreground">接力链只显示匿名头像，不显示用户名；带圈的是你。</p>
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="w-full sm:w-auto sm:min-w-44">{action}</div>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
