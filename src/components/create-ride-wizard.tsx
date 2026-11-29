import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Coins,
  ShieldCheck,
} from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Textarea } from '@/components/ui/textarea'
import { AgreementDiffView, computeLocalDiff } from '@/components/agreement-diff-view'
import { ApiError, ldc, type User } from '@/lib/api'
import { carpoolApi, type CarpoolProduct, type DriverCreditEvaluation } from '@/lib/carpool-api'
import { communityApi } from '@/lib/community-api'

const STEPS = [
  { num: 1, title: '产品与审查规则' },
  { num: 2, title: '周期与车辆参数' },
  { num: 3, title: 'LDC 收款与分批付款' },
  { num: 4, title: '协议与上链确认' },
] as const

const PAYMENT_METHODS = [
  { value: 'ldc', label: 'LINUX DO Credit (LDC)' },
  { value: 'alipay_redpacket', label: '人民币 · 支付宝口令红包（脱离平台监管）' },
  { value: 'alipay', label: '支付宝收款' },
  { value: 'wechat', label: '微信收款' },
  { value: 'custom_link', label: '自定义收款链接' },
]

const PLAN_OPTIONS = [
  { value: 'full', label: '一次性付清', desc: '成员上车后一次性支付整期车费' },
  { value: 'weekly', label: '按周分批付款（推荐）', desc: '例如 1 个月周期自动拆分为 4 周，每周生成独立付款链接与日期' },
  { value: 'biweekly', label: '每两周分批付款', desc: '每 14 天自动生成一期付款链接与应付金额' },
  { value: 'monthly', label: '按月分批付款', desc: '适合季付/年付车次，按月自动拆分付款计划' },
  { value: 'custom', label: '自定义分期期数', desc: '自由指定 2–12 期，系统均分金额并排定日期' },
] as const

