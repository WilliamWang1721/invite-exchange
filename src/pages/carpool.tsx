import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CalendarDays,
  CarFront,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Coins,
  ExternalLink,
  FileDiff,
  FileDown,
  Link2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Shuffle,
  Users,
  X,
} from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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
import { CreateRideWizard } from '@/components/create-ride-wizard'
import { CarpoolOnboardingDialog, shouldAutoOpenCarpoolGuide } from '@/components/carpool-onboarding-dialog'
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
import { downloadCarpoolEvidencePdf } from '@/lib/carpool-evidence-pdf'

const GRADE_STYLE: Record<DriverCreditEvaluation['grade'], string> = {
  S: 'bg-emerald-600 text-white',
  A: 'bg-sky-600 text-white',
  B: 'bg-teal-600 text-white',
  C: 'bg-amber-600 text-white',
  D: 'bg-destructive text-white',
}

const STATUS_LABEL: Record<string, string> = {
  open: '招募中',
  full: '已满员',
  departed: '已发车',
  completed: '已完结',
  cancelled: '已取消',
}

const METHOD_DISPLAY: Record<string, string> = {
  ldc: 'LDC',
  alipay_redpacket: '人民币 · 支付宝口令红包',
  alipay: '支付宝',
  wechat: '微信',
  custom_link: '收款链接',
}

