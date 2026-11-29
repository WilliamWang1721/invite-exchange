import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CarFront,
  CheckCircle2,
  Coins,
  ExternalLink,
  FileDiff,
  Link2,
  Lock,
  MessageCircle,
  Pencil,
  Plus,
  ShieldCheck,
  Shuffle,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import { AgreementDiffView, ChainProofCard, computeLocalDiff } from '@/components/agreement-diff-view'
import {
  BidirectionalReviewSection,
  DeliveryAndCompleteSection,
  DriverBondBanner,
  InSiteCarpoolDmBox,
  LeaveRideBox,
  ReconsentBanner,
} from '@/components/carpool-v2-sections'
import { CopyButton } from '@/components/copy-button'
import { ApiError, ldc, type User } from '@/lib/api'
import {
  carpoolApi,
  type CarpoolMember,
  type CarpoolProduct,
  type CarpoolReview,
  type CarpoolRideSummary,
  type ChainBlock,
  type ChainVerifyResult,
  type DriverCreditEvaluation,
} from '@/lib/carpool-api'

const GRADE_STYLE: Record<DriverCreditEvaluation['grade'], string> = {
  S: 'bg-emerald-600 text-white',
  A: 'bg-sky-600 text-white',
  B: 'bg-amber-500 text-white',
  C: 'bg-orange-600 text-white',
  D: 'bg-destructive text-white',
}

const STATUS_LABEL: Record<string, string> = {
  open: '招募中',
  full: '已满员',
  departed: '已发车（已上链）',
  completed: '已完成',
  cancelled: '已取消',
}

const PAYMENT_METHODS = [
  { value: 'ldc', label: 'LINUX DO Credit (LDC)' },
  { value: 'alipay', label: '支付宝收款' },
  { value: 'wechat', label: '微信收款' },
  { value: 'custom_link', label: '自定义收款链接' },
]

const METHOD_DISPLAY: Record<string, string> = {
  ldc: 'LDC',
  alipay: '支付宝',
  wechat: '微信',
  custom_link: '收款链接',
}