/** 将用户手工输入的各类日期文本（如 2026/12/1、2026.12.01、20261201）自动标准化为 YYYY-MM-DD */
function normalizeDateText(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`
  const sep = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/)
  if (sep) return `${sep[1]}-${sep[2].padStart(2, '0')}-${sep[3].padStart(2, '0')}`
  return s
}

function previewInstallments(
  totalAmount: string,
  currency: string,
  planType: string,
  customCount: number,
  periodStart: string,
  periodEnd: string,
) {
  const DAY = 24 * 60 * 60 * 1000
  const normStart = normalizeDateText(periodStart)
  const normEnd = normalizeDateText(periodEnd)
  const startMs = normStart && Number.isFinite(Date.parse(normStart)) ? Date.parse(normStart) : Date.now()
  const endMs = normEnd && Number.isFinite(Date.parse(normEnd)) ? Date.parse(normEnd) : startMs + 30 * DAY
  const spanDays = Math.max(1, Math.round((endMs - startMs) / DAY))
  let count = 1
  let stepDays = 0
  if (planType === 'weekly') {
    stepDays = 7
    count = Math.max(2, Math.min(12, Math.round(spanDays / 7) || 4))
  } else if (planType === 'biweekly') {
    stepDays = 14
    count = Math.max(2, Math.min(12, Math.round(spanDays / 14) || 2))
  } else if (planType === 'monthly') {
    stepDays = 30
    count = Math.max(2, Math.min(12, Math.round(spanDays / 30) || 3))
  } else if (planType === 'custom') {
    count = Math.max(2, Math.min(12, customCount || 2))
    stepDays = Math.max(1, Math.floor(spanDays / count))
  }
  const totalNum = Number.parseFloat(totalAmount)
  const totalCents = Number.isFinite(totalNum) && totalNum > 0 ? Math.round(totalNum * 100) : 0
  const baseCents = Math.floor(totalCents / count)
  const remainder = totalCents - baseCents * count
  const items: { index: number; due_date: string; amount: string; currency: string }[] = []
  for (let i = 0; i < count; i++) {
    const cents = i === count - 1 ? baseCents + remainder : baseCents
    const d = new Date(startMs + i * stepDays * DAY)
    const due = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
    items.push({ index: i + 1, due_date: due, amount: String(Number((cents / 100).toFixed(2))), currency })
  }
  return items
}

/** 4 步引导式发起拼车向导（自动绑定 LinuxDO 账号、支持手工文本输入日期、支持开启上车审查） */
export function CreateRideWizard({
  open,
  user,
  products,
  defaultProductId,
  myDriverCredit,
  onClose,
  onCreated,
}: {
  open: boolean
  user: User | null
  products: CarpoolProduct[]
  defaultProductId: string
  myDriverCredit: DriverCreditEvaluation | null
  onClose: () => void
  onCreated: (rideId: string) => void
}) {
  const [step, setStep] = useState(1)
  const [productId, setProductId] = useState(defaultProductId)
  const [title, setTitle] = useState('')
  const [totalSeats, setTotalSeats] = useState('4')
  const [requireApproval, setRequireApproval] = useState(false)
  const [customParams, setCustomParams] = useState<Record<string, string>>({})
  const [pricePerSeat, setPricePerSeat] = useState('28')
  const [priceCurrency, setPriceCurrency] = useState('LDC')
  const [paymentMethod, setPaymentMethod] = useState('ldc')
  const [paymentTarget, setPaymentTarget] = useState('')
  const [fromUnifiedLdc, setFromUnifiedLdc] = useState(false)
  const [paymentPlanType, setPaymentPlanType] = useState<'full' | 'weekly' | 'biweekly' | 'monthly' | 'custom'>('weekly')
  const [installmentCount, setInstallmentCount] = useState('4')
  const [agreedStandard, setAgreedStandard] = useState(false)
  const [agreementText, setAgreementText] = useState('')
  const [busy, setBusy] = useState(false)

  const product = useMemo(() => products.find((p) => p.id === productId) ?? products[0] ?? null, [products, productId])
  const minDriverLv = product?.min_driver_trust_level ?? 2
  const canDriveThis = Boolean(user && (user.is_admin || user.trust_level >= minDriverLv))

  useEffect(() => {
    if (open && products.length) {
      const target = products.find((p) => p.id === defaultProductId) ?? products[0]
      setStep(1)
      setProductId(target.id)
      setAgreementText(target.standard_agreement)
      setPriceCurrency(target.default_currency || 'LDC')
      setPaymentMethod((target.default_currency || 'LDC') === 'LDC' ? 'ldc' : 'custom_link')
      setPaymentTarget(user?.username ?? '')
      setFromUnifiedLdc(false)
      communityApi
        .prefs()
        .then((pr) => {
          const saved = (pr.ldc_receive_target || pr.tip_url || '').trim()
          if (saved) {
            setPaymentTarget(saved)
            setFromUnifiedLdc(true)
          }
        })
        .catch(() => {})
      setRequireApproval(false)
      setAgreedStandard(false)
      setCustomParams({})
      setTitle('')
      setPaymentPlanType('weekly')
      setInstallmentCount('4')
    }
  }, [open, defaultProductId, products, user?.username])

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

  const schedulePreview = useMemo(
    () =>
      previewInstallments(
        pricePerSeat,
        priceCurrency,
        paymentPlanType,
        Number(installmentCount) || 4,
        customParams.period_start ?? '',
        customParams.period_end ?? '',
      ),
    [pricePerSeat, priceCurrency, paymentPlanType, installmentCount, customParams.period_start, customParams.period_end],
  )

  const validateStep = (s: number): boolean => {
    if (!product) return false
    if (s === 1) {
      if (!canDriveThis) {
        toast.error(`该产品要求社区信任等级达到 ${minDriverLv} 级及以上才可开车（当前 ${user?.trust_level ?? 0} 级）`)
        return false
      }
      const seats = Number(totalSeats)
      if (!Number.isFinite(seats) || seats < 1 || seats > 50) {
        toast.error('招募车位数需在 1 到 50 之间')
        return false
      }
    }
    if (s === 2) {
      for (const f of product.param_schema) {
        const raw = (customParams[f.key] ?? '').trim()
        const val = f.type === 'date' ? normalizeDateText(raw) : raw
        if (f.required && !val) {
          toast.error(`请填写必填参数「${f.label}」`)
          return false
        }
      }
    }
    if (s === 3) {
      if ((priceCurrency === 'LDC' || paymentMethod === 'ldc') && !paymentTarget.trim()) {
        toast.error('选择 LDC 收款时，请填写您的 LINUX DO Credit 收款信息（用户名或收款链接）')
        return false
      }
    }
    return true
  }

  const nextStep = () => {
    if (validateStep(step)) setStep((s) => Math.min(4, s + 1))
  }

  const submit = async () => {
    if (!product) return
    if (!agreedStandard) return toast.error('请先阅读并勾选同意产品标准协议')
    setBusy(true)
    try {
      const normalizedParams: Record<string, string> = {}
      for (const f of product.param_schema) {
        const v = (customParams[f.key] ?? '').trim()
        if (v) normalizedParams[f.key] = f.type === 'date' ? normalizeDateText(v) : v
      }
      const r = await carpoolApi.createRide({
        product_id: product.id,
        title: title.trim() || undefined,
        total_seats: Number(totalSeats) || 4,
        require_approval: paymentMethod === 'alipay_redpacket' ? true : requireApproval,
        agreed_standard: true,
        agreement_text: agreementText,
        custom_params: normalizedParams,
        price_per_seat: pricePerSeat.trim(),
        price_currency: priceCurrency,
        payment_method: priceCurrency === 'LDC' ? 'ldc' : paymentMethod,
        payment_target: paymentTarget.trim(),
        payment_plan_type: paymentPlanType,
        installment_count: paymentPlanType === 'custom' ? Number(installmentCount) || 2 : undefined,
        period_start: normalizedParams.period_start,
        period_end: normalizedParams.period_end,
        subscription_cycle: normalizedParams.subscription_cycle,
        delivery_method: normalizedParams.delivery_method,
      })
      toast.success(`拼车发起成功！已生成支付计划并写入区块 #${r.chain_block.block_index}`)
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
          <DialogTitle>发起拼车向导（第 {step} / 4 步）</DialogTitle>
          <DialogDescription>按步骤逐步完成配置，联系方式自动绑定您的 LinuxDO 账户。</DialogDescription>
        </DialogHeader>

        {/* 步骤进度条 */}
        <div className="grid grid-cols-4 gap-1.5">
          {STEPS.map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => (s.num < step ? setStep(s.num) : undefined)}
              className={`flex flex-col items-start rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                step === s.num
                  ? 'border-primary bg-primary/10 font-medium text-primary'
                  : s.num < step
                    ? 'border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                    : 'bg-muted/30 text-muted-foreground'
              }`}
            >
              <span className="text-[10px]">步骤 {s.num}</span>
              <span className="truncate">{s.title}</span>
            </button>
          ))}
        </div>

        {product ? (
          <div className="flex flex-col gap-4 py-1">
            {/* Step 1: 产品与审查规则 */}
            {step === 1 ? (
              <>
                <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
                    <BookOpen className="size-3.5 text-primary" />
                    填写参考与隐私规则
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    <li>本平台<strong>禁止站外联系方式</strong>，联系方式已自动绑定为您的 LinuxDO 账户（<strong>@{user?.username}</strong>）。</li>
                    <li>在成员正式加入拼车前，您的用户名会被隐藏（仅展示头像与信用等级）；成员加入后仅可见您的 LinuxDO 账户，彼此不暴露其他成员。</li>
                  </ul>
                </div>

                {!canDriveThis ? (
                  <Alert variant="destructive">
                    <AlertTriangle className="size-4" />
                    <AlertTitle>社区信任等级未达到开车门槛</AlertTitle>
                    <AlertDescription className="text-xs">
                      「{product.name}」要求社区信任等级 ≥ {minDriverLv} 级才可开车，您当前为 {user?.trust_level ?? 0} 级。
                    </AlertDescription>
                  </Alert>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label>选择拼车产品</Label>
                    <select
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={product.id}
                      onChange={(e) => handleProductChange(e.target.value)}
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}（需 TL≥{p.min_driver_trust_level ?? 2} · 车主费 {ldc(p.driver_fee_cents)} LDC）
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

                <div className="flex flex-col gap-1.5">
                  <Label>车次标题（可选）</Label>
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={`参考：${product.name} 美区长期稳车（满员即发）`}
                  />
                </div>

                {/* 车主审查开关 */}
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border bg-muted/20 p-3 text-xs">
                  <input
                    type="checkbox"
                    checked={requireApproval}
                    onChange={(e) => setRequireApproval(e.target.checked)}
                    className="mt-0.5 size-4"
                  />
                  <div className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">开启「上车需经车主审查同意」</span>
                    <span className="text-muted-foreground">
                      开启后，成员申请上车时需先支付管理员设定的审查押金（{ldc(product.apply_deposit_cents ?? 500)} LDC），请求将递交由您审查；您审核通过后，系统才会提醒对方支付全款并正式上车。
                    </span>
                  </div>
                </label>
              </>
            ) : null}

            {/* Step 2: 周期与车辆参数（修复日期手工输入识别） */}
            {step === 2 ? (
              <>
                <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
                    <CalendarClock className="size-3.5 text-primary" />
                    参数与日期填写参考
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    <li>日期栏支持<strong>直接敲数字输入</strong>（如 <code>2026-12-01</code>、<code>2026/12/1</code> 或 <code>20261201</code>），也可点右侧日历快速选择，无需反复点击弹窗。</li>
                    <li>开始与结束周期会自动用于下一步「分批付款时间表」排期，并在到期前 3 天站内提醒。</li>
                  </ul>
                </div>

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
                      ) : f.type === 'date' ? (
                        <div className="flex gap-1.5">
                          <Input
                            type="text"
                            inputMode="numeric"
                            placeholder={f.placeholder || '例如 2026-12-01'}
                            value={customParams[f.key] ?? ''}
                            onChange={(e) => setCustomParams((prev) => ({ ...prev, [f.key]: e.target.value }))}
                            onBlur={(e) => {
                              const norm = normalizeDateText(e.target.value)
                              if (norm !== e.target.value) {
                                setCustomParams((prev) => ({ ...prev, [f.key]: norm }))
                              }
                            }}
                          />
                          <input
                            type="date"
                            aria-label={`选择${f.label}`}
                            value={
                              /^\d{4}-\d{2}-\d{2}$/.test(normalizeDateText(customParams[f.key] ?? ''))
                                ? normalizeDateText(customParams[f.key] ?? '')
                                : ''
                            }
                            onChange={(e) => {
                              if (e.target.value) {
                                setCustomParams((prev) => ({ ...prev, [f.key]: e.target.value }))
                              }
                            }}
                            className="h-9 w-10 shrink-0 cursor-pointer rounded-md border bg-background px-1.5 text-xs"
                          />
                        </div>
                      ) : (
                        <Input
                          type={f.type === 'number' ? 'number' : 'text'}
                          placeholder={f.placeholder || `请输入${f.label}`}
                          value={customParams[f.key] ?? ''}
                          onChange={(e) => setCustomParams((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </>
            ) : null}

            {/* Step 3: LDC 收款与分批付款 */}
            {step === 3 ? (
              <>
                <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
                    <Coins className="size-3.5 text-primary" />
                    LDC 收款与分批付款教程
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    <li>选择 <strong>LDC</strong> 时，请填写您的 <strong>LINUX DO Credit 收款信息</strong>（用户名或 <code>https://credit.linux.do/...</code> 收款链接），成员上车后可直接向您付款。</li>
                    <li>开启<strong>分批付款</strong>（如 1 个月周期选「按周分批付款」），系统会自动生成每期付款金额、应付日期与独立付款链接。</li>
                  </ul>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1.5">
                    <Label>单人整期总车费</Label>
                    <Input value={pricePerSeat} onChange={(e) => setPricePerSeat(e.target.value)} placeholder="例如 28" />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label>计价单位</Label>
                    <select
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={priceCurrency}
                      onChange={(e) => {
                        const v = e.target.value
                        setPriceCurrency(v)
                        if (v === 'LDC') setPaymentMethod('ldc')
                        else if (v === 'CNY' && paymentMethod === 'ldc') {
                          setPaymentMethod('alipay_redpacket')
                          setRequireApproval(true)
                        }
                      }}
                    >
                      <option value="LDC">LDC (LINUX DO Credit)</option>
                      <option value="CNY">CNY (人民币)</option>
                      <option value="USD">USD (美元)</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label>收款方式</Label>
                    <select
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={priceCurrency === 'LDC' ? 'ldc' : paymentMethod}
                      disabled={priceCurrency === 'LDC'}
                      onChange={(e) => {
                        const v = e.target.value
                        setPaymentMethod(v)
                        if (v === 'alipay_redpacket') {
                          setPriceCurrency('CNY')
                          setRequireApproval(true)
                        }
                      }}
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {paymentMethod === 'alipay_redpacket' ? (
                  <Alert variant="destructive">
                    <AlertTriangle className="size-4" />
                    <AlertTitle>高风险警告：人民币 · 支付宝口令红包完全脱离平台监管</AlertTitle>
                    <AlertDescription className="text-xs">
                      此交易完全脱离 DO Exchange 平台监管，平台无法核验口令红包金额或追回资金，请务必反复确认避免财产损失！系统已强制为您开启「经车主同意才能上车」，口令红包将采用 AES-256-GCM 加密存储并仅对车主展示。
                    </AlertDescription>
                  </Alert>
                ) : null}

                {priceCurrency === 'LDC' && fromUnifiedLdc ? (
                  <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
                    已自动读取您在「我的 → 统一 LDC 收款设置」中保存的收款信息，无需重复填写。
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <Label>
                    {priceCurrency === 'LDC'
                      ? '您的 LINUX DO Credit 收款信息（已自动读取「我的」统一设置）'
                      : paymentMethod === 'alipay_redpacket'
                        ? '收款备注（成员将加密提交支付宝口令红包给您）'
                        : '您的收款账号或直付链接'}
                  </Label>
                  <Input
                    value={paymentTarget}
                    onChange={(e) => setPaymentTarget(e.target.value)}
                    placeholder={
                      priceCurrency === 'LDC'
                        ? '参考：您的 LinuxDO 用户名（如 StarFox）或 https://credit.linux.do/... 收款链接'
                        : '参考：https:// 开头的收款链接'
                    }
                  />
                </div>

                <div className="flex flex-col gap-2 rounded-lg border p-3">
                  <Label>付款节奏（支持分批付款）</Label>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {PLAN_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setPaymentPlanType(opt.value)}
                        className={`flex flex-col gap-0.5 rounded-md border p-2.5 text-left text-xs transition-colors ${
                          paymentPlanType === opt.value ? 'border-primary bg-primary/10' : 'hover:bg-muted/40'
                        }`}
                      >
                        <span className="font-medium">{opt.label}</span>
                        <span className="text-[11px] text-muted-foreground">{opt.desc}</span>
                      </button>
                    ))}
                  </div>
                  {paymentPlanType === 'custom' ? (
                    <div className="mt-1 flex items-center gap-2">
                      <Label className="text-xs">自定义期数（2–12 期）：</Label>
                      <Input
                        type="number"
                        min={2}
                        max={12}
                        value={installmentCount}
                        onChange={(e) => setInstallmentCount(e.target.value)}
                        className="h-8 w-24 text-xs"
                      />
                    </div>
                  ) : null}

                  <div className="mt-2 rounded-md bg-muted/30 p-2.5 text-xs">
                    <div className="mb-1.5 font-medium">
                      系统自动生成的付款计划预览（共 {schedulePreview.length} 期）：
                    </div>
                    <div className="flex flex-col gap-1">
                      {schedulePreview.map((item) => (
                        <div key={item.index} className="flex items-center justify-between rounded bg-background px-2.5 py-1.5">
                          <span>
                            第 {item.index} 期 · 应付日期 <strong>{item.due_date}</strong>
                          </span>
                          <Badge variant="outline">
                            {item.amount} {item.currency}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            ) : null}

            {/* Step 4: 协议同意、可选修改与上链确认 */}
            {step === 4 ? (
              <>
                {myDriverCredit ? (
                  <Alert variant={myDriverCredit.riskLevel === 'high' ? 'destructive' : 'default'}>
                    {myDriverCredit.riskLevel === 'high' ? (
                      <AlertTriangle className="size-4" />
                    ) : (
                      <CheckCircle2 className="size-4" />
                    )}
                    <AlertTitle>
                      车主信用预评：{myDriverCredit.grade} 级（{myDriverCredit.score} 分 · 平台将展示「{myDriverCredit.recommendation}」）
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

                <div className="flex flex-col gap-3 rounded-lg border p-3">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <ShieldCheck className="size-4 text-primary" />
                    <span>标准协议确认（同意后可按需修改，改动将以 Diff 高亮提示并上链存证）</span>
                  </div>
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
                      <Label>自定义补充或删减条款（可选，下方实时预览 Diff）</Label>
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
              </>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <div>
            {step > 1 ? (
              <Button variant="outline" onClick={() => setStep((s) => s - 1)} disabled={busy}>
                <ChevronLeft className="size-4" />
                上一步
              </Button>
            ) : (
              <Button variant="outline" onClick={onClose} disabled={busy}>
                取消
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {step < 4 ? (
              <Button onClick={nextStep} disabled={busy || (step === 1 && !canDriveThis)}>
                下一步
                <ChevronRight className="size-4" />
              </Button>
            ) : (
              <Button onClick={submit} disabled={busy || !agreedStandard}>
                {busy ? '正在发起并写入区块链…' : '确认发起拼车并上链'}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
