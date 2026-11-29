import { useEffect, useMemo, useState } from 'react'
import { BellRing, Coins, Gift, Heart, Link2, Lock, Repeat, Search, Users } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { RequestProductDialog } from '@/components/request-product-dialog'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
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

import { CopyButton } from '@/components/copy-button'
import { ReportDialog } from '@/components/report-dialog'
import { ChainDialog } from '@/components/chain-dialog'
import { DepositPayDialog } from '@/components/deposit-pay-dialog'
import { PaidBuyDialog } from '@/components/paid-buy-dialog'
import { extrasApi, type PaidOrder } from '@/lib/extras-api'
import { TipDialog, type TipClaim } from '@/components/tip-dialog'
import { openUserProfile } from '@/components/user-profile-dialog'
import { RedeemCountdown } from '@/components/redeem-countdown'
import { prepareQueueAlerts } from '@/lib/queue-alerts'
import {
  api,
  ApiError,
  ldc,
  loginUrl,
  timeAgo,
  type Limits,
  type NewClaim,
  type Product,
  type Totals,
  type User,
} from '@/lib/api'
import { goPay, MAPP } from '@/lib/mapp'

type Props = {
  user: User | null
  limits: Limits | null
  version: number
  onChanged: () => void
  onGoShare: (productKey?: string, voluntary?: boolean) => void
  /** 从站内搜索点开产品时填进筛选框（每次点开是一个新对象） */
  initialQuery?: { text: string } | null
}

