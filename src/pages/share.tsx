import { useEffect, useState, type FormEvent } from 'react'
import { Coins, Repeat } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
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
import { RequestProductDialog } from '@/components/request-product-dialog'

import { api, ApiError, ldc, loginUrl, parseLdc, type Limits, type Product, type User } from '@/lib/api'
import { extrasApi } from '@/lib/extras-api'
import { applyFormatPrefix, checkAgainstFormat } from '../../worker/code-format'

type Props = {
  user: User | null
  limits: Limits | null
  version: number
  initialShare?: { productKey: string; voluntary?: boolean } | null
  onShared: () => void
}

export function SharePage({ user, limits, version, initialShare, onShared }: Props) {
  const [products, setProducts] = useState<Product[] | null>(null)
  const [key, setKey] = useState('')
  const [codes, setCodes] = useState('')
  const [uses, setUses] = useState('')
  const [expiryInputMode, setExpiryInputMode] = useState<'activated' | 'direct'>('activated')
  const [activatedAtInput, setActivatedAtInput] = useState('')
  const [expiresAtInput, setExpiresAtInput] = useState('')
  const [note, setNote] = useState('')
  const [priceInput, setPriceInput] = useState('')
  const [ldcClientId, setLdcClientId] = useState('')
  const [ldcClientSecret, setLdcClientSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [voluntaryKey, setVoluntaryKey] = useState<string | null>(null)

  useEffect(() => {
    if (!initialShare) return
    setKey(initialShare.productKey)
    setVoluntaryKey(initialShare.voluntary ? initialShare.productKey : null)
    setCodes('')
    setUses('')
    setActivatedAtInput('')
    setExpiresAtInput('')
    setPriceInput('')
    setAppealCandidate(null)
  }, [initialShare])
  const [appealCandidate, setAppealCandidate] = useState<{ code: string; message: string } | null>(null)
  const [appealOpen, setAppealOpen] = useState(false)
  const [appealReason, setAppealReason] = useState('')
  const [appealBusy, setAppealBusy] = useState(false)

  // 没登录时这个页面只显示登录提示，不拉产品列表
  useEffect(() => {
    if (!user) return
    api
      .products()
      .then((r) => setProducts([...r.products].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))))
      .catch(() => setProducts([]))
  }, [version, user?.id])

  const product = products?.find((p) => p.key === key) ?? null
  const multi = product?.mode === 'multi'
  const lines = multi ? (codes.trim() ? [codes.trim()] : []) : codes.split('\n').map((s) => s.trim()).filter(Boolean)
  const left =
    product && product.max_codes_per_user !== null ? Math.max(0, product.max_codes_per_user - product.mine_codes) : null
  const blocked = !!product && ((multi && product.mine_codes > 0) || left === 0)
  const parsedUses = uses.trim() ? Number(uses) : null
  const missingUses = !!product && multi && !uses.trim()
  const badUses =
    !!product &&
    multi &&
    parsedUses !== null &&
    (!Number.isInteger(parsedUses) || parsedUses < 1 || parsedUses > product.max_uses)
  const expiryMode = product?.expiry_mode ?? 'none'
  const fixedHours = product?.expiry_duration_hours ?? null
  const useActivatedMode = Boolean(fixedHours && fixedHours > 0 && expiryInputMode === 'activated')
  const parsedActivatedAt = activatedAtInput ? new Date(activatedAtInput).getTime() : null
  const computedExpiresAt =
    useActivatedMode && parsedActivatedAt && Number.isFinite(parsedActivatedAt) && fixedHours
      ? parsedActivatedAt + fixedHours * 3_600_000
      : null
  const parsedExpiresAt = useActivatedMode
    ? computedExpiresAt
    : expiresAtInput
      ? new Date(expiresAtInput).getTime()
      : null
  const missingExpiry = expiryMode === 'required' && (useActivatedMode ? !activatedAtInput : !expiresAtInput)
  const badExpiry =
    expiryMode !== 'none' &&
    parsedExpiresAt !== null &&
    (!Number.isFinite(parsedExpiresAt) || parsedExpiresAt <= Date.now())
  // 提交前先按格式查一遍，不对的直接标出来
  const badLine = product?.code_format
    ? lines.map((l) => ({ l, why: checkAgainstFormat(product.code_format!, l) })).find((x) => x.why)
    : undefined

  if (!user) {
    return (
      <Card className="mx-auto max-w-xl">
        <CardHeader>
          <CardTitle>登录后才能分享</CardTitle>
          <CardDescription>用 LinuxDO 账号登录，分享出去的码谁领走了、有没有道谢，你都能看到。</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild>
            <a href={loginUrl}>用 LINUX DO 登录</a>
          </Button>
        </CardFooter>
      </Card>
    )
  }

  const pick = (k: string) => {
    setKey(k)
    if (k !== voluntaryKey) setVoluntaryKey(null)
    setCodes('')
    setUses('')
    setActivatedAtInput('')
    setExpiresAtInput('')
    const nextProd = products?.find((p) => p.key === k)
    setExpiryInputMode(nextProd?.expiry_duration_hours ? 'activated' : 'direct')
    setPriceInput(nextProd?.paid_price_cents ? ldc(nextProd.paid_price_cents) : '')
    setAppealCandidate(null)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!product) return
    setBusy(true)
    try {
      const isPaid = (product.paid_price_cents ?? 0) > 0
      let priceCents: number | undefined
      const cid = ldcClientId.trim()
      const csec = ldcClientSecret.trim()
      if (isPaid) {
        if (cid.length < 4 || csec.length < 4 || /\s/.test(cid) || /\s/.test(csec)) {
          setBusy(false)
          return toast.error('付费直付产品必须填写有效的 LINUX DO Credit Client ID 和 Client Secret（不能包含空格）')
        }
        if (product.price_adjust_allowed) {
          const parsed = priceInput.trim() ? parseLdc(priceInput) : product.paid_price_cents!
          const pMin = product.price_adjust_min_cents ?? product.paid_price_cents!
          const pMax = product.price_adjust_max_cents ?? product.paid_price_cents!
          if (parsed === null || parsed < pMin || parsed > pMax) {
            setBusy(false)
            return toast.error(`定价需在允许范围 ${ldc(pMin)} ~ ${ldc(pMax)} LDC 之间`)
          }
          priceCents = parsed
        } else {
          priceCents = product.paid_price_cents
        }
      }
      const r = await api.share({
        product_key: product.key,
        codes: multi ? codes.trim() : codes,
        note,
        uses: multi && uses.trim() ? Number(uses) : undefined,
        activated_at: expiryMode !== 'none' && useActivatedMode && parsedActivatedAt ? parsedActivatedAt : undefined,
        expires_at: expiryMode !== 'none' && !useActivatedMode && parsedExpiresAt ? parsedExpiresAt : undefined,
        price_cents: priceCents,
        ldc_client_id: isPaid ? cid : undefined,
        ldc_client_secret: isPaid ? csec : undefined,
      })
      if (r.added === 0) {
        const msg = '这些码已经在池子里，无法重复分享'
        toast.error(msg)
        if (lines[0]) setAppealCandidate({ code: lines[0], message: msg })
      } else {
        const isVoluntary = voluntaryKey === product.key && !r.relayed
        toast(`已放入 ${r.added} 个码${r.duplicates ? `，${r.duplicates} 个重复已跳过` : ''}`, {
          description: r.relayed
            ? '已记为接力：这个码被别人领走后，你的押金会自动退回'
            : isVoluntary
              ? '感谢你的自愿接力！邀请码已放回码池，让互助继续传递'
              : undefined,
        })
        setCodes('')
        setUses('')
        setActivatedAtInput('')
        setExpiresAtInput('')
        setNote('')
        setLdcClientSecret('')
        setAppealCandidate(null)
        onShared()
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '分享失败'
      toast.error(msg)
      if (err instanceof ApiError && ['used_code', 'invalid_code', 'duplicate_in_batch'].includes(err.code) && lines[0]) {
        setAppealCandidate({ code: lines[0], message: msg })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <CardTitle>分享邀请码</CardTitle>
        <CardDescription>
          码会藏起来，别人只能看到产品名和剩余数量。系统会随机轮流把大家的码发给新用户，每个分享者都能被用到。
        </CardDescription>
      </CardHeader>
      <form onSubmit={submit}>
        <CardContent className="flex flex-col gap-6">
          {voluntaryKey && product && voluntaryKey === product.key ? (
            <Alert>
              <Repeat />
              <AlertTitle>自愿接力 · {product.name}</AlertTitle>
              <AlertDescription>
                已为你选中「{product.name}」。填入你使用后获得的新邀请码即可自愿放回码池，实现互助互补。
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-col gap-3">
            <Label>选择产品</Label>
            {products === null ? (
              <Skeleton className="h-10" />
            ) : products.length === 0 ? (
              <p className="text-sm text-muted-foreground">还没有产品。可以申请一个，管理员通过后就能在这里选。</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {products.map((p) => (
                  <Button
                    key={p.key}
                    type="button"
                    size="sm"
                    variant={p.key === key ? 'default' : 'outline'}
                    className="h-auto min-h-8 max-w-full whitespace-normal"
                    onClick={() => pick(p.key)}
                  >
                    {p.name}
                  </Button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              没有你要的产品？
              <Button type="button" size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => setRequesting(true)}>
                申请新产品
              </Button>
            </div>
          </div>

          {product ? (
            <>
              <Alert>
                <AlertTitle className="flex flex-wrap items-center gap-2">
                  {product.name}
                  <Badge variant="outline">
                    {multi ? `一码多用 · 每码最多 ${product.max_uses} 人用` : '一次性码'}
                  </Badge>
                  {expiryMode !== 'none' ? (
                    <Badge variant={expiryMode === 'required' ? 'secondary' : 'outline'}>
                      {expiryMode === 'required' ? '需填有效期（过期自动销毁）' : '可选填有效期'}
                      {fixedHours ? ` · 固定 ${fixedHours} 小时` : ''}
                    </Badge>
                  ) : null}
                </AlertTitle>
                <AlertDescription>
                  {product.description ? <p>{product.description}</p> : null}
                  <p>
                    {multi
                      ? '一码多用式：每人放一个码，提交时请选择该码的可用次数，每被领一次自动减一，你也可以随时在「我的」里改。'
                      : left !== null
                        ? `一次性码：每个码只发给一个人，可一次提交多个。每人最多放 ${product.max_codes_per_user} 个，你还能放 ${left} 个。`
                        : '一次性码：每个码只发给一个人，允许一次提交多个码。'}
                  </p>
                  {product.format_hint ? <p>格式：{product.format_hint}</p> : null}
                  {product.redeem_window_minutes > 0 ? (
                    <p>领到的人会被提醒在 {windowText(product.redeem_window_minutes)}内兑换。</p>
                  ) : null}
                  {product.share_reward_cents || product.claim_reward_cents ? (
                    <p className="flex items-center gap-1 text-foreground">
                      <Coins className="size-4" />
                      {[
                        product.share_reward_cents ? `码首次被领、没人反馈无效，奖励 ${ldc(product.share_reward_cents)} LDC` : '',
                        product.claim_reward_cents ? `每被领一次再奖励 ${ldc(product.claim_reward_cents)} LDC` : '',
                      ]
                        .filter(Boolean)
                        .join('；')}
                    </p>
                  ) : null}
                </AlertDescription>
              </Alert>

              {blocked ? (
                <p className="text-sm text-muted-foreground">
                  {multi
                    ? `你已经分享过 ${product.name} 的码了，可以在「我的」里改剩余次数。`
                    : `你在 ${product.name} 的名额已经用完，撤回旧码后可以再放。`}
                </p>
              ) : multi ? (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="code">你的邀请码</Label>
                    {product.code_format?.hint || product.format_hint ? (
                      <div className="flex flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                        {product.code_format?.hint ? (
                          <p className="font-medium text-foreground">格式提示：{product.code_format.hint}</p>
                        ) : null}
                        {product.format_hint ? <p>格式要求：{product.format_hint}</p> : null}
                      </div>
                    ) : null}
                    <div className="flex items-center">
                      {product.code_format?.prefix ? (
                        <span className="inline-flex h-9 max-w-[55%] shrink-0 items-center truncate rounded-l-md border border-r-0 bg-muted px-2.5 font-mono text-xs text-muted-foreground">
                          {product.code_format.prefix}
                        </span>
                      ) : null}
                      <Input
                        id="code"
                        value={codes}
                        onChange={(e) => setCodes(e.target.value)}
                        placeholder={
                          product.code_format?.prefix ? '只需补充后半部分' : '邀请码或邀请链接'
                        }
                        className={`font-mono ${product.code_format?.prefix ? 'rounded-l-none' : ''}`}
                        maxLength={1000}
                        required
                      />
                    </div>
                    {product.code_format?.prefix && codes.trim() && !badLine ? (
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        完整内容：{applyFormatPrefix(product.code_format, codes)}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="uses">选择可使用次数（必填，1–{product.max_uses}）</Label>
                    <div className="flex flex-wrap items-center gap-2">
                      {[...new Set([1, 2, 3, 5, 10, product.max_uses])]
                        .filter((n) => n >= 1 && n <= product.max_uses)
                        .sort((a, b) => a - b)
                        .map((n) => {
                          const v = String(n)
                          return (
                            <Button
                              key={v}
                              type="button"
                              size="sm"
                              variant={uses === v ? 'default' : 'outline'}
                              onClick={() => setUses(v)}
                            >
                              {v} 次
                            </Button>
                          )
                        })}
                      <Input
                        id="uses"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={product.max_uses}
                        value={uses}
                        onChange={(e) => setUses(e.target.value)}
                        placeholder="自定义次数"
                        className="h-8 w-28"
                        required
                      />
                    </div>
                    <p className={`text-xs ${badUses ? 'text-destructive' : 'text-muted-foreground'}`}>
                      {badUses
                        ? `可用次数需要是 1 到 ${product.max_uses} 的整数。`
                        : uses.trim()
                          ? `这个码将最多发给 ${uses.trim()} 个不同的人。`
                          : '请先选择或输入这个码还能给几个人用。'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="codes">邀请码（可一次填多个，一行一个）</Label>
                  {product.code_format?.prefix || product.code_format?.hint || product.format_hint ? (
                    <div className="flex flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                      {product.code_format?.prefix ? (
                        <p className="font-mono text-foreground">
                          固定前缀：{product.code_format.prefix}（每行只需补充后半部分）
                        </p>
                      ) : null}
                      {product.code_format?.hint ? (
                        <p className="font-medium text-foreground">格式提示：{product.code_format.hint}</p>
                      ) : null}
                      {product.format_hint ? <p>格式要求：{product.format_hint}</p> : null}
                    </div>
                  ) : null}
                  <Textarea
                    id="codes"
                    value={codes}
                    onChange={(e) => setCodes(e.target.value)}
                    placeholder={
                      product.code_format?.prefix
                        ? '一行一个，只需填写前缀后面的部分'
                        : product.code_format?.accept === 'url'
                          ? '一行一个邀请链接\nhttps://…'
                          : '一行一个，每个码都是独立的\nABCD-1234\nEFGH-5678'
                    }
                    className="min-h-32 font-mono"
                    required
                  />
                  {product.code_format?.prefix && lines.length > 0 && !badLine ? (
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      拼合预览：{applyFormatPrefix(product.code_format, lines[0])}
                      {lines.length > 1 ? ` 等 ${lines.length} 个` : ''}
                    </p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    识别到 {lines.length} 个。24 小时内最多分享 {limits?.maxSharesPerDay ?? 30} 个。
                    {product.has_pattern && !product.code_format ? ' 格式不对的码会被拒绝。' : ''}
                  </p>
                </div>
              )}

              {!blocked && (product.paid_price_cents ?? 0) > 0 ? (
                <div className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-50/40 p-3.5 dark:bg-amber-950/20">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-amber-800 dark:text-amber-300">
                      <Coins className="size-4" />
                      付费直付产品 · 仅支持 LINUX DO Credit 商户收款
                    </span>
                    <Badge variant="outline">
                      基准价 {ldc(product.paid_price_cents)} LDC
                    </Badge>
                  </div>
                  {product.price_adjust_allowed ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="share-price-input">
                        你的定价（允许微调范围：{ldc(product.price_adjust_min_cents ?? product.paid_price_cents)} ~{' '}
                        {ldc(product.price_adjust_max_cents ?? product.paid_price_cents)} LDC）
                      </Label>
                      <Input
                        id="share-price-input"
                        inputMode="decimal"
                        placeholder={ldc(product.paid_price_cents)}
                        value={priceInput}
                        onChange={(e) => setPriceInput(e.target.value)}
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      该产品为固定定价 {ldc(product.paid_price_cents)} LDC（管理员未开启价格微调）。
                    </p>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="share-ldc-cid">LDC Client ID（必填）</Label>
                      <Input
                        id="share-ldc-cid"
                        autoComplete="off"
                        maxLength={200}
                        required
                        placeholder="你的 LINUX DO Credit 商户 Client ID"
                        value={ldcClientId}
                        onChange={(e) => setLdcClientId(e.target.value)}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="share-ldc-csec">LDC Client Secret（必填）</Label>
                      <Input
                        id="share-ldc-csec"
                        type="password"
                        autoComplete="new-password"
                        maxLength={200}
                        required
                        placeholder="仅用于后端生成付款链接，不会展示给买家"
                        value={ldcClientSecret}
                        onChange={(e) => setLdcClientSecret(e.target.value)}
                      />
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    收款信息仅支持填写 LINUX DO Credit 商户凭证，不支持普通文本。Client Secret 仅由服务器保存用于签名生成买家直付链接，绝不向前端或买家暴露。
                  </p>
                </div>
              ) : null}

              {!blocked && expiryMode !== 'none' ? (
                <div className="flex flex-col gap-2.5 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={useActivatedMode ? 'activated-at' : 'expires-at'}>
                      邀请码有效期（{expiryMode === 'required' ? '必填' : '可选'}）
                    </Label>
                    {fixedHours ? (
                      <div className="flex gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant={useActivatedMode ? 'default' : 'outline'}
                          className="h-7 px-2 text-xs"
                          onClick={() => setExpiryInputMode('activated')}
                        >
                          填启动时间（自动 +{fixedHours}h）
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={!useActivatedMode ? 'default' : 'outline'}
                          className="h-7 px-2 text-xs"
                          onClick={() => setExpiryInputMode('direct')}
                        >
                          直接填到期时间
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {useActivatedMode ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id="activated-at"
                        type="datetime-local"
                        value={activatedAtInput}
                        onChange={(e) => setActivatedAtInput(e.target.value)}
                        className="h-8 w-56"
                        required={expiryMode === 'required'}
                      />
                      {expiryMode === 'optional' && activatedAtInput ? (
                        <Button type="button" size="sm" variant="ghost" onClick={() => setActivatedAtInput('')}>
                          清除
                        </Button>
                      ) : null}
                      {computedExpiresAt ? (
                        <span className="text-xs font-medium text-foreground">
                          自动推算到期：{new Date(computedExpiresAt).toLocaleString('zh-CN', { hour12: false })}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id="expires-at"
                        type="datetime-local"
                        value={expiresAtInput}
                        onChange={(e) => setExpiresAtInput(e.target.value)}
                        className="h-8 w-56"
                        required={expiryMode === 'required'}
                      />
                      {expiryMode === 'optional' && expiresAtInput ? (
                        <Button type="button" size="sm" variant="ghost" onClick={() => setExpiresAtInput('')}>
                          清除
                        </Button>
                      ) : null}
                    </div>
                  )}

                  <p className={`text-xs ${badExpiry ? 'text-destructive' : 'text-muted-foreground'}`}>
                    {badExpiry
                      ? useActivatedMode
                        ? `按该产品 ${fixedHours} 小时有效期推算，该邀请码已过期，请核对启动时间。`
                        : '到期时间必须是未来的时间。'
                      : useActivatedMode
                        ? `该产品单码固定有效时长为 ${fixedHours} 小时：请填写邀请码何时启动/生成，系统会自动推算到期时间。`
                        : expiryMode === 'required'
                          ? '请直接填写邀请码的具体到期时间；过期后未用完的码会自动销毁。'
                          : '选填：直接填写邀请码到期时间，供领取人参考。'}
                  </p>
                </div>
              ) : null}

              {badLine && !blocked ? (
                <p className="text-sm text-destructive">
                  「{badLine.l.length > 40 ? `${badLine.l.slice(0, 40)}…` : badLine.l}」不符合格式：{badLine.why}
                </p>
              ) : null}

              {blocked ? null : (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="note">留言（可选）</Label>
                  <Input
                    id="note"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="比如：注册时选中国区；用完记得点感谢"
                    maxLength={200}
                  />
                </div>
              )}
            </>
          ) : null}
        </CardContent>
        {product && !blocked ? (
          <CardFooter className="mt-6">
            <Button type="submit" className="w-full" disabled={busy || lines.length === 0 || !!badLine || missingUses || badUses || missingExpiry || badExpiry}>
              {busy ? '提交中…' : multi ? '放入码池' : `放入码池（${lines.length} 个）`}
            </Button>
          </CardFooter>
        ) : null}
      </form>
      {appealCandidate && product ? (
        <div className="px-6 pb-6">
          <Alert>
            <AlertTitle>无法二次分享？可以向管理员申诉</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <p>{appealCandidate.message}。如果你确认该码可以重新进入号池，可以提交申诉说明理由。</p>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setAppealReason('')
                    setAppealOpen(true)
                  }}
                >
                  提交二次分享申诉
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      <Dialog open={appealOpen} onOpenChange={(o) => !o && !appealBusy && setAppealOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>二次分享申诉</DialogTitle>
            <DialogDescription>
              向管理员阐述为什么「{product?.name}」的这个邀请码需要重新进入号池，管理员将决定是否放行。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs break-all">
              {product && appealCandidate ? applyFormatPrefix(product.code_format, appealCandidate.code) : ''}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="appeal-reason">申诉理由（必填）</Label>
              <Textarea
                id="appeal-reason"
                maxLength={500}
                placeholder="例如：之前领取的人没有实际使用，或官方重置了该邀请码的可用额度…"
                value={appealReason}
                onChange={(e) => setAppealReason(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAppealOpen(false)} disabled={appealBusy}>
              取消
            </Button>
            <Button
              disabled={appealBusy || !appealReason.trim() || !product || !appealCandidate}
              onClick={async () => {
                if (!product || !appealCandidate || !appealReason.trim()) return
                setAppealBusy(true)
                try {
                  await extrasApi.submitAppeal({
                    product_key: product.key,
                    code: appealCandidate.code,
                    reason: appealReason.trim(),
                    uses: multi && uses.trim() ? Number(uses) : undefined,
                    note: note.trim() || undefined,
                    activated_at: expiryMode !== 'none' && useActivatedMode && parsedActivatedAt ? parsedActivatedAt : undefined,
                    expires_at: expiryMode !== 'none' && !useActivatedMode && parsedExpiresAt ? parsedExpiresAt : undefined,
                  })
                  toast('已提交二次分享申诉，管理员会在问题处理中审核')
                  setAppealOpen(false)
                  setAppealCandidate(null)
                  setAppealReason('')
                } catch (e) {
                  toast.error(e instanceof ApiError ? e.message : '申诉提交失败')
                } finally {
                  setAppealBusy(false)
                }
              }}
            >
              {appealBusy ? '提交中…' : '提交申诉'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RequestProductDialog open={requesting} onClose={() => setRequesting(false)} />
    </Card>
  )
}

function windowText(min: number) {
  if (min % 1440 === 0) return `${min / 1440} 天`
  if (min % 60 === 0) return `${min / 60} 小时`
  return `${min} 分钟`
}