export function CarpoolPage({
  user,
  version,
  onChanged,
}: {
  user: User | null
  version: number
  onChanged: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [products, setProducts] = useState<CarpoolProduct[]>([])
  const [rides, setRides] = useState<CarpoolRideSummary[]>([])
  const [userTrustScore, setUserTrustScore] = useState(0)
  const [myDriverCredit, setMyDriverCredit] = useState<DriverCreditEvaluation | null>(null)
  const [selectedProductId, setSelectedProductId] = useState<string>('')
  const [viewMode, setViewMode] = useState<'pool' | 'mine'>('pool')
  const [myData, setMyData] = useState<{
    driven: CarpoolRideSummary[]
    joined: (CarpoolRideSummary & { seat_no: number; payment_status: string; payment_ref: string | null })[]
  } | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [reqOpen, setReqOpen] = useState(false)
  const [detailRideId, setDetailRideId] = useState<string | null>(null)
  const [detailMatchMode, setDetailMatchMode] = useState<'random' | 'manual'>('manual')
  const [detailMatchToken, setDetailMatchToken] = useState<string | undefined>(undefined)
  const [matching, setMatching] = useState(false)
  const [globalVerify, setGlobalVerify] = useState<ChainVerifyResult | null>(null)

  const loadPool = useCallback(async () => {
    setLoading(true)
    try {
      const [pRes, rRes] = await Promise.all([
        carpoolApi.products(),
        carpoolApi.rides({ product_id: selectedProductId || undefined, status: 'all' }),
      ])
      setProducts(pRes.products)
      setUserTrustScore(pRes.user_trust_score)
      setMyDriverCredit(pRes.my_driver_credit)
      setRides(rRes.rides)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载拼车广场失败')
    } finally {
      setLoading(false)
    }
  }, [selectedProductId])

  useEffect(() => {
    loadPool()
  }, [loadPool, version])

  useEffect(() => {
    if (viewMode === 'mine' && user) {
      carpoolApi
        .my()
        .then((r) => setMyData({ driven: r.driven, joined: r.joined }))
        .catch(() => {})
    }
  }, [viewMode, user, version])

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) ?? null,
    [products, selectedProductId],
  )

  const handleRandomMatch = async () => {
    if (!user) return toast('请先登录后再使用随机匹配上车')
    const pid = selectedProductId || products[0]?.id
    if (!pid) return toast('当前还没有开放的拼车产品')
    setMatching(true)
    try {
      const r = await carpoolApi.matchRide(pid)
      toast.success(`已为你随机匹配到车次「${r.matched.title}」，请核对协议 Diff 与车主信用评级后确认上车`)
      setDetailMatchMode('random')
      setDetailMatchToken(r.match_token)
      setDetailRideId(r.matched.id)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '暂无可匹配的车次')
    } finally {
      setMatching(false)
    }
  }

  const verifyGlobalChain = async () => {
    try {
      const r = await carpoolApi.verifyChain()
      setGlobalVerify(r)
      if (r.valid) toast.success(`全站协议区块链校验通过（共 ${r.checked} 个区块）`)
      else toast.error(r.reason ?? '全站协议链校验异常')
    } catch {
      toast.error('全站验链失败')
    }
  }

  const openRides = useMemo(() => rides.filter((r) => r.status === 'open'), [rides])
  const departedRides = useMemo(() => rides.filter((r) => r.status !== 'open'), [rides])

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <CarFront className="size-6 text-primary" />
            <h1 className="text-2xl font-semibold tracking-tight">拼车广场</h1>
            <Badge variant="secondary">独立拼车池</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            按产品发起或加入拼车，支持车主信用评级与上车建议、协议 Diff 高亮、区块链协议存证与自动支付链接。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={viewMode === 'pool' ? 'default' : 'outline'} size="sm" onClick={() => setViewMode('pool')}>
            拼车池
          </Button>
          {user ? (
            <Button variant={viewMode === 'mine' ? 'default' : 'outline'} size="sm" onClick={() => setViewMode('mine')}>
              我的拼车
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={verifyGlobalChain}>
            <ShieldCheck className="size-4" />
            全站验链
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => (user ? setReqOpen(true) : toast('请先登录后再申请新增拼车产品'))}
          >
            申请新产品
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (!user) return toast('请先登录后再发起拼车')
              if (!products.length) return toast('管理员尚未添加拼车产品，可先提交新产品申请')
              setCreateOpen(true)
            }}
          >
            <Plus className="size-4" />
            发起拼车
          </Button>
        </div>
      </div>

      {globalVerify ? (
        <Alert>
          <ShieldCheck className="size-4" />
          <AlertTitle>{globalVerify.valid ? '全站协议存证链校验通过' : '全站协议链检测到异常'}</AlertTitle>
          <AlertDescription className="text-xs">
            共核验 {globalVerify.checked} 个区块。
            {globalVerify.latest_hash ? `最新区块哈希：${globalVerify.latest_hash.slice(0, 24)}…` : '当前尚无上链区块。'}
          </AlertDescription>
        </Alert>
      ) : null}

      {viewMode === 'mine' && user ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">我发起的车（车主）</CardTitle>
              <CardDescription>查看成员上车、收款确认、协议修订与发车上链记录</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              {!myData?.driven.length ? (
                <p className="text-sm text-muted-foreground">还没有发起过拼车。</p>
              ) : (
                myData.driven.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setDetailMatchMode('manual')
                      setDetailMatchToken(undefined)
                      setDetailRideId(r.id)
                    }}
                    className="flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{r.title}</span>
                      <Badge variant="outline">{STATUS_LABEL[r.status] ?? r.status}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{r.product_name}</span>
                      <span>
                        车位 {r.occupied_seats}/{r.total_seats}
                      </span>
                      <span>
                        {r.price_per_seat} {r.price_currency}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">我加入的车（成员）</CardTitle>
              <CardDescription>查看车主联系方式、自动支付链接与已签署协议链上存证</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              {!myData?.joined.length ? (
                <p className="text-sm text-muted-foreground">还没有加入任何拼车。</p>
              ) : (
                myData.joined.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setDetailMatchMode('manual')
                      setDetailMatchToken(undefined)
                      setDetailRideId(r.id)
                    }}
                    className="flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{r.title}</span>
                      <Badge variant={r.payment_status === 'confirmed' ? 'default' : 'outline'}>
                        {r.payment_status === 'confirmed'
                          ? '已确认收款'
                          : r.payment_status === 'submitted'
                            ? '已提交付款凭证'
                            : '待支付'}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{r.product_name}</span>
                      <span>座位 #{r.seat_no}</span>
                      <span>车主：{r.driver_username}</span>
                    </div>
                  </button>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <>
          {/* 拼车独立产品池选择器 */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">拼车产品池</CardTitle>
                  <CardDescription>
                    独立于邀请码产品池；由管理员配置 LDC 手续费、标准协议与车辆参数模板。
                  </CardDescription>
                </div>
                {user ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">我的信用分：{userTrustScore}</Badge>
                    {myDriverCredit ? (
                      <Badge className={GRADE_STYLE[myDriverCredit.grade]}>
                        我的车主评级：{myDriverCredit.grade} 级（{myDriverCredit.score} 分）
                      </Badge>
                    ) : null}
                  </div>
                ) : (
                  <Badge variant="outline">登录后可随机匹配或发起拼车</Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {loading ? (
                <div className="flex gap-2">
                  <Skeleton className="h-9 w-28" />
                  <Skeleton className="h-9 w-28" />
                  <Skeleton className="h-9 w-28" />
                </div>
              ) : products.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  拼车产品池暂无产品。管理员可在「管理 → 拼车与协议」中添加产品（例如 Gemini Ultra），普通用户也可点击右上角「申请新产品」。
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant={selectedProductId === '' ? 'default' : 'outline'}
                      onClick={() => setSelectedProductId('')}
                    >
                      全部产品（{products.reduce((s, p) => s + (p.open_rides ?? 0), 0)} 辆招募中）
                    </Button>
                    {products.map((p) => (
                      <Button
                        key={p.id}
                        size="sm"
                        variant={selectedProductId === p.id ? 'default' : 'outline'}
                        onClick={() => setSelectedProductId(p.id)}
                      >
                        {p.name}
                        <Badge variant="secondary" className="ml-1.5 h-5 px-1.5 text-[11px]">
                          {p.open_rides ?? 0}
                        </Badge>
                      </Button>
                    ))}
                  </div>

                  {/* 随机匹配快捷栏 + 产品费率与选车门槛提示 */}
                  <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-col gap-1 text-xs">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        <span>{selectedProduct ? selectedProduct.name : '快速随机匹配上车'}</span>
                        {selectedProduct ? (
                          <>
                            <Badge variant="outline">
                              车主手续费 {ldc(selectedProduct.driver_fee_cents)} LDC
                            </Badge>
                            <Badge variant="outline">
                              成员手续费 {ldc(selectedProduct.rider_fee_cents)} LDC
                            </Badge>
                            <Badge variant="outline">
                              自选门槛：信用分 ≥ {selectedProduct.min_trust_pick}
                            </Badge>
                          </>
                        ) : null}
                      </div>
                      <p className="text-muted-foreground">
                        默认通过随机匹配加入高信用车次；信用分达到产品要求后，可在下方列表自由选择心仪的车次。
                      </p>
                    </div>
                    <Button onClick={handleRandomMatch} disabled={matching || !products.length} className="shrink-0">
                      <Shuffle className="size-4" />
                      {matching ? '正在匹配…' : '随机匹配车次'}
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* 招募中的车次列表 */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">招募中的车次（{openRides.length}）</h2>
              <span className="text-xs text-muted-foreground">按车主信用评级从高到低排序</span>
            </div>

            {loading ? (
              <div className="grid gap-4 md:grid-cols-2">
                <Skeleton className="h-44 w-full" />
                <Skeleton className="h-44 w-full" />
              </div>
            ) : openRides.length === 0 ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-muted-foreground">
                  当前筛选下暂无招募中的车次，点击右上角「发起拼车」成为第一位车主吧。
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {openRides.map((r) => (
                  <Card key={r.id} className="flex flex-col justify-between">
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="secondary">{r.product_name}</Badge>
                            <Badge className={GRADE_STYLE[r.driver_credit.grade]}>
                              车主信用 {r.driver_credit.grade} 级（{r.driver_credit.score}分）
                            </Badge>
                            {r.agreement_modified ? (
                              <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">
                                <FileDiff className="mr-1 size-3" />
                                协议已修改 +{r.agreement_diff_summary?.added ?? 0}/-{r.agreement_diff_summary?.removed ?? 0}
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-emerald-700 dark:text-emerald-400">
                                标准协议
                              </Badge>
                            )}
                          </div>
                          <CardTitle className="mt-2 truncate text-base">{r.title}</CardTitle>
                          <CardDescription className="mt-0.5 text-xs">
                            车主：{r.driver_username} · 平台建议：<strong>{r.driver_credit.recommendation}</strong>
                          </CardDescription>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-lg font-semibold">
                            {r.price_per_seat} <span className="text-xs font-normal">{r.price_currency}</span>
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {METHOD_DISPLAY[r.payment_method] ?? r.payment_method}
                          </div>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-3">
                      <div className="grid grid-cols-2 gap-2 rounded-md bg-muted/40 p-2.5 text-xs">
                        <div>
                          <span className="text-muted-foreground">车位进度：</span>
                          <span className="font-medium">
                            {r.occupied_seats} / {r.total_seats}（剩 {r.remaining_seats} 位）
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground">订阅周期：</span>
                          <span className="font-medium">{r.subscription_cycle || '见详情'}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground">开车时间：</span>
                          <span className="font-medium">{r.period_start || '待定'}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground">发放方式：</span>
                          <span className="font-medium">{r.delivery_method || '见详情'}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          上车手续费：{ldc(r.rider_fee_cents)} LDC
                        </span>
                        {r.is_participant ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setDetailMatchMode('manual')
                              setDetailMatchToken(undefined)
                              setDetailRideId(r.id)
                            }}
                          >
                            查看车次 / 联系与支付
                          </Button>
                        ) : r.can_free_pick ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setDetailMatchMode('manual')
                              setDetailMatchToken(undefined)
                              setDetailRideId(r.id)
                            }}
                          >
                            自选查看并上车
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setDetailMatchMode('manual')
                              setDetailMatchToken(undefined)
                              setDetailRideId(r.id)
                            }}
                          >
                            <Lock className="size-3.5" />
                            信用分 ≥ {r.min_trust_pick ?? 60} 解锁自选
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>

          {/* 已发车（链上封存）记录 */}
          {departedRides.length > 0 ? (
            <div className="flex flex-col gap-3">
              <h2 className="text-base font-semibold text-muted-foreground">近期已发车 / 链上存证记录（{departedRides.length}）</h2>
              <div className="grid gap-3 md:grid-cols-2">
                {departedRides.slice(0, 6).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setDetailMatchMode('manual')
                      setDetailMatchToken(undefined)
                      setDetailRideId(r.id)
                    }}
                    className="flex flex-col gap-1.5 rounded-lg border bg-muted/20 p-3 text-left transition-colors hover:bg-muted/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{r.title}</span>
                      <Badge variant="outline">{STATUS_LABEL[r.status] ?? r.status}</Badge>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                      <span>{r.product_name}</span>
                      <span>车主 {r.driver_username}（{r.driver_credit.grade} 级）</span>
                      <span>周期 {r.period_start || '-'} ~ {r.period_end || '-'}</span>
                    </div>
                    {r.departure_block_hash ? (
                      <div className="truncate font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                        发车存证哈希：{r.departure_block_hash}
                      </div>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* 发起拼车弹窗 */}
      <CreateRideDialog
        open={createOpen}
        products={products}
        defaultProductId={selectedProductId || products[0]?.id || ''}
        myDriverCredit={myDriverCredit}
        defaultUsername={user?.username ?? ''}
        onClose={() => setCreateOpen(false)}
        onCreated={(rideId) => {
          setCreateOpen(false)
          loadPool()
          onChanged()
          setDetailMatchMode('manual')
          setDetailMatchToken(undefined)
          setDetailRideId(rideId)
        }}
      />

      {/* 申请新增拼车产品弹窗 */}
      <RequestCarpoolProductDialog
        open={reqOpen}
        onClose={() => setReqOpen(false)}
        onSubmitted={() => {
          setReqOpen(false)
          toast.success('拼车产品申请已提交，等待管理员审核通过后进入拼车池')
        }}
      />

      {/* 车次详情 / 协议 Diff / 协议修订 / 联系车主 / 自动支付链接 / 区块链校验弹窗 */}
      <RideDetailDialog
        rideId={detailRideId}
        matchMode={detailMatchMode}
        matchToken={detailMatchToken}
        user={user}
        onClose={() => {
          setDetailRideId(null)
          setDetailMatchToken(undefined)
        }}
        onUpdated={() => {
          loadPool()
          onChanged()
        }}
      />
    </div>
  )
}

function CreateRideDialog({
  open,
  products,
  defaultProductId,
  myDriverCredit,
  defaultUsername,
  onClose,
  onCreated,
}: {
  open: boolean
  products: CarpoolProduct[]
  defaultProductId: string
  myDriverCredit: DriverCreditEvaluation | null
  defaultUsername: string
  onClose: () => void
  onCreated: (rideId: string) => void
}) {
  const [productId, setProductId] = useState(defaultProductId)
  const [title, setTitle] = useState('')
  const [totalSeats, setTotalSeats] = useState('4')
  const [agreedStandard, setAgreedStandard] = useState(false)
  const [agreementText, setAgreementText] = useState('')
  const [customParams, setCustomParams] = useState<Record<string, string>>({})
  const [pricePerSeat, setPricePerSeat] = useState('25')
  const [priceCurrency, setPriceCurrency] = useState('LDC')
  const [paymentMethod, setPaymentMethod] = useState('ldc')
  const [paymentTarget, setPaymentTarget] = useState('')
  const [contactInfo, setContactInfo] = useState('')
  const [busy, setBusy] = useState(false)

  const product = useMemo(() => products.find((p) => p.id === productId) ?? products[0] ?? null, [products, productId])

  useEffect(() => {
    if (open && products.length) {
      const target = products.find((p) => p.id === defaultProductId) ?? products[0]
      setProductId(target.id)
      setAgreementText(target.standard_agreement)
      setPriceCurrency(target.default_currency || 'LDC')
      setPaymentMethod('ldc')
      setPaymentTarget(defaultUsername)
      setAgreedStandard(false)
      setCustomParams({})
      setTitle('')
    }
  }, [open, defaultProductId, products, defaultUsername])

  const handleProductChange = (nextId: string) => {
    setProductId(nextId)
    const p = products.find((x) => x.id === nextId)
    if (p) {
      setAgreementText(p.standard_agreement)
      setPriceCurrency(p.default_currency || 'LDC')
      setAgreedStandard(false)
      setCustomParams({})
    }
  }

  const localDiff = useMemo(
    () => computeLocalDiff(product?.standard_agreement ?? '', agreementText),
    [product?.standard_agreement, agreementText],
  )

  const submit = async () => {
    if (!product) return
    if (!agreedStandard) return toast.error('请先阅读并勾选同意产品标准协议')
    if (!contactInfo.trim()) return toast.error('请填写联系方式')
    setBusy(true)
    try {
      const r = await carpoolApi.createRide({
        product_id: product.id,
        title: title.trim() || undefined,
        total_seats: Number(totalSeats) || 4,
        agreed_standard: true,
        agreement_text: agreementText,
        custom_params: customParams,
        price_per_seat: pricePerSeat.trim(),
        price_currency: priceCurrency,
        payment_method: paymentMethod,
        payment_target: paymentTarget.trim() || defaultUsername,
        contact_info: contactInfo.trim(),
        period_start: customParams.period_start,
        period_end: customParams.period_end,
        subscription_cycle: customParams.subscription_cycle,
        delivery_method: customParams.delivery_method,
      })
      toast.success(
        `拼车发起成功！已自动生成支付链接并写入存证区块 #${r.chain_block.block_index}`,
      )
      onCreated(r.ride_id)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发起拼车失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>发起拼车</DialogTitle>
          <DialogDescription>
            选择拼车产品、填写管理员配置的参数，先同意标准协议后可按需修改条款（改动将以 Diff 高亮提示成员），发起后自动生成支付链接并将协议写入区块链存证。
          </DialogDescription>
        </DialogHeader>

        {/* 发车前自动提醒车主：展示当前车主信用评级与平台提醒 */}
        {myDriverCredit ? (
          <Alert variant={myDriverCredit.riskLevel === 'high' ? 'destructive' : 'default'}>
            {myDriverCredit.riskLevel === 'high' ? (
              <AlertTriangle className="size-4" />
            ) : (
              <CheckCircle2 className="size-4" />
            )}
            <AlertTitle>
              车主信用预评：{myDriverCredit.grade} 级（{myDriverCredit.score} 分 · 平台将向成员提示「{myDriverCredit.recommendation}」）
            </AlertTitle>
            <AlertDescription className="text-xs">
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {myDriverCredit.driverReminders.map((tip, idx) => (
                  <li key={idx}>{tip}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}

        {product ? (
          <div className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label>拼车产品</Label>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={product.id}
                  onChange={(e) => handleProductChange(e.target.value)}
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（车主费 {ldc(p.driver_fee_cents)} LDC / 成员费 {ldc(p.rider_fee_cents)} LDC）
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>招募车位数（不含车主）</Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={totalSeats}
                  onChange={(e) => setTotalSeats(e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label>车次标题（可选）</Label>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={`例如：${product.name} 稳车长期合租`}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>车主联系方式（仅上车成员可见）</Label>
                <Input
                  value={contactInfo}
                  onChange={(e) => setContactInfo(e.target.value)}
                  placeholder="例如：Telegram @xxx / LinuxDO 私信 / 邮箱"
                />
              </div>
            </div>

            {/* 管理员配置的动态车辆参数 */}
            <div className="rounded-lg border p-3">
              <div className="mb-2 text-sm font-medium">车辆参数设置（由管理员配置模板）</div>
              <div className="grid gap-3 sm:grid-cols-2">
                {product.param_schema.map((f) => (
                  <div key={f.key} className="flex flex-col gap-1.5">
                    <Label>
                      {f.label}
                      {f.required ? <span className="ml-1 text-destructive">*</span> : null}
                    </Label>
                    {f.type === 'select' && f.options?.length ? (
                      <select
                        className="h-9 rounded-md border bg-background px-3 text-sm"
                        value={customParams[f.key] ?? ''}
                        onChange={(e) => setCustomParams((prev) => ({ ...prev, [f.key]: e.target.value }))}
                      >
                        <option value="">请选择</option>
                        {f.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Input
                        type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                        placeholder={f.placeholder}
                        value={customParams[f.key] ?? ''}
                        onChange={(e) => setCustomParams((prev) => ({ ...prev, [f.key]: e.target.value }))}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* 成员向车主付款配置（LDC / 常规收款方式，自动生成支付链接） */}
            <div className="rounded-lg border p-3">
              <div className="mb-2 flex items-center gap-1.5 text-sm font-medium">
                <Coins className="size-4 text-primary" />
                <span>车费与收款配置（开车后自动生成成员支付链接）</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5">
                  <Label>单人车费金额</Label>
                  <Input
                    value={pricePerSeat}
                    onChange={(e) => setPricePerSeat(e.target.value)}
                    placeholder="例如 25"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>计价单位</Label>
                  <select
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={priceCurrency}
                    onChange={(e) => setPriceCurrency(e.target.value)}
                  >
                    <option value="LDC">LDC</option>
                    <option value="CNY">CNY (人民币)</option>
                    <option value="USD">USD (美元)</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>收款方式</Label>
                  <select
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-3 flex flex-col gap-1.5">
                <Label>收款账号或直付链接（可选填 https:// 开头的收款链接，默认填您的用户名）</Label>
                <Input
                  value={paymentTarget}
                  onChange={(e) => setPaymentTarget(e.target.value)}
                  placeholder="例如：LinuxDO 用户名、LDC 收款链接或支付宝/微信收款链接"
                />
              </div>
            </div>

            {/* 第一步：同意标准协议 -> 第二步：可修改协议并实时预览 Diff */}
            <div className="flex flex-col gap-3 rounded-lg border p-3">
              <div className="text-sm font-medium">拼车协议（必须先同意标准协议，再按需增删修改）</div>
              <div className="max-h-36 overflow-y-auto rounded-md bg-muted/40 p-2.5 text-xs whitespace-pre-wrap">
                {product.standard_agreement}
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={agreedStandard}
                  onChange={(e) => setAgreedStandard(e.target.checked)}
                  className="size-4"
                />
                <span>我已完整阅读并同意《{product.name}》平台标准协议</span>
              </label>

              {agreedStandard ? (
                <div className="flex flex-col gap-2 border-t pt-3">
                  <Label>自定义协议条款（可选：增删行将以 Diff 高亮向成员重点提醒）</Label>
                  <Textarea
                    rows={5}
                    value={agreementText}
                    onChange={(e) => setAgreementText(e.target.value)}
                    className="font-mono text-xs"
                  />
                  <AgreementDiffView lines={localDiff.lines} modified={localDiff.modified} compact />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={submit} disabled={busy || !agreedStandard}>
            {busy ? '正在发起并上链…' : '确认发起拼车'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RequestCarpoolProductDialog({
  open,
  onClose,
  onSubmitted,
}: {
  open: boolean
  onClose: () => void
  onSubmitted: () => void
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [suggestedParams, setSuggestedParams] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!name.trim()) return toast.error('请填写产品名称')
    setBusy(true)
    try {
      await carpoolApi.requestProduct({
        name: name.trim(),
        description: description.trim(),
        suggested_params: suggestedParams.trim(),
      })
      setName('')
      setDescription('')
      setSuggestedParams('')
      onSubmitted()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '提交申请失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>申请新增拼车产品</DialogTitle>
          <DialogDescription>提交后由管理员审核通过，配置费率、标准协议与参数模板后加入拼车产品池。</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label>产品名称</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：Gemini Ultra / Claude Max" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>产品简介</Label>
            <Textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要说明拼车权益、常见人数等"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>建议参数（可选）</Label>
            <Input
              value={suggestedParams}
              onChange={(e) => setSuggestedParams(e.target.value)}
              placeholder="例如：节点地区、家庭组资格要求等"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? '提交中…' : '提交申请'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RideDetailDialog({
  rideId,
  matchMode,
  matchToken,
  user,
  onClose,
  onUpdated,
}: {
  rideId: string | null
  matchMode: 'random' | 'manual'
  matchToken?: string
  user: User | null
  onClose: () => void
  onUpdated: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<{
    ride: CarpoolRideSummary & {
      param_schema: { key: string; label: string }[]
      agreement_diff: { type: 'equal' | 'add' | 'remove'; text: string }[]
      agreement_text: string
      standard_agreement_snapshot: string
    }
    driver_credit: DriverCreditEvaluation
    members: CarpoolMember[]
    reviews: CarpoolReview[]
    pending_reconsent_count: number
    my_needs_reconsent: boolean
    my_delivery_confirmed: boolean
    chain_blocks: ChainBlock[]
    chain_verified: ChainVerifyResult
    is_driver: boolean
    is_member: boolean
    can_free_pick: boolean
    user_trust_score: number
  } | null>(null)

  const [agreed, setAgreed] = useState(false)
  const [contactNote, setContactNote] = useState('')
  const [paymentRef, setPaymentRef] = useState('')
  const [amending, setAmending] = useState(false)
  const [amendText, setAmendText] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!rideId) return
    setLoading(true)
    try {
      const r = await carpoolApi.rideDetail(rideId)
      setData(r)
      setAgreed(false)
      setAmending(false)
      setAmendText(r.ride.agreement_text)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载拼车详情失败')
      onClose()
    } finally {
      setLoading(false)
    }
  }, [rideId, onClose])

  useEffect(() => {
    if (rideId) load()
    else setData(null)
  }, [rideId, load])

  const amendPreview = useMemo(
    () => computeLocalDiff(data?.ride.standard_agreement_snapshot ?? '', amendText),
    [data?.ride.standard_agreement_snapshot, amendText],
  )

  const doAmendAgreement = async () => {
    if (!rideId || !amendText.trim()) return toast.error('协议内容不能为空')
    setBusy(true)
    try {
      const r = await carpoolApi.amendAgreement(rideId, amendText.trim())
      toast.success(`协议已更新并写入存证区块 #${r.chain_block.block_index}`)
      setAmending(false)
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '协议修订失败')
    } finally {
      setBusy(false)
    }
  }

  const doJoin = async () => {
    if (!rideId || !agreed) return toast.error('请先阅读协议 Diff 并勾选同意')
    setBusy(true)
    try {
      const r = await carpoolApi.joinRide(rideId, {
        agreed: true,
        match_mode: matchMode,
        match_token: matchToken,
        contact_note: contactNote.trim() || undefined,
      })
      toast.success(
        r.departed
          ? `上车成功（座位 #${r.seat_no}）！本车已满自动发车，协议与周期已封链存证！`
          : `上车成功（座位 #${r.seat_no}）！已解锁车主联系方式与自动支付链接`,
      )
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '上车失败')
    } finally {
      setBusy(false)
    }
  }

  const doDepart = async () => {
    if (!rideId) return
    setBusy(true)
    try {
      const r = await carpoolApi.departRide(rideId)
      toast.success(`已正式发车并写入区块 #${r.departure_block.block_index}`)
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发车失败')
    } finally {
      setBusy(false)
    }
  }

  const doSubmitPay = async () => {
    if (!rideId || !paymentRef.trim()) return toast.error('请填写支付订单号或付款备注凭证')
    setBusy(true)
    try {
      await carpoolApi.submitPayment(rideId, {
        payment_ref: paymentRef.trim(),
        amount: data?.ride.price_per_seat,
      })
      toast.success('已提交付款凭证，等待车主确认收款')
      setPaymentRef('')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '提交失败')
    } finally {
      setBusy(false)
    }
  }

  const doConfirmPay = async (memberId: string) => {
    if (!rideId) return
    setBusy(true)
    try {
      await carpoolApi.confirmPayment(rideId, memberId)
      toast.success('已确认成员收款')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '确认失败')
    } finally {
      setBusy(false)
    }
  }

  const doKick = async (memberId: string) => {
    if (!rideId) return
    setBusy(true)
    try {
      await carpoolApi.kickMember(rideId, memberId, '超时未付款占位')
      toast.success('已移出该占坑成员并释放车位')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '移出失败')
    } finally {
      setBusy(false)
    }
  }

  const doCancelRide = async () => {
    if (!rideId) return
    setBusy(true)
    try {
      await carpoolApi.cancelRide(rideId, '车主主动取消未发车车次')
      toast.success('车次已取消（取消记录已计入车主信用评估）')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '取消失败')
    } finally {
      setBusy(false)
    }
  }

  const ride = data?.ride
  const credit = data?.driver_credit

  return (
    <Dialog open={Boolean(rideId)} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {loading || !ride || !credit ? (
          <div className="flex flex-col gap-3 py-6">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-36 w-full" />
          </div>
        ) : (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{ride.product_name}</Badge>
                <Badge variant="outline">{STATUS_LABEL[ride.status] ?? ride.status}</Badge>
                <Badge className={GRADE_STYLE[credit.grade]}>
                  车主信用 {credit.grade} 级（{credit.score} 分）
                </Badge>
              </div>
              <DialogTitle className="pt-1">{ride.title}</DialogTitle>
              <DialogDescription>
                车主：{ride.driver_username} · 车位 {ride.occupied_seats}/{ride.total_seats} · 费用 {ride.price_per_seat}{' '}
                {ride.price_currency}（{METHOD_DISPLAY[ride.payment_method] ?? ride.payment_method}）
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-4">
              {/* 平台信用评估与上车建议 / 车主自动提醒 */}
              <Alert variant={credit.riskLevel === 'high' ? 'destructive' : 'default'}>
                {credit.riskLevel === 'high' ? (
                  <AlertTriangle className="size-4" />
                ) : (
                  <CheckCircle2 className="size-4" />
                )}
                <AlertTitle>
                  平台建议：{credit.recommendation}（车主信用等级 {credit.grade}）
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-1 text-xs">
                  <span>{credit.summary}</span>
                  {data.is_driver ? (
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {credit.driverReminders.map((tip, idx) => (
                        <li key={idx}>{tip}</li>
                      ))}
                    </ul>
                  ) : null}
                </AlertDescription>
              </Alert>

              {/* 车辆参数与发车周期记录 */}
              <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/20 p-3 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-muted-foreground">开车时间：</span>
                  <span className="font-medium">{ride.period_start || '未填写'}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">结束周期：</span>
                  <span className="font-medium">{ride.period_end || '未填写'}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">订阅周期：</span>
                  <span className="font-medium">{ride.subscription_cycle || '未填写'}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">发放方式：</span>
                  <span className="font-medium">{ride.delivery_method || '未填写'}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">车主 LDC 费：</span>
                  <span className="font-medium">{ldc(ride.driver_fee_cents)} LDC</span>
                </div>
                <div>
                  <span className="text-muted-foreground">成员 LDC 费：</span>
                  <span className="font-medium">{ldc(ride.rider_fee_cents)} LDC</span>
                </div>
                {Object.entries(ride.custom_params ?? {})
                  .filter(([k]) => !['period_start', 'period_end', 'subscription_cycle', 'delivery_method'].includes(k))
                  .map(([k, v]) => {
                    const label = ride.param_schema?.find((f) => f.key === k)?.label ?? k
                    return (
                      <div key={k}>
                        <span className="text-muted-foreground">{label}：</span>
                        <span className="font-medium">{v}</span>
                      </div>
                    )
                  })}
              </div>

              {ride.departed_at ? (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs">
                  <div className="font-medium text-emerald-800 dark:text-emerald-300">
                    发车存证记录：已于 {new Date(ride.departed_at).toLocaleString()} 正式发车
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    预订周期：{ride.period_start || '-'} 至 {ride.period_end || '-'}（{ride.subscription_cycle || '标准周期'}）
                  </div>
                  {ride.departure_block_hash ? (
                    <div className="mt-1 truncate font-mono text-[11px]">
                      发车区块哈希：{ride.departure_block_hash}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 协议防偷梁换柱重签提醒 & C/D 级车主 LDC 保证金 */}
              <ReconsentBanner
                rideId={ride.id}
                myNeedsReconsent={data.my_needs_reconsent}
                pendingCount={data.pending_reconsent_count}
                isDriver={data.is_driver}
                onDone={() => {
                  load()
                  onUpdated()
                }}
              />
              <DriverBondBanner
                rideId={ride.id}
                bondCents={ride.driver_bond_cents ?? 0}
                bondStatus={ride.driver_bond_status ?? 'none'}
                isDriver={data.is_driver}
                onDone={() => {
                  load()
                  onUpdated()
                }}
              />

              {/* 协议 Diff 高亮展示 + 车主在发车前修订协议入口 */}
              <div className="flex flex-col gap-2">
                {data.is_driver && ride.status === 'open' ? (
                  <div className="flex items-center justify-end">
                    <Button size="sm" variant="outline" onClick={() => setAmending((v) => !v)}>
                      <Pencil className="size-3.5" />
                      {amending ? '取消修订' : '修订本车协议'}
                    </Button>
                  </div>
                ) : null}
                {amending ? (
                  <div className="flex flex-col gap-2 rounded-lg border p-3">
                    <Label>修订协议正文（保存后自动生成 Diff 并写入区块链存证）</Label>
                    <Textarea
                      rows={5}
                      value={amendText}
                      onChange={(e) => setAmendText(e.target.value)}
                      className="font-mono text-xs"
                    />
                    <AgreementDiffView lines={amendPreview.lines} modified={amendPreview.modified} compact />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setAmending(false)} disabled={busy}>
                        取消
                      </Button>
                      <Button size="sm" onClick={doAmendAgreement} disabled={busy}>
                        {busy ? '保存并上链中…' : '保存修订并上链'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <AgreementDiffView lines={ride.agreement_diff} modified={ride.agreement_modified} />
                )}
              </div>

              {/* 参与者可见：车主联系方式 + 自动生成的成员支付链接 */}
              {(data.is_driver || data.is_member || user?.is_admin) && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <MessageCircle className="size-4 text-primary" />
                      <span>车主联系方式</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded bg-muted/50 px-2.5 py-2 font-mono">
                      <span className="break-all">{ride.contact_info || '未填写'}</span>
                      {ride.contact_info ? <CopyButton value={ride.contact_info} /> : null}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <Coins className="size-4 text-primary" />
                      <span>
                        自动生成支付链接（{ride.price_per_seat} {ride.price_currency}）
                      </span>
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      收款方：{ride.payment_target || ride.driver_username}（{METHOD_DISPLAY[ride.payment_method] ?? ride.payment_method}）
                    </div>
                    {ride.payment_link ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={ride.payment_link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                        >
                          <ExternalLink className="size-3.5" />
                          打开支付链接
                        </a>
                        <CopyButton value={ride.payment_link} label="复制支付链接" />
                      </div>
                    ) : null}
                  </div>
                </div>
              )}

              {/* 成员提交付款凭证 */}
              {data.is_member ? (
                <div className="flex flex-col gap-2 rounded-lg border p-3">
                  <div className="text-sm font-medium">提交付款凭证</div>
                  <div className="flex gap-2">
                    <Input
                      value={paymentRef}
                      onChange={(e) => setPaymentRef(e.target.value)}
                      placeholder="付款后填写 LDC 订单号或转账单号"
                    />
                    <Button size="sm" onClick={doSubmitPay} disabled={busy}>
                      提交凭证
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* 上车操作区 */}
              {!data.is_driver && !data.is_member && ride.status === 'open' && user ? (
                <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                  <label className="flex cursor-pointer items-start gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={agreed}
                      onChange={(e) => setAgreed(e.target.checked)}
                      className="mt-0.5 size-4"
                    />
                    <span>
                      我已仔细核对上方协议及 Diff 变动条款，同意按本协议加入拼车（{matchMode === 'random' ? '随机匹配通道' : '高信用自选通道'}）
                    </span>
                  </label>
                  <Input
                    value={contactNote}
                    onChange={(e) => setContactNote(e.target.value)}
                    placeholder="留下你的联系方式给车主（可选，例如 Telegram / 邮箱）"
                  />
                  <Button
                    onClick={doJoin}
                    disabled={busy || !agreed || (matchMode === 'manual' && !data.can_free_pick)}
                  >
                    {matchMode === 'manual' && !data.can_free_pick
                      ? `信用分需达 ${ride.min_trust_pick ?? 60} 才能自选（请用随机匹配）`
                      : busy
                        ? '正在签署上链并上车…'
                        : '同意协议并立即上车'}
                  </Button>
                </div>
              ) : null}

              {/* 车上成员列表 */}
              <div className="flex flex-col gap-2 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <Users className="size-4" />
                    <span>
                      车上成员（{data.members.length}/{ride.total_seats}）
                    </span>
                  </div>
                  {data.is_driver && ride.status === 'open' ? (
                    <div className="flex items-center gap-1.5">
                      {data.members.length > 0 ? (
                        <Button size="sm" variant="outline" onClick={doDepart} disabled={busy}>
                          <Link2 className="size-3.5" />
                          提前发车并封链
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" className="text-destructive" onClick={doCancelRide} disabled={busy}>
                        取消车次
                      </Button>
                    </div>
                  ) : null}
                </div>
                {data.members.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无成员上车</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {data.members.map((m) => (
                      <div
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-2 text-xs"
                      >
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium">
                            #{m.seat_no} {m.username}
                            {m.contact_note ? `（联系：${m.contact_note}）` : ''}
                          </span>
                          {m.payment_ref ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              付款凭证：{m.payment_ref}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={m.payment_status === 'confirmed' ? 'default' : 'outline'}>
                            {m.payment_status === 'confirmed'
                              ? '已收款'
                              : m.payment_status === 'submitted'
                                ? '待车主确认'
                                : '未支付'}
                          </Badge>
                          {data.is_driver && m.payment_status !== 'confirmed' ? (
                            <Button size="sm" variant="outline" onClick={() => doConfirmPay(m.id)} disabled={busy}>
                              确认收款
                            </Button>
                          ) : null}
                          {data.is_driver && ride.status === 'open' && m.payment_status !== 'confirmed' ? (
                            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => doKick(m.id)} disabled={busy}>
                              移出占坑
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 成员退车（平台违约金 + 车主协商违约金） */}
              {data.is_member && ride.status === 'open' ? (
                <LeaveRideBox
                  rideId={ride.id}
                  platformPenaltyCents={ride.platform_penalty_cents ?? 500}
                  onLeft={() => {
                    load()
                    onUpdated()
                  }}
                />
              ) : null}

              {/* 站内私信直连（车主 ↔ 车内成员） */}
              {(data.is_driver || data.is_member) ? (
                <InSiteCarpoolDmBox
                  rideId={ride.id}
                  isDriver={data.is_driver}
                  members={data.members}
                  driverUsername={ride.driver_username}
                />
              ) : null}

              {/* 发车后权益交付与周期完结 */}
              <DeliveryAndCompleteSection
                rideId={ride.id}
                status={ride.status}
                deliveryNote={ride.delivery_note}
                deliveredAt={ride.delivered_at}
                isDriver={data.is_driver}
                isMember={data.is_member}
                myDeliveryConfirmed={data.my_delivery_confirmed}
                onDone={() => {
                  load()
                  onUpdated()
                }}
              />

              {/* 双向评价（成员评车主 + 车主评成员） */}
              <BidirectionalReviewSection
                rideId={ride.id}
                status={ride.status}
                isDriver={data.is_driver}
                isMember={data.is_member}
                driverId={ride.driver_id}
                driverUsername={ride.driver_username}
                members={data.members}
                reviews={data.reviews ?? []}
                onDone={() => {
                  load()
                  onUpdated()
                }}
              />

              {/* 区块链存证校验 */}
              <ChainProofCard rideId={ride.id} blocks={data.chain_blocks} initialVerify={data.chain_verified} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