export function SquarePage({ user, limits, version, onChanged, onGoShare, initialQuery }: Props) {
  const [products, setProducts] = useState<Product[] | null>(null)
  const [totals, setTotals] = useState<Totals | null>(null)
  const [query, setQuery] = useState('')
  const [filterMode, setFilterMode] = useState<'all' | 'available' | 'free' | 'relay'>('all')
  const [sortBy, setSortBy] = useState<'default' | 'recent' | 'stock'>('default')
  useEffect(() => {
    if (initialQuery) setQuery(initialQuery.text)
  }, [initialQuery])
  const [claiming, setClaiming] = useState<string | null>(null)
  const [claim, setClaim] = useState<NewClaim | null>(null)
  const [claimProductKey, setClaimProductKey] = useState<string | null>(null)
  const [tipFor, setTipFor] = useState<TipClaim | null>(null)
  const [thanked, setThanked] = useState(false)
  const [reporting, setReporting] = useState<NewClaim | null>(null)
  const [requesting, setRequesting] = useState(false)
  const [confirmFor, setConfirmFor] = useState<Product | null>(null)
  const [paidOrder, setPaidOrder] = useState<PaidOrder | null>(null)
  const [depositFor, setDepositFor] = useState<Product | null>(null)
  const [queueFor, setQueueFor] = useState<Product | null>(null)
  const [chainFor, setChainFor] = useState<Product | null>(null)
  const [paying, setPaying] = useState(false)

  useEffect(() => {
    api
      .products()
      .then((r) => {
        setProducts(r.products)
        setTotals(r.totals)
      })
      .catch(() => setProducts([]))
  }, [version])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (products ?? []).filter((p) => {
      if (q && !p.name.toLowerCase().includes(q)) return false
      if (filterMode === 'available' && (p.locked || p.available <= 0)) return false
      if (filterMode === 'free' && (p.locked || p.deposit_base_cents !== null)) return false
      if (filterMode === 'relay' && (p.locked || p.deposit_base_cents === null)) return false
      return true
    })
    if (sortBy === 'recent') {
      return [...list].sort((a, b) => (b.last_shared_at ?? 0) - (a.last_shared_at ?? 0))
    }
    if (sortBy === 'stock') {
      return [...list].sort((a, b) => (b.available ?? 0) - (a.available ?? 0))
    }
    return list
  }, [products, query, filterMode, sortBy])

  const lowTrust = !!user && !!limits && user.trust_level < limits.minTrustLevel
  const tooLow = (p: Product) => !!user && user.trust_level < p.min_trust_level

  const doPaidBuy = async (p: Product) => {
    setClaiming(p.key)
    try {
      const r = await extrasApi.createPaidOrder(p.key)
      setPaidOrder(r.order)
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发起付费购买失败')
    } finally {
      setClaiming(null)
    }
  }

  const doClaim = async (p: Product) => {
    setClaiming(p.key)
    try {
      const r = await api.claim(p.key)
      setConfirmFor(null)
      setThanked(false)
      setClaim(r.claim)
      setClaimProductKey(p.key)
      onChanged()
    } catch (e) {
      setConfirmFor(null)
      if (e instanceof ApiError && e.code === 'deposit_required') {
        setDepositFor(p)
        onChanged()
        return
      }
      toast.error(e instanceof ApiError ? e.message : '领取失败')
      if (e instanceof ApiError && e.code === 'empty') onChanged()
    } finally {
      setClaiming(null)
    }
  }

  // 排队：先请求通知权限（必须在点击里），再跳去付排队押金
  const doQueue = async () => {
    if (!queueFor) return
    prepareQueueAlerts()
    setPaying(true)
    try {
      const r = await api.payDeposit(queueFor.key, true)
      await goPay(r)
      if (MAPP) {
        setPaying(false)
        setQueueFor(null)
      }
    } catch (e) {
      setPaying(false)
      if (e instanceof ApiError && ['has_deposit', 'not_empty'].includes(e.code)) {
        setQueueFor(null)
        onChanged()
      }
      toast.error(e instanceof ApiError ? e.message : '没打开付款页面')
    }
  }

  const doThank = async () => {
    if (!claim) return
    try {
      await api.thank(claim.id)
      setThanked(true)
      toast('已向分享者送出感谢')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '没送出去')
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">有多的邀请码，就留给需要的人</h1>
        <p className="text-sm text-muted-foreground">
          用 LinuxDO 账号登录，每个产品领一个，系统随机轮流发给你，让每个分享者都能被用到。码池里的码对所有人隐藏，只有领取人和分享者能看到。
        </p>
      </section>

      <section className={`grid gap-3 ${totals?.rewarded_cents ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
        <Stat label="池中可领" value={totals?.available} />
        <Stat label="已送出" value={totals?.claimed} />
        <Stat label="分享者" value={totals?.sharers} />
        {totals?.rewarded_cents ? <Stat label="已奖励 LDC" value={ldc(totals.rewarded_cents)} /> : null}
      </section>

      {lowTrust ? (
        <Alert>
          <AlertTitle>你的 LinuxDO 信任等级还不够领大部分产品</AlertTitle>
          <AlertDescription>
            你现在是 {user?.trust_level} 级，大部分产品需要 {limits?.minTrustLevel} 级，每个产品的要求写在卡片上。可以先分享自己多余的码。
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索产品，比如 Muse"
              className="pl-9"
            />
          </div>
          <Button variant="outline" onClick={() => onGoShare()}>
            <Gift />
            分享邀请码
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', '全部产品'],
                ['available', '仅看有库存'],
                ['free', '免押金'],
                ['relay', '接力产品'],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                type="button"
                size="sm"
                variant={filterMode === k ? 'default' : 'outline'}
                onClick={() => setFilterMode(k)}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span>排序：</span>
            {(
              [
                ['default', '默认'],
                ['recent', '最近活跃'],
                ['stock', '库存最多'],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                type="button"
                size="sm"
                variant={sortBy === k ? 'secondary' : 'ghost'}
                className="h-7 px-2 text-xs"
                onClick={() => setSortBy(k)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>

        {products === null ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-40 rounded-xl" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>{query ? '没有找到这个产品' : '广场还没有产品'}</CardTitle>
              <CardDescription>
                {user
                  ? '想分享的产品还没有？可以申请一个，管理员通过后就会出现在这里。'
                  : '登录后可以申请新产品，管理员通过后就会出现在这里。'}
              </CardDescription>
            </CardHeader>
            {user ? (
              <CardFooter>
                <Button variant="outline" onClick={() => setRequesting(true)}>
                  申请新产品
                </Button>
              </CardFooter>
            ) : null}
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((p) =>
              p.locked ? (
                <LockedCard key={p.key} product={p} />
              ) : (
              <Card
                key={p.key}
                className="cursor-pointer transition-colors hover:border-foreground/30"
                onClick={() => setChainFor(p)}
              >
                <CardHeader>
                  <CardTitle className="truncate">{p.name}</CardTitle>
                  <CardDescription className="line-clamp-2">
                    {p.description ||
                      (p.last_shared_at ? `最近分享于 ${timeAgo(p.last_shared_at)}` : '还没有人分享，来当第一个')}
                  </CardDescription>
                  <CardAction>
                    <Badge variant={p.available > 0 ? 'default' : 'secondary'}>
                      {p.available > 0 ? (p.mode === 'multi' ? `剩 ${p.available} 次` : `可领 ${p.available}`) : '已领完'}
                    </Badge>
                  </CardAction>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      {p.mode === 'multi' ? `一码多用 · 每码 ${p.max_uses} 人可用` : '一次性码'}
                    </Badge>
                    {p.min_trust_level > 0 ? (
                      <Badge variant={tooLow(p) ? 'destructive' : 'outline'}>需 {p.min_trust_level} 级</Badge>
                    ) : null}
                    {p.mode === 'multi' && p.available_codes > 0 ? (
                      <span>{p.available_codes} 位分享者轮流发</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="flex items-center gap-1">
                      <Heart className="size-4" />
                      已送出 {p.claimed}
                    </span>
                    {p.mine_available > 0 ? (
                      <span>其中 {p.mine_available} {p.mode === 'multi' ? '次' : '个'}是你的</span>
                    ) : null}
                  </div>
                  <RewardLine product={p} />
                  <RelayLine product={p} />
                  {p.deposit_base_cents !== null ? (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-foreground">
                      <Button
                        variant="link"
                        className="h-auto gap-1 p-0 text-foreground"
                        onClick={(e) => {
                          e.stopPropagation()
                          setChainFor(p)
                        }}
                      >
                        <Link2 className="size-4" />
                        当前 {p.relay_chains} 条接力链，点开看
                      </Button>
                      {p.queue_lanes ? (
                        <span>
                          {p.queue_lanes.queue > 0
                            ? `${p.queue_lanes.instant} 条即时抢、${p.queue_lanes.queue} 条给排队`
                            : p.relay_chains <= 1
                              ? '只有 1 条链，不开排队'
                              : '不开排队'}
                        </span>
                      ) : null}
                      {p.queue_count > 0 ? (
                        <span className="flex items-center gap-1">
                          <Users className="size-4" />
                          {p.queue_count} 人在排队{p.my_queue_pos ? `，你排第 ${p.my_queue_pos} 位` : ''}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {p.deposit_base_cents !== null && p.available - p.mine_available <= 0 && !p.my_queue_pos ? (
                    <span className="text-foreground">
                      {(p.waiting_relays > 0
                        ? `已有 ${p.waiting_relays} 人付了押金领走码、还没放回自己的码，可以稍后再来看看`
                        : '码暂时领完了，等有人放回码后再来看看') +
                        (p.queue_lanes && p.queue_lanes.queue > 0 ? '，或者排队等码' : '，有码放回时直接抢')}
                    </span>
                  ) : null}
                </CardContent>
                {(p.paid_price_cents ?? 0) > 0 ? (
                  <div className="px-6 pb-2">
                    <Badge variant="outline" className="border-amber-500/60 text-amber-700 dark:text-amber-400">
                      付费直付{' '}
                      {p.price_adjust_allowed
                        ? `${ldc(p.price_adjust_min_cents ?? p.paid_price_cents)}~${ldc(p.price_adjust_max_cents ?? p.paid_price_cents)}`
                        : ldc(p.paid_price_cents)}{' '}
                      LDC · 平台不中转
                    </Badge>
                  </div>
                ) : null}
                <CardFooter onClick={(e) => e.stopPropagation()}>
                  <ClaimButton
                    product={p}
                    user={user}
                    lowTrust={tooLow(p)}
                    loading={claiming === p.key}
                    onClaim={() => ((p.paid_price_cents ?? 0) > 0 ? doPaidBuy(p) : setConfirmFor(p))}
                    onDeposit={() => setDepositFor(p)}
                    onQueue={() => setQueueFor(p)}
                  />
                </CardFooter>
              </Card>
            ))}
          </div>
        )}
      </section>

      <Dialog open={!!claim} onOpenChange={(o) => !o && setClaim(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>领到了 {claim?.product} 的邀请码</DialogTitle>
            <DialogDescription>
              {claim?.mode === 'multi'
                ? (<>这是 <button type="button" className="cursor-pointer font-medium text-foreground underline" onClick={() => claim?.sharer_username && openUserProfile(claim.sharer_username)}>{claim?.sharer_username}</button> 的邀请码，可以多人使用。</>)
                : (claim?.code_uses ?? 1) > 1
                  ? `这个码能给 ${claim?.code_uses} 个人用，你是其中一个。`
                  : '这个码现在只属于你，已从广场移除。'}
              随时可以在「我的 → 我领到的」里找回。
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input readOnly value={claim?.code ?? ''} className="font-mono" onFocus={(e) => e.target.select()} />
            <CopyButton value={claim?.code ?? ''} />
          </div>
          {claim && /^https?:\/\//i.test(claim.code) ? (
            <Button asChild variant="outline" size="sm" className="self-start">
              <a href={claim.code} target="_blank" rel="noopener noreferrer nofollow">
                打开邀请链接
              </a>
            </Button>
          ) : null}
          <RedeemCountdown by={claim?.redeem_by ?? null} variant="alert" />
          {claim?.expires_at ? (
            <p className="text-sm text-muted-foreground">
              邀请码有效期至：{new Date(claim.expires_at).toLocaleString('zh-CN', { hour12: false })}
            </p>
          ) : null}
          {claim?.note ? <p className="text-sm text-muted-foreground">分享者留言：{claim.note}</p> : null}
          {claim?.deposit_cents ? (
            <Alert>
              <Repeat />
              <AlertTitle>记得接力，押金才能退回</AlertTitle>
              <AlertDescription>
                <p>
                  注册好以后，把你自己的 {claim.product} 邀请码放进分享。它被别人领走、过了观察期没人反馈无效，
                  {ldc(claim.deposit_cents)} LDC 押金会原路退回。
                </p>
                <Button
                  variant="link"
                  className="h-auto p-0"
                  onClick={() => {
                    const k = claimProductKey ?? undefined
                    setClaim(null)
                    onGoShare(k, false)
                  }}
                >
                  去放回我的码
                </Button>
              </AlertDescription>
            </Alert>
          ) : claim ? (
            <Alert>
              <Repeat />
              <AlertTitle>自愿接力，让互助传下去</AlertTitle>
              <AlertDescription>
                <p>
                  这个产品未开启强制接力。用这个码注册后，如果你也拿到了新的 {claim.product} 邀请码，欢迎自愿放回码池，实现互补，帮下一位需要的朋友。
                </p>
                <Button
                  variant="link"
                  className="h-auto p-0"
                  onClick={() => {
                    const k = claimProductKey ?? undefined
                    setClaim(null)
                    onGoShare(k, true)
                  }}
                >
                  去自愿放回我的码
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setReporting(claim)
                setClaim(null)
              }}
            >
              报告问题
            </Button>
            <Button variant="outline" onClick={doThank} disabled={thanked}>
              <Heart />
              {thanked ? '已感谢' : '感谢分享者'}
            </Button>
            {claim?.sharer_accepts_tips ? <Button
              variant="outline"
              onClick={() => {
                if (!claim) return
                setTipFor({ id: claim.id, product: claim.product, sharer_username: claim.sharer_username })
                setClaim(null)
              }}
            >
              <Coins />
              打赏贡献者
            </Button> : null}
            <Button onClick={() => setClaim(null)}>好的</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReportDialog
        claimId={reporting?.id ?? null}
        product={reporting?.product}
        returnable
        onClose={() => setReporting(null)}
        onDone={onChanged}
      />
      <Dialog open={!!confirmFor} onOpenChange={(o) => !o && !claiming && setConfirmFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认兑换 {confirmFor?.name}？</DialogTitle>
            <DialogDescription>请先核对产品信息，确认是否要领取并兑换该产品的邀请码。</DialogDescription>
          </DialogHeader>
          {confirmFor ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/40 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{confirmFor.name}</span>
                  <Badge variant="outline">
                    {confirmFor.mode === 'multi' ? `一码多用 · 每码 ${confirmFor.max_uses} 人可用` : '一次性码'}
                  </Badge>
                </div>
                {confirmFor.description ? <p className="text-muted-foreground">{confirmFor.description}</p> : null}
              </div>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
                <li>每个产品只能领取一次，确认后会立即发放邀请码。</li>
                {confirmFor.deposit_base_cents !== null ? (
                  confirmFor.has_deposit ? (
                    <li>
                      这是接力产品，本次会使用你已付的 {ldc(confirmFor.deposit_cents ?? confirmFor.deposit_base_cents)}{' '}
                      LDC 押金；用码注册后请放回你自己的码，被领走并过观察期后押金原路退回。
                    </li>
                  ) : (
                    <li>这是接力产品，你当前等级免押金；用码注册后也请记得把自己的码放回分享。</li>
                  )
                ) : (
                  <li>该产品无需押金，确认后直接发放邀请码。</li>
                )}
                {confirmFor.redeem_window_minutes > 0 ? (
                  <li>领到后建议在 {confirmFor.redeem_window_minutes} 分钟内完成兑换。</li>
                ) : null}
              </ul>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmFor(null)} disabled={!!claiming}>
              先不兑换
            </Button>
            <Button onClick={() => confirmFor && doClaim(confirmFor)} disabled={!!claiming}>
              {claiming === confirmFor?.key ? '领取中…' : '确认兑换'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PaidBuyDialog order={paidOrder} onClose={() => setPaidOrder(null)} onChanged={onChanged} />
      <DepositPayDialog
        product={depositFor}
        onClose={() => setDepositFor(null)}
        onChanged={onChanged}
        onClaimed={(c) => {
          setThanked(false)
          setClaimProductKey(depositFor?.key ?? null)
          setClaim(c)
        }}
      />

      <Dialog open={!!queueFor} onOpenChange={(o) => !o && !paying && setQueueFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>排队等 {queueFor?.name} 的码</DialogTitle>
            <DialogDescription>
              现在池子里没有码。付 {ldc(queueFor?.queue_deposit_cents)} LDC 排队押金（正常押金{' '}
              {ldc(queueFor?.deposit_cents)} 加排队{' '}
              {ldc((queueFor?.queue_deposit_cents ?? 0) - (queueFor?.deposit_cents ?? 0))} LDC），轮到你时给你留一个码，限时领取。
            </DialogDescription>
          </DialogHeader>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm text-muted-foreground">
            <li>
              现在 {queueFor?.queue_lanes?.chains ?? 0} 条接力链里，{queueFor?.queue_lanes?.instant ?? 0} 条放回后靠手速抢、
              {queueFor?.queue_lanes?.queue ?? 0} 条放回后按排队顺序留给排队的人。码放回 10 分钟没人现领，也会留给排队的人。
            </li>
            <li>
              <span className="font-medium text-foreground">排到后务必及时领取并兑换：</span>
              网页会响铃、弹出系统通知，要在限定时间内点「领取」，超时码会转给下一位、你排回队尾，第二次超时会被移出队列。网页开着才能听到提醒，允许通知会更稳。
            </li>
            <li>用码注册后放回你自己的码，它被别人领走、过了观察期，排队押金全部原路退回。</li>
          </ol>
          <p className="text-sm text-muted-foreground">
            还没排到时，可以在「我的 → 押金」里取消排队，押金全部退回。万一这个产品的接力链全断了、一时排不到，系统会自动把押金全额退回并通知你。
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setQueueFor(null)} disabled={paying}>
              先不排
            </Button>
            <Button onClick={doQueue} disabled={paying}>
              <BellRing />
              {paying ? '正在打开付款页…' : `付 ${ldc(queueFor?.queue_deposit_cents)} LDC 排队`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ChainDialog
        product={chainFor}
        onClose={() => setChainFor(null)}
        action={
          chainFor ? (
            <ClaimButton
              product={chainFor}
              user={user}
              lowTrust={tooLow(chainFor)}
              loading={claiming === chainFor.key}
              onClaim={() => {
                const target = chainFor
                setChainFor(null)
                if ((target.paid_price_cents ?? 0) > 0) doPaidBuy(target)
                else setConfirmFor(target)
              }}
              onDeposit={() => {
                const target = chainFor
                setChainFor(null)
                setDepositFor(target)
              }}
              onQueue={() => {
                const target = chainFor
                setChainFor(null)
                setQueueFor(target)
              }}
            />
          ) : null
        }
      />
      <TipDialog open={!!tipFor} claim={tipFor} loggedIn={Boolean(user)} onClose={() => setTipFor(null)} />
      <RequestProductDialog open={requesting} initialName={query.trim()} onClose={() => setRequesting(false)} />
    </div>
  )
}

function RewardLine({ product: p }: { product: Product }) {
  if (!p.share_reward_cents && !p.claim_reward_cents) return null
  const parts = []
  if (p.share_reward_cents) parts.push(`码首次被领 +${ldc(p.share_reward_cents)}`)
  if (p.claim_reward_cents) parts.push(`每被领一次 +${ldc(p.claim_reward_cents)}`)
  return (
    <span className="flex items-center gap-1 text-foreground">
      <Coins className="size-4" />
      分享奖励 LDC：{parts.join('，')}
    </span>
  )
}

function RelayLine({ product: p }: { product: Product }) {
  if (p.deposit_base_cents === null) return null
  const tiers = p.deposit_tiers
    .map((t) => `${t.level} 级${t.cents ? ` ${ldc(t.cents)}` : '免押金'}`)
    .join('，')
  const mine = p.my_queue_pos
    ? '你的排队押金已付，排到会自动发给你；有码时也可以直接领'
    : p.has_deposit
    ? '你的押金已付，可以领了'
    : p.deposit_cents === null
      ? '你的等级够了，免押金'
      : `你领要付 ${ldc(p.deposit_cents)} LDC，放回你的码被领走后退回`
  return (
    <span className="flex items-start gap-1 text-foreground">
      <Repeat className="mt-0.5 size-4 shrink-0" />
      <span>
        接力产品：押金 {ldc(p.deposit_base_cents)} LDC{tiers ? `（${tiers}）` : ''}。{mine}
      </span>
    </span>
  )
}

function Stat({ label, value }: { label: string; value: number | string | null | undefined }) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value ?? 0}</CardTitle>
      </CardHeader>
    </Card>
  )
}

function ClaimButton({
  product,
  user,
  lowTrust,
  loading,
  onClaim,
  onDeposit,
  onQueue,
}: {
  product: Product
  user: User | null
  lowTrust: boolean
  loading: boolean
  onClaim: () => void
  onDeposit: () => void
  onQueue: () => void
}) {
  if (!user) {
    return (
      <Button asChild variant="outline" className="w-full">
        <a href={loginUrl}>登录后领取</a>
      </Button>
    )
  }
  if (product.i_claimed) {
    return (
      <Button variant="secondary" className="w-full" disabled>
        你已领过
      </Button>
    )
  }
  if (product.cooldown_until && product.cooldown_until > Date.now()) {
    const until = new Date(product.cooldown_until).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    return (
      <Button variant="secondary" className="w-full" disabled>
        冷静期中（至 {until}）
      </Button>
    )
  }
  const othersAvailable = product.available - product.mine_available
  if (othersAvailable <= 0 && product.my_queue_pos) {
    return (
      <Button variant="secondary" className="w-full" disabled>
        排队中：第 {product.my_queue_pos} 位
      </Button>
    )
  }
  if (
    othersAvailable <= 0 &&
    product.available <= 0 &&
    product.queue_deposit_cents !== null &&
    (product.queue_lanes?.queue ?? 0) > 0 &&
    !lowTrust &&
    !product.has_deposit
  ) {
    return (
      <Button variant="outline" className="w-full" onClick={onQueue}>
        <BellRing />
        付 {ldc(product.queue_deposit_cents)} LDC 排队
      </Button>
    )
  }
  if (othersAvailable <= 0) {
    return (
      <Button variant="secondary" className="w-full" disabled>
        {product.available > 0 ? '只剩你自己的码' : product.deposit_base_cents !== null ? '暂无可领，稍后再试' : '暂无可领'}
      </Button>
    )
  }
  if (lowTrust) {
    return (
      <Button variant="secondary" className="w-full" disabled>
        需要 {product.min_trust_level} 级才能领
      </Button>
    )
  }
  if (product.deposit_cents && !product.has_deposit) {
    return (
      <Button className="w-full" onClick={onDeposit} disabled={lowTrust}>
        付 {ldc(product.deposit_cents)} LDC 押金后领取
      </Button>
    )
  }
  return (
    <Button className="w-full" onClick={onClaim} disabled={loading || lowTrust}>
      {loading ? '领取中…' : '领一个'}
    </Button>
  )
}

// 「未登录不可查看」的产品，没登录时：只显示名称和说明，不显示数据，也不为它请求任何接口
function LockedCard({ product }: { product: Product }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="truncate">{product.name}</CardTitle>
        {product.description ? (
          <CardDescription className="line-clamp-2">{product.description}</CardDescription>
        ) : null}
        <CardAction>
          <Badge variant="secondary">
            <Lock />
            登录后查看
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">这个产品的库存和领取情况，登录后才能看到。</CardContent>
      <CardFooter>
        <Button asChild variant="outline">
          <a href={loginUrl}>登录后查看</a>
        </Button>
      </CardFooter>
    </Card>
  )
}
