import { useCallback, useEffect, useState } from 'react'
import { CarFront, Check, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'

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
import { Textarea } from '@/components/ui/textarea'
import { ApiError, ldc, parseLdc } from '@/lib/api'
import {
  carpoolApi,
  type CarpoolParamField,
  type CarpoolProduct,
  type CarpoolProductRequest,
} from '@/lib/carpool-api'

const DEFAULT_PARAMS: CarpoolParamField[] = [
  { key: 'period_start', label: '预计开车时间', type: 'date', required: true },
  { key: 'period_end', label: '订阅结束周期', type: 'date', required: true },
  { key: 'subscription_cycle', label: '订阅周期', type: 'select', required: true, options: ['月付', '季付', '半年付', '年付'] },
  {
    key: 'delivery_method',
    label: '发放方式',
    type: 'select',
    required: true,
    options: ['家庭组邀请', '独享子账号', '镜像/API 分发', '其他'],
  },
]

const DEFAULT_AGREEMENT = [
  '1. 车主承诺所提供的订阅权益真实有效，并在约定开车时间后 24 小时内完成发放。',
  '2. 拼车成员须在约定时间内通过平台生成的支付链接向车主支付对应费用，不得恶意跳车或外泄共享凭据。',
  '3. 若在订阅周期内出现非成员原因导致的服务中断，车主应按剩余天数折算退款或提供替代方案。',
  '4. 车满发车后，本协议正文、修改差异及订阅起止周期将写入 DO Exchange 区块链存证，作为双方履约凭证。',
].join('\n')

export function AdminCarpoolPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [products, setProducts] = useState<CarpoolProduct[]>([])
  const [requests, setRequests] = useState<CarpoolProductRequest[]>([])
  const [rides, setRides] = useState<
    {
      id: string
      title: string
      status: string
      total_seats: number
      occupied_seats: number
      price_per_seat: string
      price_currency: string
      credit_grade_snapshot: string
      credit_score_snapshot: number
      departed_at: number | null
      departure_block_hash: string | null
      created_at: number
      product_name: string
      driver_username: string
    }[]
  >([])
  const [editing, setEditing] = useState<CarpoolProduct | 'new' | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await carpoolApi.admin.list()
      setProducts(r.products)
      setRequests(r.requests)
      setRides(r.rides)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载拼车管理数据失败')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load, version])

  const review = async (id: string, action: 'approve' | 'reject') => {
    setBusy(true)
    try {
      await carpoolApi.admin.reviewRequest(id, { action })
      toast.success(action === 'approve' ? '已审核通过并加入拼车产品池' : '已拒绝该拼车产品申请')
      await load()
      onChanged()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '审核失败')
    } finally {
      setBusy(false)
    }
  }

  const pendingReqs = requests.filter((r) => r.status === 'pending')

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CarFront className="size-4" />
              拼车独立产品池管理
            </CardTitle>
            <CardDescription>
              配置拼车产品、车主/成员 LDC 手续费、标准协议、动态车辆参数模板与自由选车信用门槛。
            </CardDescription>
          </div>
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" />
            新增拼车产品
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {products.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无拼车产品，点击右上角「新增拼车产品」（例如 Gemini Ultra）。</p>
          ) : (
            products.map((p) => (
              <div key={p.id} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{p.name}</span>
                    <Badge variant={p.active ? 'default' : 'secondary'}>{p.active ? '已上架' : '已下架'}</Badge>
                    <Badge variant="outline">车主费 {ldc(p.driver_fee_cents)} LDC</Badge>
                    <Badge variant="outline">成员费 {ldc(p.rider_fee_cents)} LDC</Badge>
                    <Badge variant="outline">开车 TL ≥ {p.min_driver_trust_level ?? 2}</Badge>
                    <Badge variant="outline">自选门槛 ≥ {p.min_trust_pick} 分</Badge>
                    <Badge variant="outline">{p.param_schema.length} 个参数</Badge>
                  </div>
                  {p.description ? <p className="text-xs text-muted-foreground">{p.description}</p> : null}
                </div>
                <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                  编辑配置
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* 待审核的用户拼车产品申请 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">用户拼车产品申请（待审 {pendingReqs.length}）</CardTitle>
          <CardDescription>通过后会自动以默认协议与参数入池，可随时在上方进一步自定义费率与协议。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2.5">
          {requests.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无申请记录。</p>
          ) : (
            requests.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{r.name}</span>
                    <Badge variant={r.status === 'pending' ? 'default' : 'outline'}>{r.status}</Badge>
                    <span className="text-xs text-muted-foreground">申请人：{r.username}</span>
                  </div>
                  {r.description ? <p className="text-xs text-muted-foreground">{r.description}</p> : null}
                  {r.suggested_params ? (
                    <p className="text-xs text-muted-foreground">建议参数：{r.suggested_params}</p>
                  ) : null}
                </div>
                {r.status === 'pending' ? (
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" onClick={() => review(r.id, 'approve')} disabled={busy}>
                      <Check className="size-3.5" />
                      通过
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => review(r.id, 'reject')} disabled={busy}>
                      <X className="size-3.5" />
                      拒绝
                    </Button>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* 近期车次与上链概览 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">近期拼车车次（{rides.length}）</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {rides.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无拼车记录。</p>
          ) : (
            rides.slice(0, 15).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{r.product_name}</Badge>
                  <span className="font-medium">{r.title}</span>
                  <span className="text-muted-foreground">
                    车主 {r.driver_username}（{r.credit_grade_snapshot}/{r.credit_score_snapshot}）
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span>
                    {r.occupied_seats}/{r.total_seats} 位 · {r.price_per_seat} {r.price_currency}
                  </span>
                  <Badge variant="outline">{r.status}</Badge>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <CarpoolProductEditorDialog
        target={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          load()
          onChanged()
        }}
      />
    </div>
  )
}

function CarpoolProductEditorDialog({
  target,
  onClose,
  onSaved,
}: {
  target: CarpoolProduct | 'new' | null
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('AI')
  const [driverFee, setDriverFee] = useState('0')
  const [riderFee, setRiderFee] = useState('0')
  const [platformPenalty, setPlatformPenalty] = useState('5')
  const [lowCreditBond, setLowCreditBond] = useState('20')
  const [minDriverTrustLevel, setMinDriverTrustLevel] = useState('2')
  const [applyDeposit, setApplyDeposit] = useState('5')
  const [minTrustPick, setMinTrustPick] = useState('60')
  const [defaultCurrency, setDefaultCurrency] = useState('LDC')
  const [standardAgreement, setStandardAgreement] = useState(DEFAULT_AGREEMENT)
  const [params, setParams] = useState<CarpoolParamField[]>(DEFAULT_PARAMS)
  const [active, setActive] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!target) return
    if (target === 'new') {
      setName('')
      setDescription('')
      setCategory('AI')
      setDriverFee('0')
      setRiderFee('0')
      setPlatformPenalty('5')
      setLowCreditBond('20')
      setMinDriverTrustLevel('2')
      setApplyDeposit('5')
      setMinTrustPick('60')
      setDefaultCurrency('LDC')
      setStandardAgreement(DEFAULT_AGREEMENT)
      setParams(DEFAULT_PARAMS)
      setActive(true)
    } else {
      setName(target.name)
      setDescription(target.description)
      setCategory(target.category || 'AI')
      setDriverFee(ldc(target.driver_fee_cents))
      setRiderFee(ldc(target.rider_fee_cents))
      setPlatformPenalty(ldc(target.platform_penalty_cents ?? 500))
      setLowCreditBond(ldc(target.low_credit_bond_cents ?? 2000))
      setMinDriverTrustLevel(String(target.min_driver_trust_level ?? 2))
      setApplyDeposit(ldc(target.apply_deposit_cents ?? 500))
      setMinTrustPick(String(target.min_trust_pick ?? 60))
      setDefaultCurrency(target.default_currency || 'LDC')
      setStandardAgreement(target.standard_agreement || DEFAULT_AGREEMENT)
      setParams(target.param_schema?.length ? target.param_schema : DEFAULT_PARAMS)
      setActive(target.active)
    }
  }, [target])

  const addParam = () => {
    setParams((prev) => [
      ...prev,
      { key: `param_${prev.length + 1}`, label: '新参数', type: 'text', required: false },
    ])
  }

  const updateParam = (idx: number, patch: Partial<CarpoolParamField>) => {
    setParams((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)))
  }

  const removeParam = (idx: number) => {
    setParams((prev) => prev.filter((_, i) => i !== idx))
  }

  const save = async () => {
    if (!name.trim()) return toast.error('请输入产品名称')
    setBusy(true)
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        category: category.trim() || 'AI',
        driver_fee_cents: parseLdc(driverFee) ?? 0,
        rider_fee_cents: parseLdc(riderFee) ?? 0,
        platform_penalty_cents: parseLdc(platformPenalty) ?? 500,
        low_credit_bond_cents: parseLdc(lowCreditBond) ?? 2000,
        min_driver_trust_level: Number(minDriverTrustLevel) || 0,
        apply_deposit_cents: parseLdc(applyDeposit) ?? 500,
        min_trust_pick: Number(minTrustPick) || 60,
        default_currency: defaultCurrency,
        standard_agreement: standardAgreement.trim() || DEFAULT_AGREEMENT,
        param_schema: params,
        active,
      }
      if (target === 'new') {
        await carpoolApi.admin.createProduct(payload)
        toast.success('已添加拼车产品')
      } else if (target) {
        await carpoolApi.admin.updateProduct(target.id, payload)
        toast.success('已更新拼车产品配置')
      }
      onSaved()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target === 'new' ? '新增拼车产品' : `编辑拼车产品：${target?.name}`}</DialogTitle>
          <DialogDescription>设置 LDC 费率、自由选车信用门槛、标准协议正文以及车主发车时需填写的参数列表。</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label>产品名称</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：Gemini Ultra" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>分类</Label>
              <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="AI / 流媒体 / 开发工具" />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>产品简介</Label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="简短描述拼车产品权益" />
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div className="flex flex-col gap-1.5">
              <Label>车主费（LDC）</Label>
              <Input value={driverFee} onChange={(e) => setDriverFee(e.target.value)} placeholder="0" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>上车费（LDC）</Label>
              <Input value={riderFee} onChange={(e) => setRiderFee(e.target.value)} placeholder="0" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>自选信用门槛</Label>
              <Input type="number" value={minTrustPick} onChange={(e) => setMinTrustPick(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>默认支付币种</Label>
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={defaultCurrency}
                onChange={(e) => setDefaultCurrency(e.target.value)}
              >
                <option value="LDC">LDC</option>
                <option value="CNY">CNY</option>
                <option value="USD">USD</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label>车主社区等级门槛</Label>
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={minDriverTrustLevel}
                onChange={(e) => setMinDriverTrustLevel(e.target.value)}
              >
                <option value="0">不限（TL ≥ 0）</option>
                <option value="1">1 级及以上（TL ≥ 1）</option>
                <option value="2">2 级及以上（TL ≥ 2 · 推荐）</option>
                <option value="3">3 级及以上（TL ≥ 3）</option>
                <option value="4">4 级（TL ≥ 4）</option>
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>成员退车平台违约金（LDC）</Label>
              <Input value={platformPenalty} onChange={(e) => setPlatformPenalty(e.target.value)} placeholder="5" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>C/D 级低信用车主保证金（LDC）</Label>
              <Input value={lowCreditBond} onChange={(e) => setLowCreditBond(e.target.value)} placeholder="20" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>车主审查模式上车押金（LDC）</Label>
              <Input value={applyDeposit} onChange={(e) => setApplyDeposit(e.target.value)} placeholder="5" />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>标准协议正文（车主与成员均须先同意；车主修改部分会以 Diff 高亮显示）</Label>
            <Textarea
              rows={6}
              value={standardAgreement}
              onChange={(e) => setStandardAgreement(e.target.value)}
              className="font-mono text-xs"
            />
          </div>

          {/* 动态车辆参数配置 */}
          <div className="flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <Label>车辆参数模板（车主发起拼车时填写）</Label>
              <Button size="sm" variant="outline" type="button" onClick={addParam}>
                <Plus className="size-3.5" />
                添加参数
              </Button>
            </div>
            <div className="flex flex-col gap-2">
              {params.map((p, idx) => (
                <div key={idx} className="grid items-center gap-2 rounded-md bg-muted/30 p-2 sm:grid-cols-12">
                  <Input
                    className="sm:col-span-3"
                    value={p.key}
                    onChange={(e) => updateParam(idx, { key: e.target.value })}
                    placeholder="字段 key"
                  />
                  <Input
                    className="sm:col-span-3"
                    value={p.label}
                    onChange={(e) => updateParam(idx, { label: e.target.value })}
                    placeholder="显示名称"
                  />
                  <select
                    className="h-9 rounded-md border bg-background px-2 text-xs sm:col-span-2"
                    value={p.type}
                    onChange={(e) =>
                      updateParam(idx, { type: e.target.value as CarpoolParamField['type'] })
                    }
                  >
                    <option value="text">文本</option>
                    <option value="date">日期</option>
                    <option value="select">下拉选项</option>
                    <option value="number">数字</option>
                  </select>
                  <Input
                    className="sm:col-span-3"
                    value={p.type === 'select' ? (p.options ?? []).join(',') : (p.placeholder ?? '')}
                    onChange={(e) =>
                      p.type === 'select'
                        ? updateParam(idx, {
                            options: e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        : updateParam(idx, { placeholder: e.target.value })
                    }
                    placeholder={p.type === 'select' ? '逗号分隔选项' : '输入提示（可选）'}
                  />
                  <div className="flex items-center justify-between gap-1 sm:col-span-1">
                    <label className="flex cursor-pointer items-center gap-1 text-[11px]" title="是否必填">
                      <input
                        type="checkbox"
                        checked={Boolean(p.required)}
                        onChange={(e) => updateParam(idx, { required: e.target.checked })}
                        className="size-3.5"
                      />
                      <span className="sm:hidden">必填</span>
                    </label>
                    <Button
                      size="icon"
                      variant="ghost"
                      type="button"
                      onClick={() => removeParam(idx)}
                    >
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {target !== 'new' ? (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="size-4" />
              <span>上架展示在拼车产品池中</span>
            </label>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? '保存中…' : '保存配置'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