const DISPUTE_REASONS = [
  '车主未按约定时间发放权益',
  '订阅周期未结束即翻车 / 掉会员',
  '协议条款理解或执行存在分歧',
  '付款/退款金额存在争议',
  '其他拼车履约纠纷',
]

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
  const [currencyZone, setCurrencyZone] = useState<'all' | 'ldc' | 'cny'>('all')

  const [createOpen, setCreateOpen] = useState(false)
  const [carpoolGuideOpen, setCarpoolGuideOpen] = useState(() => shouldAutoOpenCarpoolGuide())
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
      toast.success(`已为你随机匹配到车次「${r.matched.title}」`)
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

  const openRides = useMemo(
    () =>
      rides.filter((r) => {
        if (r.status !== 'open') return false
        if (currencyZone === 'ldc') return r.price_currency === 'LDC'
        if (currencyZone === 'cny') return r.price_currency === 'CNY' || r.payment_method === 'alipay_redpacket'
        return true
      }),
    [rides, currencyZone],
  )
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
            正式加入前仅展示车主头像与信用等级；加入后自动对接车主 LinuxDO 账户，协议由区块链存证保障。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setCarpoolGuideOpen(true)}>
            玩法引导
          </Button>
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
          </AlertDescription>
        </Alert>
      ) : null}

      {/* 拼车产品池 */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">拼车产品池</CardTitle>
              <CardDescription>支持随机匹配与高信用自选，个人参与记录可在顶部菜单「我的 → 我的拼车」查看。</CardDescription>
            </div>
            {user ? (
              <div className="flex flex-wrap items-center gap-2">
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
              拼车产品池暂无产品。管理员可在「管理 → 拼车与协议」中添加，普通用户也可点右上角「申请新产品」。
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant={selectedProductId === '' ? 'default' : 'outline'}
                  onClick={() => setSelectedProductId('')}
                >
                  全部产品（{products.reduce((s, p) => s + (p.open_rides ?? 0), 0)}）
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

              <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1 text-xs">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span>{selectedProduct ? selectedProduct.name : '快速随机匹配上车'}</span>
                    {selectedProduct ? (
                      <>
                        <Badge variant="outline">开车需 TL ≥ {selectedProduct.min_driver_trust_level ?? 2}</Badge>
                        <Badge variant="outline">自选门槛 ≥ {selectedProduct.min_trust_pick} 分</Badge>
                      </>
                    ) : null}
                  </div>
                  <p className="text-muted-foreground">
                    默认推荐随机匹配高信用车次；信用分达标后可直接自选车次。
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

      {/* 招募中的车次（精简卡片，突出费用、周期、剩余车位与车主头像评级） */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">招募中的车次（{openRides.length}）</h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant={currencyZone === 'all' ? 'default' : 'outline'} onClick={() => setCurrencyZone('all')}>
              全部车次
            </Button>
            <Button
              size="sm"
              variant={currencyZone === 'ldc' ? 'default' : 'outline'}
              className={currencyZone === 'ldc' ? 'bg-blue-600 text-white hover:bg-blue-700' : 'border-blue-500/40 text-blue-700 dark:text-blue-300'}
              onClick={() => setCurrencyZone('ldc')}
            >
              LINUX DO LDC 专区
            </Button>
            <Button
              size="sm"
              variant={currencyZone === 'cny' ? 'default' : 'outline'}
              className={currencyZone === 'cny' ? 'bg-amber-600 text-white hover:bg-amber-700' : 'border-amber-500/40 text-amber-700 dark:text-amber-300'}
              onClick={() => setCurrencyZone('cny')}
            >
              人民币 (CNY) 专区（脱管）
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : openRides.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              当前暂无招募中的车次，点击右上角「发起拼车」成为第一位车主。
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {openRides.map((r) => (
              <Card key={r.id} className="flex flex-col justify-between transition-shadow hover:shadow-sm">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Avatar className="size-10 border">
                        {r.driver_avatar ? <AvatarImage src={r.driver_avatar} alt="车主头像" /> : null}
                        <AvatarFallback>车</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary">{r.product_name}</Badge>
                          {r.price_currency === 'LDC' ? (
                            <Badge className="bg-blue-600 text-white hover:bg-blue-600">LINUX DO LDC</Badge>
                          ) : r.payment_method === 'alipay_redpacket' ? (
                            <Badge className="bg-amber-600 text-white hover:bg-amber-600">人民币 · 支付宝口令红包（脱管）</Badge>
                          ) : (
                            <Badge className="bg-amber-500 text-white hover:bg-amber-500">人民币 · 平台外</Badge>
                          )}
                          <Badge className={GRADE_STYLE[r.driver_credit.grade]}>
                            {r.driver_credit.grade} 级 · {r.driver_credit.recommendation}
                          </Badge>
                          {r.require_approval ? <Badge variant="outline">需车主审查</Badge> : null}
                        </div>
                        <CardTitle className="mt-1 truncate text-base">{r.title}</CardTitle>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-xl font-extrabold tracking-tight tabular-nums text-primary">
                        {r.price_per_seat} <span className="text-xs font-semibold">{r.price_currency}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {METHOD_DISPLAY[r.payment_method] ?? r.payment_method}
                        {(r.installment_count ?? 1) > 1 ? ` · 分${r.installment_count}期` : ''}
                      </div>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium tabular-nums">
                      <CalendarDays className="size-3.5 text-primary" />
                      {r.period_start || '待定'} → {r.period_end || '待定'}
                    </span>
                    <span className="font-semibold">
                      剩 {r.remaining_seats} / {r.total_seats} 位
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {r.driver_username ? `车主：@${r.driver_username}` : '上车后显示车主 LinuxDO 账号'}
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
                        进入车次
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
                        查看并上车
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
                        需 {r.min_trust_pick ?? 60} 分自选
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* 近期已发车 */}
      {departedRides.length > 0 ? (
        <details className="rounded-lg border bg-muted/15 p-3">
          <summary className="cursor-pointer text-sm font-medium text-muted-foreground">
            查看近期已发车 / 已完结车次（{departedRides.length}）
          </summary>
          <div className="mt-3 grid gap-2.5 md:grid-cols-2">
            {departedRides.slice(0, 8).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setDetailMatchMode('manual')
                  setDetailMatchToken(undefined)
                  setDetailRideId(r.id)
                }}
                className="flex items-center justify-between gap-2 rounded-lg border bg-background p-3 text-left text-xs hover:bg-muted/40"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{r.title}</div>
                  <div className="mt-0.5 text-muted-foreground">
                    {r.product_name} · {r.period_start || '-'} → {r.period_end || '-'}
                  </div>
                </div>
                <Badge variant="outline">{STATUS_LABEL[r.status] ?? r.status}</Badge>
              </button>
            ))}
          </div>
        </details>
      ) : null}

      <CarpoolOnboardingDialog open={carpoolGuideOpen} onClose={() => setCarpoolGuideOpen(false)} />

      <CreateRideWizard
        open={createOpen}
        user={user}
        products={products}
        defaultProductId={selectedProductId || products[0]?.id || ''}
        myDriverCredit={myDriverCredit}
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

      <RequestCarpoolProductDialog
        open={reqOpen}
        onClose={() => setReqOpen(false)}
        onSubmitted={() => {
          setReqOpen(false)
          toast.success('拼车产品申请已提交，等待管理员审核')
        }}
      />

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
          <DialogDescription>提交后由管理员审核通过并配置费率、标准协议与参数模板。</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label>产品名称</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：Gemini Ultra / Claude Max" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>产品简介</Label>
            <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="简述权益与常见人数" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>建议参数（可选）</Label>
            <Input value={suggestedParams} onChange={(e) => setSuggestedParams(e.target.value)} placeholder="例如：节点地区等" />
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

/** 精简分层重构后的拼车详情弹窗：突出费用与周期 + 超大上车按钮 + 协议与区块链默认折叠 + 成员隐私隔离 + 发现纠纷自动导出 PDF */
export function RideDetailDialog({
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
    pending_applicants: CarpoolMember[]
    is_pending_applicant: boolean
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
  const [showAgreement, setShowAgreement] = useState(false)
  const [showChain, setShowChain] = useState(false)
  const [showExtras, setShowExtras] = useState(false)
  const [amending, setAmending] = useState(false)
  const [amendText, setAmendText] = useState('')
  const [disputeOpen, setDisputeOpen] = useState(false)
  const [disputeReason, setDisputeReason] = useState(DISPUTE_REASONS[0])
  const [disputeDetails, setDisputeDetails] = useState('')
  const [redpacketInput, setRedpacketInput] = useState('')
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
      // 默认全部折叠，仅当协议有待重签提醒时自动展开协议
      setShowAgreement(Boolean(r.my_needs_reconsent))
      setShowChain(false)
      setShowExtras(false)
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

  const doJoin = async () => {
    if (!rideId || !agreed) return toast.error('请先勾选同意本车协议')
    setBusy(true)
    try {
      const r = await carpoolApi.joinRide(rideId, {
        agreed: true,
        match_mode: matchMode,
        match_token: matchToken,
      })
      if (r.pending_approval) {
        toast.success(r.message ?? '已提交上车审查申请，等待车主通过后通知您支付全款')
      } else {
        toast.success(
          r.departed
            ? `上车成功（座位 #${r.seat_no}）！本车已满自动发车并封链存证`
            : `上车成功（座位 #${r.seat_no}）！已显示车主 LinuxDO 账号与付款链接`,
        )
      }
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '上车失败')
    } finally {
      setBusy(false)
    }
  }

  const doReviewApplicant = async (memberId: string, action: 'approve' | 'reject') => {
    if (!rideId) return
    setBusy(true)
    try {
      await carpoolApi.reviewApplicant(rideId, { member_id: memberId, action })
      toast.success(action === 'approve' ? '已通过审查并通知对方支付全款' : '已拒绝申请并退回审查押金')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const doSubmitRedpacket = async () => {
    if (!rideId || redpacketInput.trim().length < 4) return toast.error('请输入有效的支付宝口令红包口令')
    setBusy(true)
    try {
      await carpoolApi.submitRedpacket(rideId, redpacketInput.trim())
      toast.success('口令红包已采用 AES-256-GCM 加密提交，仅车主可见，等待车主确认收款')
      setRedpacketInput('')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '提交口令失败')
    } finally {
      setBusy(false)
    }
  }

  const doConfirmRedpacket = async (memberId: string) => {
    if (!rideId) return
    setBusy(true)
    try {
      await carpoolApi.confirmRedpacket(rideId, memberId)
      toast.success('已确认收到支付宝口令红包并标记付款成功（口令密文已安全销毁，保留申诉通道）')
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '确认失败')
    } finally {
      setBusy(false)
    }
  }

  const doAutoVerifyPayment = async () => {
    if (!rideId) return
    setBusy(true)
    try {
      const r = await carpoolApi.verifyPayment(rideId)
      if (r.status === 'confirmed') toast.success(r.message)
      else toast(r.message)
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '自动核验失败')
    } finally {
      setBusy(false)
    }
  }

  const doSubmitDispute = async () => {
    if (!rideId) return
    setBusy(true)
    try {
      const r = await carpoolApi.reportDispute(rideId, {
        reason: disputeReason,
        details: disputeDetails.trim(),
      })
      const filename = await downloadCarpoolEvidencePdf(r.evidence)
      toast.success(`已立即上报给管理员，并自动下载存证 PDF：${filename}（可提交社区管理员 NEO 审查）`)
      setDisputeOpen(false)
      setDisputeDetails('')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '上报纠纷失败')
    } finally {
      setBusy(false)
    }
  }

  const doExportEvidencePdf = async () => {
    if (!rideId) return
    setBusy(true)
    try {
      const r = await carpoolApi.getEvidence(rideId)
      const filename = await downloadCarpoolEvidencePdf(r.evidence)
      toast.success(`已导出存证 PDF：${filename}`)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }

  const doAmendAgreement = async () => {
    if (!rideId || !amendText.trim()) return toast.error('协议内容不能为空')
    setBusy(true)
    try {
      const r = await carpoolApi.amendAgreement(rideId, amendText.trim())
      toast.success(`协议已更新并写入区块 #${r.chain_block.block_index}`)
      setAmending(false)
      await load()
      onUpdated()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '协议修订失败')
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
      toast.success('车次已取消')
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
  const myMember = data?.members.find((m) => user && m.user_id === user.id)

  return (
    <>
      <Dialog open={Boolean(rideId)} onOpenChange={(o) => !o && !busy && onClose()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {loading || !ride || !credit ? (
            <div className="flex flex-col gap-3 py-6">
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {/* 顶部标题与状态 */}
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{ride.product_name}</Badge>
                  <Badge variant="outline">{STATUS_LABEL[ride.status] ?? ride.status}</Badge>
                  {ride.require_approval ? <Badge variant="outline">需车主审查</Badge> : null}
                </div>
                <DialogTitle className="pt-1 text-lg">{ride.title}</DialogTitle>
              </DialogHeader>

              {/* 第一层：核心关键信息突出卡（特殊字体与位置突出费用、开车周期、车位与车主头像评级） */}
              <div className="grid gap-3 rounded-xl border bg-muted/30 p-4 sm:grid-cols-2">
                <div className="flex flex-col justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">单人车费</div>
                    <div className="mt-0.5 font-mono text-3xl font-extrabold tracking-tight tabular-nums text-primary">
                      {ride.price_per_seat} <span className="text-base font-bold">{ride.price_currency}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {METHOD_DISPLAY[ride.payment_method] ?? ride.payment_method}
                      {(ride.installment_count ?? 1) > 1 ? ` · 支持分 ${ride.installment_count} 期付款` : ' · 一次性支付'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <Avatar className="size-8 border">
                      {ride.driver_avatar ? <AvatarImage src={ride.driver_avatar} alt="车主头像" /> : null}
                      <AvatarFallback>车</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 text-xs">
                      <div className="flex items-center gap-1.5">
                        <Badge className={`h-5 px-1.5 text-[11px] ${GRADE_STYLE[credit.grade]}`}>
                          车主 {credit.grade} 级（{credit.score}分）
                        </Badge>
                        <span className="font-medium">{credit.recommendation}</span>
                      </div>
                      <div className="mt-0.5 text-muted-foreground">
                        {ride.driver_username ? (
                          <a
                            href={`https://linux.do/u/${encodeURIComponent(ride.driver_username)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                          >
                            LinuxDO：@{ride.driver_username}
                            <ExternalLink className="size-3" />
                          </a>
                        ) : (
                          '加入后自动显示车主 LinuxDO 账户'
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-2 border-t pt-3 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">开车与结束周期</div>
                    <div className="mt-1 font-mono text-base font-bold tabular-nums">
                      {ride.period_start || '待定'} → {ride.period_end || '待定'}
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {ride.subscription_cycle || '标准周期'} · {ride.delivery_method || '见协议说明'}
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-md bg-background px-3 py-2 text-xs">
                    <span className="text-muted-foreground">车位进度</span>
                    <span className="font-mono text-sm font-bold tabular-nums">
                      {ride.occupied_seats} / {ride.total_seats}（剩 {ride.remaining_seats} 位）
                    </span>
                  </div>
                </div>
              </div>

              {/* 紧急状态横幅（仅在需要时出现：协议重签锁 / C/D 级保证金 / 待审查状态） */}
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

              {data.is_pending_applicant ? (
                <Alert>
                  <CheckCircle2 className="size-4" />
                  <AlertTitle>上车审查申请已提交，等待车主审核</AlertTitle>
                  <AlertDescription className="text-xs">
                    车主审核通过后，系统会立刻站内提醒您支付全款并展示车主 LinuxDO 账户；若未通过，审查押金将原路退回。
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* 第二层：超大醒目「同意协议并立刻上车」主操作区（未上车用户一眼可见！） */}
              {!data.is_driver && !data.is_member && !data.is_pending_applicant && ride.status === 'open' && user ? (
                <div className="flex flex-col gap-3 rounded-xl border-2 border-primary/40 bg-primary/5 p-4">
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={agreed}
                      onChange={(e) => setAgreed(e.target.checked)}
                      className="mt-0.5 size-4"
                    />
                    <span>
                      我已了解本车协议
                      {ride.agreement_modified ? '（注意：车主有修订条款，可点下方展开查看 Diff）' : '（采用平台标准协议）'}
                      ，同意按协议{ride.require_approval ? '提交审查申请' : '立刻上车'}
                    </span>
                  </label>
                  <Button
                    size="lg"
                    className="h-12 w-full text-base font-semibold shadow-sm"
                    onClick={doJoin}
                    disabled={busy || !agreed || (matchMode === 'manual' && !data.can_free_pick)}
                  >
                    {matchMode === 'manual' && !data.can_free_pick
                      ? `信用分需达 ${ride.min_trust_pick ?? 60} 才能自选（请用随机匹配）`
                      : busy
                        ? '正在处理并写入存证…'
                        : ride.require_approval
                          ? `同意协议，缴 ${ldc(ride.apply_deposit_cents ?? 500)} LDC 押金并提交车主审查`
                          : '同意协议并立刻上车'}
                  </Button>
                </div>
              ) : null}

              {ride.payment_method === 'alipay_redpacket' ? (
                <Alert variant="destructive">
                  <AlertTriangle className="size-4" />
                  <AlertTitle>高风险警告：人民币（支付宝口令红包）完全脱离平台监管</AlertTitle>
                  <AlertDescription className="text-xs">
                    此交易完全脱离 DO Exchange 平台监管，请务必反复核对车主身份与信用评级，避免财产损失！口令红包采用 AES-256-GCM 加密传输与存储，车主确认收到后自动标记成功并销毁密文，仍保留底部「发现纠纷」申诉通道。
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* 支付宝口令红包：成员提交加密口令（需车主审查通过正式加入后才显示） */}
              {data.is_member && ride.payment_method === 'alipay_redpacket' ? (
                <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3.5 text-xs">
                  <div className="flex items-center justify-between font-semibold">
                    <span>支付宝口令红包加密提交（AES-256-GCM 加密 · 仅车主可见）</span>
                    <Badge variant={myMember?.payment_status === 'confirmed' ? 'default' : 'outline'}>
                      {myMember?.payment_status === 'confirmed'
                        ? '车主已确认收款（成功）'
                        : myMember?.redpacket_submitted
                          ? '已加密提交，待车主确认'
                          : '待提交口令'}
                    </Badge>
                  </div>
                  {myMember?.payment_status !== 'confirmed' ? (
                    <div className="flex gap-2">
                      <Input
                        type="password"
                        value={redpacketInput}
                        onChange={(e) => setRedpacketInput(e.target.value)}
                        placeholder="输入支付宝口令红包口令（加密保存，确认后立即销毁）"
                        className="h-9 text-xs"
                      />
                      <Button size="sm" onClick={doSubmitRedpacket} disabled={busy}>
                        加密提交给车主
                      </Button>
                    </div>
                  ) : (
                    <p className="text-emerald-700 dark:text-emerald-400">
                      车主已确认收到您的口令红包，交易已标记成功；如遇履约问题可随时点击底部「发现纠纷」申诉。
                    </p>
                  )}
                </div>
              ) : null}

              {/* 第三层：已正式加入后的核心操作（成员只看付款计划与自动核验，不看其他成员；车主看审查队列与成员管理） */}
              {(data.is_driver || data.is_member) && (
                <div className="flex flex-col gap-3 rounded-lg border p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-semibold">
                      <Coins className="size-4 text-primary" />
                      {ride.payment_schedule && ride.payment_schedule.length > 1
                        ? `分批付款计划（共 ${ride.payment_schedule.length} 期 · 自动校验）`
                        : `LDC 付款链接（${ride.price_per_seat} ${ride.price_currency} · 系统自动校验）`}
                    </span>
                    {data.is_member ? (
                      <div className="flex items-center gap-1.5">
                        <Badge variant={myMember?.payment_status === 'confirmed' ? 'default' : 'outline'}>
                          {myMember?.payment_status === 'confirmed' ? '系统已确认收款' : '待付款 / 待核验'}
                        </Badge>
                        {myMember?.payment_status !== 'confirmed' ? (
                          <Button size="sm" variant="outline" onClick={doAutoVerifyPayment} disabled={busy}>
                            <RefreshCw className="size-3" />
                            自动核验到账
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {ride.payment_schedule && ride.payment_schedule.length > 1 ? (
                    <div className="flex flex-col gap-1.5">
                      {ride.payment_schedule.map((item) => (
                        <div
                          key={item.index}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">第 {item.index} 期</Badge>
                            <span className="tabular-nums">{item.due_date}</span>
                            <span className="font-mono font-bold">
                              {item.amount} {item.currency}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                            >
                              <ExternalLink className="size-3" />
                              去付款
                            </a>
                            <CopyButton value={item.url} label="复制" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : ride.payment_link ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-3 py-2">
                      <span className="text-muted-foreground">收款方：{ride.payment_target || ride.driver_username}</span>
                      <div className="flex items-center gap-2">
                        <a
                          href={ride.payment_link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
                        >
                          <ExternalLink className="size-3.5" />
                          打开 LDC 付款链接
                        </a>
                        <CopyButton value={ride.payment_link} label="复制" />
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {/* 车主专属：待审查上车申请 + 成员管理（普通成员完全不可见其他成员！） */}
              {data.is_driver && data.pending_applicants.length > 0 ? (
                <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
                  <div className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                    待您审查的上车申请（{data.pending_applicants.length}）
                  </div>
                  {data.pending_applicants.map((ap) => (
                    <div
                      key={ap.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-2"
                    >
                      <a
                        href={`https://linux.do/u/${encodeURIComponent(ap.username)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-primary hover:underline"
                      >
                        LinuxDO：@{ap.username}（TL{ap.trust_level}）
                      </a>
                      <div className="flex items-center gap-1.5">
                        <Button size="sm" onClick={() => doReviewApplicant(ap.id, 'approve')} disabled={busy}>
                          <Check className="size-3.5" />
                          通过并提醒付全款
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => doReviewApplicant(ap.id, 'reject')} disabled={busy}>
                          <X className="size-3.5" />
                          拒绝
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {(data.is_driver || user?.is_admin) && (
                <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-semibold">
                      <Users className="size-4" />
                      车上成员管理（{data.members.length}/{ride.total_seats}）
                    </span>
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
                    <p className="text-muted-foreground">暂无正式上车成员</p>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {data.members.map((m) => (
                        <div
                          key={m.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-2"
                        >
                          <div className="flex flex-col gap-1">
                            <a
                              href={`https://linux.do/u/${encodeURIComponent(m.username)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-primary hover:underline"
                            >
                              #{m.seat_no} LinuxDO：@{m.username}
                            </a>
                            {ride.payment_method === 'alipay_redpacket' && m.redpacket_passcode ? (
                              <div className="flex flex-wrap items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-[11px]">
                                <span>已解密口令：{m.redpacket_passcode}</span>
                                <CopyButton value={m.redpacket_passcode} label="复制" />
                              </div>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Badge variant={m.payment_status === 'confirmed' ? 'default' : 'outline'}>
                              {m.payment_status === 'confirmed' ? '已收款' : m.redpacket_submitted ? '已提交口令' : '待收款'}
                            </Badge>
                            {data.is_driver && m.payment_status !== 'confirmed' ? (
                              ride.payment_method === 'alipay_redpacket' ? (
                                <Button size="sm" onClick={() => doConfirmRedpacket(m.id)} disabled={busy}>
                                  确认收到口令红包
                                </Button>
                              ) : (
                                <Button size="sm" variant="outline" onClick={() => doConfirmPay(m.id)} disabled={busy}>
                                  确认收款
                                </Button>
                              )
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
              )}

              {/* 第四层：默认折叠的协议详情 & 默认隐藏折叠的区块链存证 */}
              <div className="flex flex-col gap-2">
                {/* 折叠 1：拼车协议与 Diff（默认收起） */}
                <div className="rounded-lg border">
                  <button
                    type="button"
                    onClick={() => setShowAgreement((v) => !v)}
                    className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-medium hover:bg-muted/30"
                  >
                    <span className="flex items-center gap-2">
                      <FileDiff className="size-4 text-primary" />
                      <span>拼车协议详情</span>
                      {ride.agreement_modified ? (
                        <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">
                          协议有修订（建议展开核对 Diff）
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-emerald-700 dark:text-emerald-400">
                          标准协议无改动
                        </Badge>
                      )}
                    </span>
                    {showAgreement ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                  </button>
                  {showAgreement ? (
                    <div className="flex flex-col gap-2 border-t p-3">
                      {data.is_driver && ride.status === 'open' ? (
                        <div className="flex justify-end">
                          <Button size="sm" variant="outline" onClick={() => setAmending((v) => !v)}>
                            <Pencil className="size-3.5" />
                            {amending ? '取消修订' : '修订本车协议'}
                          </Button>
                        </div>
                      ) : null}
                      {amending ? (
                        <div className="flex flex-col gap-2">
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
                              保存修订并上链
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <AgreementDiffView lines={ride.agreement_diff} modified={ride.agreement_modified} />
                      )}
                    </div>
                  ) : null}
                </div>

                {/* 折叠 2：区块链存证（默认隐藏收起，只告知存在） */}
                <div className="rounded-lg border">
                  <button
                    type="button"
                    onClick={() => setShowChain((v) => !v)}
                    className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-medium hover:bg-muted/30"
                  >
                    <span className="flex items-center gap-2">
                      <ShieldCheck className="size-4 text-emerald-600" />
                      <span>本车信息已写入 DO Exchange 区块链存证（{data.chain_blocks.length} 个区块）</span>
                    </span>
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <span>{showChain ? '收起' : '查看验链'}</span>
                      {showChain ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    </span>
                  </button>
                  {showChain ? (
                    <div className="border-t p-3">
                      <ChainProofCard rideId={ride.id} blocks={data.chain_blocks} initialVerify={data.chain_verified} />
                    </div>
                  ) : null}
                </div>

                {/* 折叠 3：更多协作工具（站内私信 / 交付验收 / 双向评价 / 退车） */}
                {(data.is_driver || data.is_member) && (
                  <div className="rounded-lg border">
                    <button
                      type="button"
                      onClick={() => setShowExtras((v) => !v)}
                      className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-medium hover:bg-muted/30"
                    >
                      <span>站内私信、交付验收、双向评价与退车管理</span>
                      {showExtras ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    </button>
                    {showExtras ? (
                      <div className="flex flex-col gap-3 border-t p-3">
                        <InSiteCarpoolDmBox
                          rideId={ride.id}
                          isDriver={data.is_driver}
                          members={data.members}
                          driverUsername={ride.driver_username ?? '车主'}
                        />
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
                        <BidirectionalReviewSection
                          rideId={ride.id}
                          status={ride.status}
                          isDriver={data.is_driver}
                          isMember={data.is_member}
                          driverId={ride.driver_id}
                          driverUsername={ride.driver_username ?? '车主'}
                          members={data.members}
                          reviews={data.reviews ?? []}
                          onDone={() => {
                            load()
                            onUpdated()
                          }}
                        />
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
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              {/* 底部维权栏：发现纠纷（上报管理员 + 自动生成并下载完整 PDF 证据，供提交社区管理员 NEO 审查） */}
              {(data.is_driver || data.is_member || user?.is_admin) && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                  <Button size="sm" variant="outline" onClick={doExportEvidencePdf} disabled={busy}>
                    <FileDown className="size-3.5" />
                    导出存证 PDF
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => setDisputeOpen(true)} disabled={busy}>
                    <ShieldAlert className="size-3.5" />
                    发现纠纷（上报并生成证据 PDF）
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 发现纠纷申报弹窗 */}
      <Dialog open={disputeOpen} onOpenChange={(o) => !o && !busy && setDisputeOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-5" />
              上报拼车纠纷并生成存证 PDF
            </DialogTitle>
            <DialogDescription>
              提交后将立刻上报至 DO Exchange 管理员「问题处理」看板，并自动生成下载包含本车全部信息与区块链实时校验结果的 PDF 文件，方便直接提交给社区管理员 NEO 或其他管理员审查。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label>纠纷类型</Label>
              <select
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={disputeReason}
                onChange={(e) => setDisputeReason(e.target.value)}
              >
                {DISPUTE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>详细经过说明</Label>
              <Textarea
                rows={4}
                value={disputeDetails}
                onChange={(e) => setDisputeDetails(e.target.value)}
                placeholder="请描述具体经过（例如时间点、沟通情况、未履约条款等），将同步写入存证 PDF"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDisputeOpen(false)} disabled={busy}>
              取消
            </Button>
            <Button variant="destructive" onClick={doSubmitDispute} disabled={busy}>
              {busy ? '上报并生成 PDF 中…' : '确认上报并自动下载证据 PDF'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
