import { useCallback, useEffect, useState } from 'react'
import { Plus, Search } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AdminDmPanel } from '@/components/admin-dm-panel'
import { trustApi } from '@/lib/trust-api'
import { TrustAdminPanel } from '@/pages/trust-admin'
import { Textarea } from '@/components/ui/textarea'
import { CodeFormatEditor } from '@/components/code-format-editor'
import { RedeemWindowSetting } from '@/components/redeem-window-setting'
import { RelayQueuePanel } from '@/components/relay-queue-admin'

import {
  api,
  DEPOSIT_STATUS,
  ApiError,
  ldc,
  parseLdc,
  PAYOUT_STATUS,
  REQUEST_STATUS,
  timeAgo,
  timeUntil,
  type AdminCode,
  type CodeFormat,
  type Credential,
  type CredentialKey,
  type AdminDeposit,
  type BulkRefundResult,
  type DepositStatus,
  type RefundableDeposits,
  type AdminPayout,
  type AdminProduct,
  type AdminProductRequest,
  type AdminUser,
  type Mode,
  type PayoutStats,
  type Report,
  type Settings,
} from '@/lib/api'
import { AdminTipsPanel } from '@/components/admin-tips-panel'
import { AdminFeedbackPanel } from '@/components/admin-feedback-panel'
import { AdminAppealsPanel } from '@/components/admin-appeals-panel'
import { UserSupportPanel } from '@/components/user-support-panel'
import { LoadMore } from '@/components/load-more'
import { usePaged } from '@/lib/use-paged'

const errMsg = (e: unknown, d: string) => (e instanceof ApiError ? e.message : d)

const sentToast = (r: { sent: number; failed: number; waiting: number }) => {
  if (r.sent && !r.failed && !r.waiting) toast(`已立即发出 ${r.sent} 笔`)
  else
    toast(
      `发出 ${r.sent} 笔${r.failed ? `，失败 ${r.failed} 笔（看 LDC 奖励里的原因）` : ''}${
        r.waiting ? `，${r.waiting} 笔超过全站 24 小时上限暂缓` : ''
      }`,
    )
}

const TAB_KEY = 'admin_tab'
const TABS = ['support', 'reports', 'appeals', 'feedback', 'products', 'codes', 'users', 'ldc', 'relay', 'tips', 'trust', 'credentials'] as const
type AdminTab = (typeof TABS)[number]

const savedTab = (): AdminTab | null => {
  try {
    const t = sessionStorage.getItem(TAB_KEY)
    return TABS.includes(t as AdminTab) ? (t as AdminTab) : null
  } catch {
    return null
  }
}

export function AdminPage({ version }: { version: number }) {
  const [openReports, setOpenReports] = useState(0)
  const [pendingRequests, setPendingRequests] = useState(0)
  // 打开后台只加载正在看的那一栏：其他栏切过去才请求（标签内容不在页面上时不渲染）。
  // 默认停在上次看的栏；第一次打开时有待处理反馈就停在「无效反馈」，否则「产品」。
  const [tab, setTab] = useState<AdminTab | null>(savedTab)
  // 后台里的操作只刷新当前这一栏和标签上的数字，不再让整个网站重新拉数据
  const [local, setLocal] = useState(0)
  const changed = useCallback(() => setLocal((n) => n + 1), [])

  useEffect(() => {
    api.admin
      .summary()
      .then((r) => {
        setOpenReports(r.open_reports)
        setPendingRequests(r.pending_requests)
        setTab((t) => t ?? (r.open_reports ? 'reports' : 'products'))
      })
      .catch(() => setTab((t) => t ?? 'products'))
  }, [version, local])

  const pick = (v: string) => {
    setTab(v as AdminTab)
    try {
      sessionStorage.setItem(TAB_KEY, v)
    } catch {
      /* 存不了就算了 */
    }
  }

  const v = version + local

  return (
    <Tabs value={tab ?? ''} onValueChange={pick} className="gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">管理员</h1>
        <p className="text-sm text-muted-foreground">管理产品和产品申请、查看所有人分享的码、处理无效反馈、设置 LDC 奖励。</p>
      </div>
      <TabsList className="h-auto! max-w-full flex-wrap">
        <TabsTrigger value="support">问题处理</TabsTrigger>
        <TabsTrigger value="reports">
          无效反馈
          {openReports ? <Badge variant="destructive">{openReports}</Badge> : null}
        </TabsTrigger>
        <TabsTrigger value="products">
          产品
          {pendingRequests ? <Badge variant="secondary">{pendingRequests}</Badge> : null}
        </TabsTrigger>
        <TabsTrigger value="codes">邀请码</TabsTrigger>
        <TabsTrigger value="appeals">申诉</TabsTrigger>
        <TabsTrigger value="feedback">网站反馈</TabsTrigger>
        <TabsTrigger value="users">用户</TabsTrigger>
        <TabsTrigger value="ldc">LDC 奖励</TabsTrigger>
        <TabsTrigger value="relay">接力押金</TabsTrigger>
        <TabsTrigger value="tips">打赏</TabsTrigger>
        <TabsTrigger value="dm">论坛私信</TabsTrigger>
        <TabsTrigger value="trust">信用</TabsTrigger>
        <TabsTrigger value="credentials">凭证</TabsTrigger>
      </TabsList>
      <TabsContent value="support"><UserSupportPanel version={v} onGo={pick} /></TabsContent>
      <TabsContent value="reports">
        <ReportsPanel version={v} onChanged={changed} />
      </TabsContent>
      <TabsContent value="products">
        <ProductsPanel version={v} onChanged={changed} />
      </TabsContent>
      <TabsContent value="appeals">
        <AdminAppealsPanel version={v} />
      </TabsContent>
      <TabsContent value="feedback">
        <AdminFeedbackPanel version={v} />
      </TabsContent>
      <TabsContent value="codes">
        <CodesPanel version={v} onChanged={changed} />
      </TabsContent>
      <TabsContent value="users">
        <UsersPanel version={v} onChanged={changed} />
      </TabsContent>
      <TabsContent value="ldc">
        <LdcPanel version={v} onChanged={changed} />
      </TabsContent>
      <TabsContent value="relay">
        <div className="flex flex-col gap-6">
          <RelayPanel version={v} onChanged={changed} />
          <RelayQueuePanel version={v} />
        </div>
      </TabsContent>
      <TabsContent value="tips">
        <AdminTipsPanel version={v} />
      </TabsContent>
      <TabsContent value="dm">
        <AdminDmPanel version={v} />
      </TabsContent>
      <TabsContent value="trust">
        <TrustAdminPanel version={v} onChanged={changed} />
      </TabsContent>
      <TabsContent value="credentials">
        <CredentialsPanel />
      </TabsContent>
    </Tabs>
  )
}

function UserCell({ name, avatar }: { name: string; avatar: string | null }) {
  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-6">
        {avatar ? <AvatarImage src={avatar} /> : null}
        <AvatarFallback className="text-xs">{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="text-sm">{name}</span>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{text}</p>
}

function Filter<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: [T, string][]
  onChange: (v: T) => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([v, label]) => (
        <Button key={v} size="sm" variant={v === value ? 'default' : 'outline'} onClick={() => onChange(v)}>
          {label}
        </Button>
      ))}
    </div>
  )
}

// ---------- 无效反馈 ----------

function ReportsPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [status, setStatus] = useState<'open' | 'all'>('open')
  const list = usePaged<Report>(
    (page) => api.admin.reports(status, page).then((r) => ({ items: r.reports, has_more: r.has_more })),
    status,
    version,
  )
  const reports = list.items

  const resolve = async (r: Report, action: 'confirm' | 'dismiss') => {
    try {
      await api.admin.resolveReport(r.id, action)
      toast(action === 'confirm' ? '已确认无效：码已撤下，奖励已取消' : '已驳回，扣下的奖励恢复发放')
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '处理失败'))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>无效反馈</CardTitle>
        <CardDescription>
          领取人说码用不了时会出现在这里，这个码还没发的 LDC 会先扣下。确认无效会撤下这个码、取消它的奖励，反馈人可以再领一个；码没问题就驳回，奖励照常发。
        </CardDescription>
        <CardAction>
          <Filter value={status} onChange={setStatus} options={[['open', '待处理'], ['all', '全部']]} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {reports === null ? (
          <Skeleton className="h-32" />
        ) : reports.length === 0 ? (
          <Empty text={status === 'open' ? '没有待处理的反馈。' : '还没有人反馈过。'} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>产品 / 码</TableHead>
                <TableHead>反馈人</TableHead>
                <TableHead>分享者</TableHead>
                <TableHead>原因</TableHead>
                <TableHead>情况</TableHead>
                <TableHead className="text-right">处理</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reports.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <span className="font-medium">{r.product}</span>
                      <code className="max-w-40 truncate font-mono text-xs">{r.code}</code>
                    </div>
                  </TableCell>
                  <TableCell>
                    <UserCell name={r.reporter_username} avatar={r.reporter_avatar} />
                    <span className="text-xs text-muted-foreground">
                      {r.self_return ? '自己退还 · ' : ''}
                      {timeAgo(r.created_at)}
                    </span>
                  </TableCell>
                  <TableCell>
                    <UserCell name={r.sharer_username} avatar={r.sharer_avatar} />
                  </TableCell>
                  <TableCell className="max-w-48 text-sm whitespace-normal">{r.reason || '—'}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    <div>已被用 {r.used} 次</div>
                    <div>共 {r.reports_on_code} 条反馈</div>
                    {r.held_cents ? <div>暂扣 {ldc(r.held_cents)} LDC</div> : null}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    {r.status === 'open' ? (
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="outline" onClick={() => resolve(r, 'dismiss')}>
                          码没问题
                        </Button>
                        <Button size="sm" variant="destructive" onClick={() => resolve(r, 'confirm')}>
                          确认无效
                        </Button>
                      </div>
                    ) : (
                      <Badge variant={r.status === 'confirmed' ? 'destructive' : 'secondary'}>
                        {r.status === 'confirmed' ? '已确认无效' : '已驳回'}
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {reports ? (
          <LoadMore shown={reports.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} />
        ) : null}
      </CardContent>
    </Card>
  )
}

// ---------- 产品 ----------

type ProductForm = {
  key: string | null
  name: string
  mode: Mode
  max_uses: string
  max_codes_per_user: string
  /** 一次性码：分享者最多能设每个码用几次（1 或 2） */
  single_uses: string
  /** 旧正则（没设格式选项时还生效） */
  code_pattern: string
  /** 提交格式选项；null = 不限制或沿用旧正则 */
  format: CodeFormat | null
  /** 旧正则能自动看懂时对应的选项 */
  format_from_pattern: CodeFormat | null
  /** 兑换时限（分钟），留空 = 跟随全站 */
  redeem_window: string
  description: string
  share_reward: string
  claim_reward: string
  relay: boolean
  /** 产品自己的押金 LDC，留空 = 全站押金 */
  deposit: string
  /** 最低领取信任等级，留空 = 全站 */
  min_trust: string
  /** 分档押金：信任等级达到 level，押金改成 amount LDC（0 = 免押金） */
  tiers: { level: string; amount: string }[]
  locked: boolean
  allow_code_expiry: boolean
  /** 「未登录不可查看」：没登录的人只看到名称和说明 */
  login_required: boolean
  /** 通过某条产品申请时才有 */
  request_id?: string
  admin_note?: string
}

const EMPTY_FORM: ProductForm = {
  key: null,
  name: '',
  mode: 'single',
  max_uses: '30',
  max_codes_per_user: '',
  single_uses: '1',
  code_pattern: '',
  format: null,
  format_from_pattern: null,
  redeem_window: '',
  description: '',
  share_reward: '',
  claim_reward: '',
  relay: false,
  deposit: '',
  min_trust: '',
  tiers: [],
  locked: false,
  allow_code_expiry: false,
  login_required: false,
}

function ProductsPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [products, setProducts] = useState<AdminProduct[] | null>(null)
  const [form, setForm] = useState<ProductForm | null>(null)
  const [busy, setBusy] = useState(false)
  const [reqStatus, setReqStatus] = useState<'pending' | 'all'>('pending')
  const [rejecting, setRejecting] = useState<AdminProductRequest | null>(null)
  const [rejectNote, setRejectNote] = useState('')

  useEffect(() => {
    api.admin
      .products()
      .then((r) => setProducts(r.products))
      .catch(() => setProducts([]))
  }, [version])

  const reqList = usePaged<AdminProductRequest>(
    (page) => api.admin.productRequests(reqStatus, page).then((r) => ({ items: r.requests, has_more: r.has_more })),
    reqStatus,
    version,
  )
  const requests = reqList.items

  const approve = (r: AdminProductRequest) =>
    setForm({
      ...EMPTY_FORM,
      name: r.name,
      mode: r.mode,
      max_uses: String(r.max_uses ?? 30),
      description: r.description ?? '',
      request_id: r.id,
      admin_note: '',
    })

  const reject = async () => {
    if (!rejecting) return
    try {
      await api.admin.rejectRequest(rejecting.id, rejectNote)
      toast(`已拒绝 ${rejecting.name} 的申请`)
      setRejecting(null)
      setRejectNote('')
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '操作失败'))
    }
  }

  const edit = (p: AdminProduct) =>
    setForm({
      key: p.key,
      name: p.name,
      mode: p.mode,
      max_uses: String(p.max_uses),
      max_codes_per_user: p.max_codes_per_user === null ? '' : String(p.max_codes_per_user),
      single_uses: p.mode === 'single' ? String(p.max_uses) : '1',
      code_pattern: p.code_pattern ?? '',
      format: p.code_format,
      format_from_pattern: p.format_from_pattern,
      redeem_window: p.redeem_window_minutes === null ? '' : String(p.redeem_window_minutes),
      description: p.description ?? '',
      share_reward: p.share_reward_cents === null ? '' : ldc(p.share_reward_cents),
      claim_reward: p.claim_reward_cents === null ? '' : ldc(p.claim_reward_cents),
      relay: !!p.relay_required,
      deposit: p.deposit_cents === null ? '' : ldc(p.deposit_cents),
      min_trust: p.min_trust_level === null ? '' : String(p.min_trust_level),
      tiers: p.deposit_tiers.map((t) => ({ level: String(t.level), amount: ldc(t.cents) })),
      locked: p.codes > 0,
      allow_code_expiry: !!p.allow_code_expiry,
      login_required: !!p.login_required,
    })

  const set = (patch: Partial<ProductForm>) => setForm((f) => (f ? { ...f, ...patch } : f))

  const save = async () => {
    if (!form) return
    const reward = (s: string) => (s.trim() === '' ? null : parseLdc(s))
    const share = reward(form.share_reward)
    const claim = reward(form.claim_reward)
    if (share === undefined || (form.share_reward.trim() && share === null)) return toast.error('贡献奖励金额不对')
    if (form.claim_reward.trim() && claim === null) return toast.error('领取奖励金额不对')
    const deposit = form.deposit.trim() === '' ? null : parseLdc(form.deposit)
    if (form.deposit.trim() && !deposit) return toast.error('押金要大于 0，最多两位小数')
    const minTrust = form.min_trust.trim() === '' ? null : Number(form.min_trust)
    if (minTrust !== null && (!Number.isInteger(minTrust) || minTrust < 0 || minTrust > 4)) {
      return toast.error('最低等级要是 0 到 4')
    }
    const tiers = form.tiers.map((t) => ({ level: Number(t.level), cents: parseLdc(t.amount) }))
    if (tiers.some((t) => !Number.isInteger(t.level) || t.level < 0 || t.level > 4 || t.cents === null)) {
      return toast.error('分档押金：等级要是 0 到 4，押金不小于 0')
    }
    if (new Set(tiers.map((t) => t.level)).size !== tiers.length) return toast.error('分档押金的等级不能重复')
    const redeemWindow = form.redeem_window.trim() === '' ? null : Number(form.redeem_window)
    if (redeemWindow !== null && (!Number.isInteger(redeemWindow) || redeemWindow < 0 || redeemWindow > 10080)) {
      return toast.error('兑换时限要是 0 到 10080 分钟，0 表示不提醒')
    }
    const body = {
      name: form.name,
      mode: form.mode,
      max_uses: form.mode === 'multi' ? Number(form.max_uses) : Number(form.single_uses),
      max_codes_per_user: form.mode === 'single' && form.max_codes_per_user.trim() ? Number(form.max_codes_per_user) : null,
      // 设了格式选项就不用旧正则了；没设就保留旧正则
      code_pattern: form.format ? null : form.code_pattern.trim() || null,
      code_format: form.format,
      redeem_window_minutes: redeemWindow,
      description: form.description.trim() || null,
      share_reward_cents: share,
      claim_reward_cents: claim,
      relay_required: form.relay,
      deposit_cents: deposit,
      min_trust_level: minTrust,
      deposit_tiers: tiers as { level: number; cents: number }[],
      allow_code_expiry: form.allow_code_expiry,
      login_required: form.login_required,
    }
    setBusy(true)
    try {
      if (form.request_id) {
        const r = await api.admin.approveRequest(form.request_id, { ...body, admin_note: form.admin_note?.trim() || null })
        toast(r.reactivated ? `已通过，${form.name} 重新上架（沿用原来的设置）` : `已通过，${form.name} 已上架`)
      } else if (form.key) await api.admin.updateProduct(form.key, body)
      else await api.admin.createProduct(body)
      if (!form.request_id) toast(form.key ? '已保存' : `已添加 ${form.name}`)
      setForm(null)
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '没保存成功'))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (p: AdminProduct) => {
    try {
      await api.admin.updateProduct(p.key, { active: !p.active })
      toast(p.active ? `${p.name} 已下架` : `${p.name} 已上架`)
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '操作失败'))
    }
  }

  const rewardText = (c: number | null) => (c === null ? '跟随全站' : `${ldc(c)} LDC`)

  const requestsCard = (
    <Card>
      <CardHeader>
        <CardTitle>产品申请</CardTitle>
        <CardDescription>普通用户申请的新产品。通过时可以改名字、模式和奖励，通过后产品直接上架。</CardDescription>
        <CardAction>
          <Filter
            value={reqStatus}
            options={[
              ['pending', '待审核'],
              ['all', '全部'],
            ]}
            onChange={setReqStatus}
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        {requests === null ? (
          <Skeleton className="h-20" />
        ) : requests.length === 0 ? (
          <Empty text={reqStatus === 'pending' ? '没有待审核的申请。' : '还没有人申请过。'} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>产品</TableHead>
                <TableHead>申请人</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="max-w-72 whitespace-normal">
                    <div className="font-medium">{r.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {r.mode === 'multi' ? `多人可用码${r.max_uses ? ` · 每码 ${r.max_uses} 人` : ''}` : '一次性码'}
                      {r.existing_product && !r.existing_active ? ' · 有同名的已下架产品' : ''}
                    </div>
                    {r.description ? <div className="text-sm text-muted-foreground">{r.description}</div> : null}
                    {r.admin_note ? <div className="text-sm">备注：{r.admin_note}</div> : null}
                  </TableCell>
                  <TableCell>
                    <UserCell name={r.username} avatar={r.avatar_url} />
                    <span className="text-xs text-muted-foreground">{timeAgo(r.created_at)}</span>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={r.status === 'approved' ? 'default' : r.status === 'rejected' ? 'destructive' : 'outline'}
                    >
                      {REQUEST_STATUS[r.status]}
                    </Badge>
                    {r.resolved_by_username ? (
                      <div className="text-xs text-muted-foreground">{r.resolved_by_username}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    {r.status === 'pending' ? (
                      <>
                        <Button size="sm" onClick={() => approve(r)}>
                          通过
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRejecting(r)}>
                          拒绝
                        </Button>
                      </>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {requests ? (
          <LoadMore shown={requests.length} hasMore={reqList.hasMore} loading={reqList.loadingMore} onMore={reqList.loadMore} />
        ) : null}
      </CardContent>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>拒绝 {rejecting?.name} 的申请</DialogTitle>
            <DialogDescription>申请人会在「我的 → 我的申请」里看到理由。拒绝后别人还可以再申请这个产品。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="reject-note">理由（可选）</Label>
            <Textarea
              id="reject-note"
              maxLength={200}
              placeholder="比如：这个产品没有邀请机制 / 已经有同类产品"
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={reject}>
              拒绝
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )

  return (
    <div className="flex flex-col gap-6">
      {requestsCard}
      <Card>
        <CardHeader>
          <CardTitle>产品</CardTitle>
          <CardDescription>广场上的产品只能在这里添加。用户分享时只能从这些产品里选。</CardDescription>
          <CardAction>
            <Button size="sm" onClick={() => setForm({ ...EMPTY_FORM })}>
              <Plus />
              新建产品
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {products === null ? (
            <Skeleton className="h-32" />
          ) : products.length === 0 ? (
            <Empty text="还没有产品，点右上角新建。" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>产品</TableHead>
                  <TableHead>模式</TableHead>
                  <TableHead>码 / 剩余 / 已领</TableHead>
                  <TableHead>奖励（贡献 / 领取）</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {products.map((p) => (
                  <TableRow key={p.key}>
                    <TableCell>
                      <div className="flex items-center gap-2 font-medium">
                        {p.name}
                        {p.active ? null : <Badge variant="secondary">已下架</Badge>}
                        {p.relay_required ? (
                          <Badge variant="outline">
                            接力{p.deposit_cents !== null ? ` · 押金 ${ldc(p.deposit_cents)}` : ''}
                            {p.deposit_tiers.length ? ` · ${p.deposit_tiers.length} 档` : ''}
                          </Badge>
                        ) : null}
                        {p.min_trust_level !== null ? <Badge variant="outline">≥{p.min_trust_level} 级</Badge> : null}
                        {p.login_required ? <Badge variant="outline">未登录不可查看</Badge> : null}
                      </div>
                      <span className="text-xs text-muted-foreground">{p.sharers} 位分享者</span>
                    </TableCell>
                    <TableCell className="text-sm">
                      {p.mode === 'multi'
                        ? `多人可用 · 每码 ${p.max_uses} 次`
                        : `一次性${p.max_uses > 1 ? ` · 每码可设 1–${p.max_uses} 次` : ''} · ${p.max_codes_per_user === null ? '每人不限' : `每人 ${p.max_codes_per_user} 个`}`}
                      {p.format_hint ? (
                        <span className="block text-xs text-muted-foreground">{p.format_hint}</span>
                      ) : p.code_pattern ? (
                        <span className="block text-xs text-muted-foreground">旧正则：{p.code_pattern}</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {p.codes} / {p.available} / {p.claimed}
                    </TableCell>
                    <TableCell className="text-sm">
                      {rewardText(p.share_reward_cents)} / {rewardText(p.claim_reward_cents)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button size="sm" variant="ghost" onClick={() => edit(p)}>
                        编辑
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => toggle(p)}>
                        {p.active ? '下架' : '上架'}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>

        <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
          <DialogContent className="max-h-[90svh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{form?.request_id ? '通过申请，上架产品' : form?.key ? `编辑 ${form.name}` : '新建产品'}</DialogTitle>
              <DialogDescription>
                {form?.request_id
                  ? '已经按申请填好了，核对后可以修改。保存后产品直接上架。'
                  : '选好这个产品的邀请码是怎么用的，系统会按模式分发。'}
              </DialogDescription>
            </DialogHeader>
            {form ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="p-name">名字</Label>
                  <Input id="p-name" value={form.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} />
                </div>
                <div className="flex flex-col gap-2">
                  <Label>模式</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant={form.mode === 'single' ? 'default' : 'outline'}
                      disabled={form.locked}
                      onClick={() => set({ mode: 'single' })}
                    >
                      一次性码
                    </Button>
                    <Button
                      type="button"
                      variant={form.mode === 'multi' ? 'default' : 'outline'}
                      disabled={form.locked}
                      onClick={() => set({ mode: 'multi' })}
                    >
                      多人可用码
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {form.mode === 'single'
                      ? '每个码只发给一个人，一个人可以分享好几个（比如 ChatterFly 每人 3 个）。'
                      : '每人只有一个码，可以给很多人用，系统显示剩余次数并轮流发（比如 Muse 一个码 30 人）。'}
                    {form.locked ? ' 已经有人分享了码，模式不能再改。' : ''}
                  </p>
                </div>
                {form.mode === 'multi' ? (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="p-uses">每个码最多几人用</Label>
                    <Input
                      id="p-uses"
                      type="number"
                      min={1}
                      max={1000}
                      value={form.max_uses}
                      onChange={(e) => set({ max_uses: e.target.value })}
                    />
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="p-per">每人最多分享几个码</Label>
                      <Input
                        id="p-per"
                        type="number"
                        min={1}
                        placeholder="留空表示不限"
                        value={form.max_codes_per_user}
                        onChange={(e) => set({ max_codes_per_user: e.target.value })}
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>每个码能用几次</Label>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant={form.single_uses === '2' ? 'outline' : 'default'}
                          onClick={() => set({ single_uses: '1' })}
                        >
                          只能 1 次
                        </Button>
                        <Button
                          type="button"
                          variant={form.single_uses === '2' ? 'default' : 'outline'}
                          onClick={() => set({ single_uses: '2' })}
                        >
                          分享者可选 1 或 2 次
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {form.single_uses === '2'
                          ? '有的码一个能用两次（比如小豆）。分享时让分享者自己选这个码给 1 个人还是 2 个人用，默认 1 次。'
                          : '每个码只发给一个人。'}
                      </p>
                    </div>
                  </>
                )}
                <CodeFormatEditor
                  key={form.key ?? form.request_id ?? 'new'}
                  value={form.format}
                  onChange={(format) => set({ format })}
                  legacyPattern={form.code_pattern.trim() || null}
                  fromPattern={form.format_from_pattern}
                />
                <div className="flex flex-col gap-2">
                  <Label htmlFor="p-window">兑换时限（分钟）</Label>
                  <Input
                    id="p-window"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={10080}
                    placeholder="留空跟随全站设置"
                    value={form.redeem_window}
                    onChange={(e) => set({ redeem_window: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">
                    领到码后提醒用户在这段时间内去兑换，并显示倒计时。只是提醒，不会收回码。填 0 不提醒。
                  </p>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="p-desc">说明（可选）</Label>
                  <Textarea
                    id="p-desc"
                    maxLength={200}
                    placeholder="显示在广场卡片上，比如：注册后填邀请码，双方都加 TOKEN"
                    value={form.description}
                    onChange={(e) => set({ description: e.target.value })}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="p-share">贡献奖励 LDC</Label>
                    <Input
                      id="p-share"
                      inputMode="decimal"
                      placeholder="留空跟随全站"
                      value={form.share_reward}
                      onChange={(e) => set({ share_reward: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="p-claim">领取奖励 LDC</Label>
                    <Input
                      id="p-claim"
                      inputMode="decimal"
                      placeholder="留空跟随全站"
                      value={form.claim_reward}
                      onChange={(e) => set({ claim_reward: e.target.value })}
                    />
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="p-expiry"><input id="p-expiry" type="checkbox" checked={form.allow_code_expiry} onChange={(e) => set({ allow_code_expiry: e.target.checked })} />允许分享者填写邀请码有效期</Label>
                  <p className="text-xs text-muted-foreground">开启后可填写失效日期和时间；留空则不设有效期。已设置的有效期在关闭开关后仍生效。</p>
                </div>
                <div className="flex flex-col gap-2">
                  <Label>未登录不可查看</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant={form.login_required ? 'outline' : 'default'}
                      onClick={() => set({ login_required: false })}
                    >
                      所有人可看
                    </Button>
                    <Button
                      type="button"
                      variant={form.login_required ? 'default' : 'outline'}
                      onClick={() => set({ login_required: true })}
                    >
                      登录后才能看
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    登录后才能看时，没登录的人在广场上只看到产品名和说明，看不到库存、领取数和接力链，服务器也不为他们查这些数据。
                  </p>
                </div>
                <div className="flex flex-col gap-2">
                  <Label>接力</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Button type="button" variant={form.relay ? 'outline' : 'default'} onClick={() => set({ relay: false })}>
                      不需要
                    </Button>
                    <Button type="button" variant={form.relay ? 'default' : 'outline'} onClick={() => set({ relay: true })}>
                      需要接力
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    需要接力时，领码前先付押金；领到的人放回自己的码、被别人领走后押金退回。总开关在「接力押金」里。
                  </p>
                </div>
                {form.relay ? (
                  <div className="flex flex-col gap-3 rounded-lg border p-3">
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="p-deposit">这个产品的押金 LDC</Label>
                      <Input
                        id="p-deposit"
                        inputMode="decimal"
                        placeholder="留空用全站押金"
                        value={form.deposit}
                        onChange={(e) => set({ deposit: e.target.value })}
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>分档押金（可选）</Label>
                      <p className="text-xs text-muted-foreground">
                        信任等级达到某一档，押金改成这一档的金额；填 0 就是免押金。等级高的档优先。
                      </p>
                      {form.tiers.map((t, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <Input
                            aria-label="信任等级"
                            type="number"
                            min={0}
                            max={4}
                            className="w-20"
                            value={t.level}
                            onChange={(e) =>
                              set({ tiers: form.tiers.map((x, j) => (j === i ? { ...x, level: e.target.value } : x)) })
                            }
                          />
                          <span className="text-sm whitespace-nowrap text-muted-foreground">级及以上，押金</span>
                          <Input
                            aria-label="押金 LDC"
                            inputMode="decimal"
                            className="w-24"
                            value={t.amount}
                            onChange={(e) =>
                              set({ tiers: form.tiers.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) })
                            }
                          />
                          <span className="text-sm text-muted-foreground">LDC</span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => set({ tiers: form.tiers.filter((_, j) => j !== i) })}
                          >
                            删除
                          </Button>
                        </div>
                      ))}
                      {form.tiers.length < 5 ? (
                        <div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => set({ tiers: [...form.tiers, { level: '3', amount: '0' }] })}
                          >
                            <Plus />
                            加一档
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                <div className="flex flex-col gap-2">
                  <Label htmlFor="p-trust">最低领取等级（可选）</Label>
                  <Input
                    id="p-trust"
                    type="number"
                    min={0}
                    max={4}
                    placeholder="留空用全站设置"
                    value={form.min_trust}
                    onChange={(e) => set({ min_trust: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">LinuxDO 信任等级 0 到 4，低于这个等级的人看得到这个产品但领不了。</p>
                </div>
                {form.request_id ? (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="p-note">给申请人的备注（可选）</Label>
                    <Input
                      id="p-note"
                      maxLength={200}
                      placeholder="比如：已上架，改成了每码 30 人"
                      value={form.admin_note ?? ''}
                      onChange={(e) => set({ admin_note: e.target.value })}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={() => setForm(null)}>
                取消
              </Button>
              <Button onClick={save} disabled={busy || !form?.name.trim()}>
                {busy ? '保存中…' : form?.request_id ? '通过并上架' : '保存'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Card>

      <RedeemWindowSetting version={version} />
    </div>
  )
}

// ---------- 邀请码 ----------

function CodesPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [products, setProducts] = useState<Pick<AdminProduct, 'key' | 'name'>[]>([])
  const [product, setProduct] = useState('')
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')

  // 筛选下拉框只要产品名，不拉统计；产品列表很少变，进这一栏时拉一次就够
  useEffect(() => {
    api.admin
      .productNames()
      .then((r) => setProducts(r.products))
      .catch(() => {})
  }, [])

  const list = usePaged<AdminCode>(
    (page) => api.admin.codes(product, query, page).then((r) => ({ items: r.codes, has_more: r.has_more })),
    `${product}\n${query}`,
    version,
  )
  const codes = list.items

  const remove = async (c: AdminCode) => {
    try {
      await api.admin.removeCode(c.id)
      toast('已撤下这个码，没发的奖励一起取消')
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '撤下失败'))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>所有人分享的邀请码</CardTitle>
        <CardDescription>可以按产品筛选，按用户名或码搜索。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Filter
          value={product}
          onChange={setProduct}
          options={[['', '全部'], ...products.map((p) => [p.key, p.name] as [string, string])]}
        />
        <form
          className="relative"
          onSubmit={(e) => {
            e.preventDefault()
            setQuery(q)
          }}
        >
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="用户名或邀请码，回车搜索" className="pl-9" />
        </form>
        {codes === null ? (
          <Skeleton className="h-32" />
        ) : codes.length === 0 ? (
          <Empty text="没有找到码。" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>产品</TableHead>
                <TableHead>邀请码</TableHead>
                <TableHead>分享者</TableHead>
                <TableHead>使用</TableHead>
                <TableHead>分享时间</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {codes.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">
                    <div className="flex flex-col gap-1">
                      {c.product}
                      {c.reports_open ? <Badge variant="destructive">{c.reports_open} 条反馈</Badge> : null}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-48 truncate font-mono text-xs">{c.code}</TableCell>
                  <TableCell>
                    <UserCell name={c.sharer_username} avatar={c.sharer_avatar} />
                  </TableCell>
                  <TableCell>
                    <Badge variant={c.status === 'available' ? 'outline' : 'secondary'}>
                      {c.mode === 'multi'
                        ? `已用 ${c.used} / 共 ${c.max_uses}`
                        : c.status === 'available'
                          ? '在池中'
                          : '已领走'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{timeAgo(c.created_at)}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="ghost" onClick={() => remove(c)}>
                      撤下
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {codes ? <LoadMore shown={codes.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>
    </Card>
  )
}

// ---------- 用户 ----------

function UsersPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [paying, setPaying] = useState<AdminUser | null>(null)
  const [busy, setBusy] = useState(false)
  const list = usePaged<AdminUser>(
    (page) => api.admin.users(query, page).then((r) => ({ items: r.users, has_more: r.has_more })),
    query,
    version,
  )
  const users = list.items

  const payNow = async () => {
    if (!paying) return
    setBusy(true)
    try {
      sentToast(await api.admin.sendUserNow(paying.id))
      setPaying(null)
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '没发出去'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>已注册用户</CardTitle>
        <CardDescription>
          按最近登录排序。分享 = 还在的码，送出 / 领到 = 领取次数。「立即发放」会跳过观察期，马上把这个人待发的奖励发出去。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="relative"
          onSubmit={(e) => {
            e.preventDefault()
            setQuery(q.trim())
          }}
        >
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="用户名，回车搜索" className="pl-9" />
        </form>
        {users === null ? (
          <Skeleton className="h-32" />
        ) : users.length === 0 ? (
          <Empty text={query ? '没有找到这个用户。' : '还没有用户。'} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户</TableHead>
                <TableHead>信任等级</TableHead>
                <TableHead>分享</TableHead>
                <TableHead>送出</TableHead>
                <TableHead>领到</TableHead>
                <TableHead>奖励（已发 / 待发）</TableHead>
                <TableHead>最近登录</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <UserCell name={u.username} avatar={u.avatar_url} />
                      {u.is_admin ? <Badge>管理员</Badge> : null}
                      {u.is_test ? <Badge variant="outline">测试账号</Badge> : null}
                    </div>
                  </TableCell>
                  <TableCell>{u.trust_level}</TableCell>
                  <TableCell className="tabular-nums">{u.codes}</TableCell>
                  <TableCell className="tabular-nums">{u.given}</TableCell>
                  <TableCell className="tabular-nums">{u.received}</TableCell>
                  <TableCell className="text-sm tabular-nums">
                    {ldc(u.sent_cents)} / {ldc(u.unpaid_cents)}
                    {u.held_cents ? <div className="text-xs text-muted-foreground">另有 {ldc(u.held_cents)} 被扣下</div> : null}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{timeAgo(u.last_login_at)}</TableCell>
                  <TableCell className="text-right">
                    {u.unpaid_cents > 0 ? (
                      <Button size="sm" variant="outline" onClick={() => setPaying(u)}>
                        立即发放
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {users ? <LoadMore shown={users.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>

      <Dialog open={!!paying} onOpenChange={(o) => !o && setPaying(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>立即给 {paying?.username} 发放奖励？</DialogTitle>
            <DialogDescription>
              会跳过观察期，马上从你的 LDC 商户账户发出 {ldc(paying?.unpaid_cents)} LDC（他所有待发和发送失败的奖励）。
              有人反馈无效、被扣下的不会发；全站 24 小时上限照样算。发出后收不回。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPaying(null)}>
              取消
            </Button>
            <Button onClick={payNow} disabled={busy}>
              {busy ? '发放中…' : `立即发放 ${ldc(paying?.unpaid_cents)} LDC`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

// ---------- LDC ----------

type SettingsForm = { enabled: boolean; share: string; claim: string; cap: string; hold: string }

function LdcPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [form, setForm] = useState<SettingsForm | null>(null)
  const [stats, setStats] = useState<PayoutStats | null>(null)
  const [status, setStatus] = useState<'all' | 'pending' | 'held' | 'failed' | 'sent'>('all')
  const [busy, setBusy] = useState(false)

  const fromSettings = (s: Settings): SettingsForm => ({
    enabled: s.ldc_enabled,
    share: ldc(s.share_reward_cents),
    claim: ldc(s.claim_reward_cents),
    cap: ldc(s.daily_cap_cents),
    hold: String(s.hold_hours),
  })

  // 设置不带统计；统计跟着发放记录的第一页一起来，不重复算
  useEffect(() => {
    api.admin
      .settingsOnly()
      .then((r) => {
        setConfigured(r.ldc_configured)
        setForm(fromSettings(r.settings))
      })
      .catch(() => setConfigured(false))
  }, [version])

  const list = usePaged<AdminPayout>(
    (page) =>
      api.admin.payouts(status, page).then((r) => {
        if (r.stats) setStats(r.stats)
        return { items: r.payouts, has_more: r.has_more }
      }),
    status,
    version,
  )
  const payouts = list.items
  const loadPayouts = list.reload

  const save = async (patch?: Partial<SettingsForm>) => {
    if (!form) return
    const f = { ...form, ...patch }
    const share = parseLdc(f.share)
    const claim = parseLdc(f.claim)
    const cap = parseLdc(f.cap)
    const hold = Number(f.hold)
    if (share === null || claim === null || cap === null) return toast.error('金额要是不小于 0 的数字，最多两位小数')
    if (!Number.isInteger(hold) || hold < 0 || hold > 720) return toast.error('观察期要是 0 到 720 的整数小时')
    setBusy(true)
    try {
      const r = await api.admin.saveSettings({
        ldc_enabled: f.enabled,
        share_reward_cents: share,
        claim_reward_cents: claim,
        daily_cap_cents: cap,
        hold_hours: hold,
      })
      setForm(fromSettings(r.settings))
      toast(patch?.enabled === undefined ? '设置已保存' : f.enabled ? 'LDC 奖励已开启' : 'LDC 奖励已关闭')
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '没保存成功'))
    } finally {
      setBusy(false)
    }
  }

  const run = async () => {
    try {
      const r = await api.admin.runPayouts()
      if (!r.configured) toast.error('还没设置 LDC 商户凭证')
      else if (!r.enabled) toast.error('LDC 奖励没开启')
      else toast(`发出 ${r.sent} 笔，失败 ${r.failed} 笔${r.waiting ? `，${r.waiting} 笔超过每日上限暂缓` : ''}`)
      loadPayouts()
    } catch (e) {
      toast.error(errMsg(e, '发放失败'))
    }
  }

  const payNow = async (p: AdminPayout) => {
    try {
      sentToast(await api.admin.sendPayoutNow(p.id))
      loadPayouts()
    } catch (e) {
      toast.error(errMsg(e, '没发出去'))
    }
  }

  const act = async (p: AdminPayout, kind: 'retry' | 'cancel') => {
    try {
      if (kind === 'retry') await api.admin.retryPayout(p.id)
      else await api.admin.cancelPayout(p.id)
      toast(kind === 'retry' ? '已放回待发，下次发放时会再试' : '已取消这笔奖励')
      loadPayouts()
    } catch (e) {
      toast.error(errMsg(e, '操作失败'))
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {configured === false ? (
        <Alert>
          <AlertTitle>还没接上 LINUX DO Credit</AlertTitle>
          <AlertDescription>
            <p>在 LINUX DO Credit 创建商户应用后，在项目目录运行下面两条命令填入凭证，奖励才会真正发出：</p>
            <code className="mt-1 block rounded-md bg-muted px-2 py-1 font-mono text-xs">
              npx wrangler secret put LDC_CLIENT_ID
              <br />
              npx wrangler secret put LDC_CLIENT_SECRET
            </code>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>奖励设置</CardTitle>
          <CardDescription>
            LDC 从你的 LINUX DO Credit 商户账户打给分享者。领取后先过观察期，期间没人反馈无效才发；全站 24 小时发放总额不超过上限。
          </CardDescription>
          <CardAction>
            {form ? (
              <Button
                size="sm"
                variant={form.enabled ? 'outline' : 'default'}
                disabled={busy}
                onClick={() => save({ enabled: !form.enabled })}
              >
                {form.enabled ? '关闭奖励' : '开启奖励'}
              </Button>
            ) : null}
          </CardAction>
        </CardHeader>
        <CardContent>
          {!form ? (
            <Skeleton className="h-32" />
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <div className="flex items-center gap-2 text-sm">
                现在：
                <Badge variant={form.enabled ? 'default' : 'secondary'}>{form.enabled ? '已开启' : '已关闭'}</Badge>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  id="s-share"
                  label="贡献奖励（LDC）"
                  hint="每个分享的码第一次被领、过了观察期，给分享者发一次"
                  value={form.share}
                  onChange={(v) => setForm({ ...form, share: v })}
                />
                <Field
                  id="s-claim"
                  label="领取奖励（LDC）"
                  hint="码每被领取一次，给分享者发一次；0 = 不发"
                  value={form.claim}
                  onChange={(v) => setForm({ ...form, claim: v })}
                />
                <Field
                  id="s-cap"
                  label="全站 24 小时上限（LDC）"
                  hint="超过的先不发，第二天补发；0 = 暂停发放"
                  value={form.cap}
                  onChange={(v) => setForm({ ...form, cap: v })}
                />
                <Field
                  id="s-hold"
                  label="观察期（小时）"
                  hint="领取后等多久再发，给领取人反馈无效的时间"
                  value={form.hold}
                  onChange={(v) => setForm({ ...form, hold: v })}
                />
              </div>
              <p className="text-xs text-muted-foreground">单个产品可以在「产品 → 编辑」里设自己的金额。</p>
              <div>
                <Button type="submit" disabled={busy}>
                  保存设置
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>发放记录</CardTitle>
          <CardDescription>
            {stats
              ? `24 小时内已发 ${ldc(stats.sent_24h_cents)} LDC，累计 ${ldc(stats.sent_total_cents)} LDC。待发 ${stats.pending} 笔，暂扣 ${stats.held} 笔，失败 ${stats.failed} 笔。系统每 10 分钟自动发一次到期的奖励。`
              : '加载中…'}
          </CardDescription>
          <CardAction>
            <Button size="sm" variant="outline" onClick={run}>
              立即发放到期的
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Filter
            value={status}
            onChange={setStatus}
            options={[
              ['all', '全部'],
              ['pending', '待发放'],
              ['held', '暂扣'],
              ['failed', '失败'],
              ['sent', '已到账'],
            ]}
          />
          {payouts === null ? (
            <Skeleton className="h-32" />
          ) : payouts.length === 0 ? (
            <Empty text="没有记录。" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>分享者</TableHead>
                  <TableHead>产品 / 类型</TableHead>
                  <TableHead>金额</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payouts.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      <UserCell name={p.sharer_username} avatar={p.sharer_avatar} />
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{p.product}</div>
                      <div className="text-xs text-muted-foreground">
                        {p.kind === 'share' ? '贡献奖励' : '领取奖励'} · {timeAgo(p.created_at)}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums">{ldc(p.amount_cents)} LDC</TableCell>
                    <TableCell className="max-w-56 whitespace-normal">
                      <Badge variant={p.status === 'failed' ? 'destructive' : p.status === 'sent' ? 'default' : 'outline'}>
                        {p.status === 'pending' ? `${timeUntil(p.due_at)}发放` : PAYOUT_STATUS[p.status]}
                      </Badge>
                      {p.error ? <div className="mt-1 text-xs text-muted-foreground">{p.error}</div> : null}
                      {p.trade_no ? <div className="mt-1 text-xs text-muted-foreground">LDC 单号 {p.trade_no}</div> : null}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {p.status === 'pending' || p.status === 'failed' ? (
                        <Button size="sm" variant="outline" onClick={() => payNow(p)}>
                          立即发
                        </Button>
                      ) : null}
                      {p.status === 'failed' ? (
                        <Button size="sm" variant="ghost" onClick={() => act(p, 'retry')}>
                          重试
                        </Button>
                      ) : null}
                      {p.status === 'pending' || p.status === 'held' || p.status === 'failed' ? (
                        <Button size="sm" variant="ghost" onClick={() => act(p, 'cancel')}>
                          取消
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {payouts ? (
            <LoadMore shown={payouts.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} />
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}

// ---------- 接力押金 ----------

function RelayPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [amount, setAmount] = useState('')
  const [premium, setPremium] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<'all' | DepositStatus>('all')
  const [confirm, setConfirm] = useState<{ d: AdminDeposit; kind: 'refund' | 'forfeit' } | null>(null)
  const [bulk, setBulk] = useState<'all' | 'pick' | null>(null)

  useEffect(() => {
    api.admin
      .settingsOnly()
      .then((r) => {
        setSettings(r.settings)
        setConfigured(r.ldc_configured)
        setAmount(ldc(r.settings.relay_deposit_cents))
        setPremium(ldc(r.settings.queue_premium_cents))
      })
      .catch(() => setConfigured(false))
  }, [version])

  const list = usePaged<AdminDeposit>(
    (page) => api.admin.deposits(status, page).then((r) => ({ items: r.deposits, has_more: r.has_more })),
    status,
    version,
  )
  const deposits = list.items
  const load = list.reload

  const save = async (enabled?: boolean) => {
    const cents = parseLdc(amount)
    if (!cents) return toast.error('押金要是大于 0 的数字，最多两位小数')
    const extra = parseLdc(premium)
    if (!extra) return toast.error('排队加价要是大于 0 的数字，最多两位小数')
    setBusy(true)
    try {
      const r = await api.admin.saveSettings({
        relay_enabled: enabled ?? settings?.relay_enabled ?? false,
        relay_deposit_cents: cents,
        queue_premium_cents: extra,
      })
      setSettings(r.settings)
      setAmount(ldc(r.settings.relay_deposit_cents))
      setPremium(ldc(r.settings.queue_premium_cents))
      toast(enabled === undefined ? '已保存' : enabled ? '接力已开启' : '接力已关闭')
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '没保存成功'))
    } finally {
      setBusy(false)
    }
  }

  const run = async () => {
    try {
      const r = await api.admin.runRefunds()
      toast(`退回 ${r.refunded} 笔，失败 ${r.failed} 笔`)
      load()
    } catch (e) {
      toast.error(errMsg(e, '没退成'))
    }
  }

  // 付了钱、但回调没被认下的押金单：问 LDC，付了的记为已付，用户就能正常领码（不发起付款或退款）
  const reconcile = async () => {
    try {
      const r = await trustApi.admin.reconcile()
      const odd = r.found.filter((f) => f.mismatch).length
      toast(
        r.found.length
          ? `找到 ${r.users} 人 ${r.found.length} 笔已付款没记上的押金，共 ${ldc(r.paid_cents)} LDC，已补记 ${r.settled} 笔` +
              (odd ? `；${odd} 笔实付和下单金额对不上，没有补记，需要人工处理` : '')
          : `查了 ${r.checked} 笔待付款的单，没有漏记的`,
      )
      load()
    } catch (e) {
      toast.error(errMsg(e, '没查成'))
    }
  }

  const doConfirm = async () => {
    if (!confirm) return
    const { d, kind } = confirm
    try {
      if (kind === 'refund') await api.admin.refundDeposit(d.id)
      else await api.admin.forfeitDeposit(d.id)
      toast(kind === 'refund' ? `已退回 ${d.username} 的押金` : `已没收 ${d.username} 的押金`)
      setConfirm(null)
      load()
    } catch (e) {
      toast.error(errMsg(e, '操作失败'))
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {configured === false ? (
        <Alert>
          <AlertTitle>还没接上 LINUX DO Credit</AlertTitle>
          <AlertDescription>
            押金通过 LINUX DO Credit 收款和退款，要先设置商户凭证（和 LDC 奖励用的是同一套），并在商户应用里把回调地址设成本站的
            /api/ldc/notify。
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>接力设置</CardTitle>
          <CardDescription>
            开启后，标了「需要接力」的产品领码前要先付押金。领到的人把自己的同产品邀请码放回分享，被别人领走、过了观察期（和 LDC
            奖励同一个观察期）没人反馈无效，押金自动原路退回。
          </CardDescription>
          <CardAction>
            {settings ? (
              <Button
                size="sm"
                variant={settings.relay_enabled ? 'outline' : 'default'}
                disabled={busy}
                onClick={() => save(!settings.relay_enabled)}
              >
                {settings.relay_enabled ? '关闭接力' : '开启接力'}
              </Button>
            ) : null}
          </CardAction>
        </CardHeader>
        <CardContent>
          {!settings ? (
            <Skeleton className="h-20" />
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <div className="flex items-center gap-2 text-sm">
                现在：
                <Badge variant={settings.relay_enabled ? 'default' : 'secondary'}>
                  {settings.relay_enabled ? '已开启' : '已关闭'}
                </Badge>
              </div>
              <div className="grid max-w-xl gap-4 sm:grid-cols-2">
                <Field
                  id="r-amount"
                  label="默认押金（LDC）"
                  hint="产品没单独设押金时用这个；产品里还可以按信任等级分档减免"
                  value={amount}
                  onChange={setAmount}
                />
                <Field
                  id="r-premium"
                  label="排队加价（LDC）"
                  hint="没码时排队要比正常押金多付这么多；接力完成后和押金一起退"
                  value={premium}
                  onChange={setPremium}
                />
              </div>
              <div>
                <Button type="submit" disabled={busy}>
                  保存
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>押金记录</CardTitle>
          <CardDescription>系统每 10 分钟自动退一次到期的押金。没收只在确认有人恶意不接力时用。</CardDescription>
          <CardAction className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="outline" onClick={run}>
              立即退到期的
            </Button>
            <Button size="sm" variant="outline" onClick={reconcile}>
              补认已付款的单
            </Button>
            <Button size="sm" variant="outline" onClick={() => setBulk('pick')}>
              按状态退回
            </Button>
            <Button size="sm" onClick={() => setBulk('all')}>
              全部退回
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Filter
            value={status}
            onChange={setStatus}
            options={[
              ['all', '全部'],
              ['paid', '已付未用'],
              ['used', '等放回'],
              ['refund_due', '待退回'],
              ['refund_failed', '退回失败'],
              ['refunded', '已退回'],
            ]}
          />
          {deposits === null ? (
            <Skeleton className="h-32" />
          ) : deposits.length === 0 ? (
            <Empty text="没有记录。" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>用户</TableHead>
                  <TableHead>产品</TableHead>
                  <TableHead>押金</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deposits.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell>
                      <UserCell name={d.username} avatar={d.avatar_url} />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2 font-medium">
                        {d.product}
                        {d.queued ? <Badge variant="outline">排队</Badge> : null}
                      </div>
                      <div className="text-xs text-muted-foreground">付于 {timeAgo(d.paid_at ?? d.created_at)}</div>
                    </TableCell>
                    <TableCell className="tabular-nums">{ldc(d.amount_cents)} LDC</TableCell>
                    <TableCell className="max-w-56 whitespace-normal">
                      <Badge
                        variant={
                          d.status === 'refund_failed' || d.status === 'forfeited'
                            ? 'destructive'
                            : d.status === 'refunded'
                              ? 'secondary'
                              : 'outline'
                        }
                      >
                        {d.status === 'used' && d.relayed
                          ? '已放回码，等人领走'
                          : d.status === 'refund_due' && d.refund_due_at
                            ? `${timeUntil(d.refund_due_at)}退回`
                            : DEPOSIT_STATUS[d.status]}
                      </Badge>
                      {d.error ? <div className="mt-1 text-xs text-muted-foreground">{d.error}</div> : null}
                      {d.trade_no ? <div className="mt-1 text-xs text-muted-foreground">LDC 单号 {d.trade_no}</div> : null}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {['paid', 'used', 'refund_due', 'refund_failed'].includes(d.status) ? (
                        <Button size="sm" variant="outline" onClick={() => setConfirm({ d, kind: 'refund' })}>
                          退回
                        </Button>
                      ) : null}
                      {d.status === 'used' || d.status === 'refund_failed' ? (
                        <Button size="sm" variant="ghost" onClick={() => setConfirm({ d, kind: 'forfeit' })}>
                          没收
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {deposits ? (
            <LoadMore shown={deposits.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} />
          ) : null}
        </CardContent>
      </Card>

      {bulk ? (
        <BulkRefundDialog
          mode={bulk}
          onClose={(changed) => {
            setBulk(null)
            // onChanged 会把这一栏连同列表一起刷新，不用再单独拉一次
            if (changed) onChanged()
          }}
        />
      ) : null}

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm?.kind === 'refund' ? '退回' : '没收'} {confirm?.d.username} 的押金？
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === 'refund'
                ? `马上通过 LINUX DO Credit 把 ${ldc(confirm?.d.amount_cents)} LDC 原路退给 ${confirm?.d.username}，退了收不回来。`
                : `这笔 ${ldc(confirm?.d.amount_cents)} LDC 押金不再退回，用户在「我的 → 押金」里会看到已没收。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button variant={confirm?.kind === 'forfeit' ? 'destructive' : 'default'} onClick={doConfirm}>
              {confirm?.kind === 'refund' ? '退回' : '没收'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// 批量退押金：「全部退回」直接到确认；「按状态退回」先勾状态。分批调接口，失败的单独列出来可以重试。
const BULK_LABEL: Partial<Record<DepositStatus, string>> = {
  paid: '已付未用（含排队中）',
  used: '已领码，等放回',
  refund_due: '待退回',
  refund_failed: '退回失败',
  forfeited: '已没收',
}
const BULK_CHUNK = 10

function BulkRefundDialog({ mode, onClose }: { mode: 'all' | 'pick'; onClose: (changed: boolean) => void }) {
  const [data, setData] = useState<RefundableDeposits | null>(null)
  const [loadError, setLoadError] = useState('')
  const [picked, setPicked] = useState<DepositStatus[]>([])
  const [stage, setStage] = useState<'pick' | 'confirm' | 'running' | 'done'>(mode === 'all' ? 'confirm' : 'pick')
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [results, setResults] = useState<BulkRefundResult[]>([])
  const [runError, setRunError] = useState('')
  const [changed, setChanged] = useState(false)

  useEffect(() => {
    api.admin
      .refundableDeposits()
      .then((r) => {
        setData(r)
        setPicked(mode === 'all' ? r.statuses : [])
      })
      .catch((e) => setLoadError(errMsg(e, '没读到押金列表')))
  }, [mode])

  const byStatus = (st: DepositStatus) => {
    const rows = data?.deposits.filter((d) => d.status === st) ?? []
    return { count: rows.length, cents: rows.reduce((a, d) => a + d.amount_cents, 0) }
  }
  const chosen = data?.deposits.filter((d) => picked.includes(d.status)) ?? []
  const chosenCents = chosen.reduce((a, d) => a + d.amount_cents, 0)
  const amountOf = new Map(data?.deposits.map((d) => [d.id, d.amount_cents]) ?? [])

  const go = async (ids: string[], statuses: DepositStatus[]) => {
    setStage('running')
    setRunError('')
    setProgress({ done: 0, total: ids.length })
    const out: BulkRefundResult[] = []
    try {
      for (let i = 0; i < ids.length; i += BULK_CHUNK) {
        const r = await api.admin.bulkRefund(ids.slice(i, i + BULK_CHUNK), statuses)
        out.push(...r.results)
        setChanged(true)
        setProgress({ done: Math.min(i + BULK_CHUNK, ids.length), total: ids.length })
      }
    } catch (e) {
      setRunError(errMsg(e, '中途出错了'))
    }
    // 中途出错时，没轮到的那些不算失败，再点一次批量退回就会接着退
    setResults(out)
    setStage('done')
  }

  const refunded = results.filter((r) => r.result === 'refunded')
  const failed = results.filter((r) => r.result === 'failed')
  const skipped = results.filter((r) => r.result === 'skipped')
  const sum = (rs: BulkRefundResult[]) => rs.reduce((a, r) => a + (amountOf.get(r.id) ?? 0), 0)

  const title = mode === 'all' ? '退回所有押金' : '按状态退回押金'

  return (
    <Dialog open onOpenChange={(o) => !o && stage !== 'running' && onClose(changed)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{stage === 'done' ? '批量退回结果' : title}</DialogTitle>
          <DialogDescription>
            {stage === 'pick'
              ? '选一种或几种状态，这些状态下的押金全部原路退回。'
              : stage === 'confirm'
                ? '通过 LINUX DO Credit 原路退回，退了收不回来。已经退过或正在退的不会再退。'
                : stage === 'running'
                  ? '正在一笔一笔退，别关页面。'
                  : '已退的不会重复退；失败的可以重试。'}
          </DialogDescription>
        </DialogHeader>

        {loadError ? (
          <Alert>
            <AlertTitle>{loadError}</AlertTitle>
          </Alert>
        ) : !data ? (
          <Skeleton className="h-24" />
        ) : !data.ldc_configured ? (
          <Alert>
            <AlertTitle>还没设置 LDC 商户凭证，退不了</AlertTitle>
            <AlertDescription>先到「凭证」里填好 LDC Client ID 和 Secret。</AlertDescription>
          </Alert>
        ) : stage === 'pick' ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              {data.statuses.map((st) => {
                const n = byStatus(st)
                const on = picked.includes(st)
                return (
                  <Button
                    key={st}
                    size="sm"
                    variant={on ? 'default' : 'outline'}
                    disabled={!n.count}
                    onClick={() => setPicked(on ? picked.filter((x) => x !== st) : [...picked, st])}
                  >
                    {BULK_LABEL[st] ?? st} · {n.count} 笔
                  </Button>
                )
              })}
            </div>
            <div className="text-sm text-muted-foreground">
              已选 {chosen.length} 笔，共 {ldc(chosenCents)} LDC
            </div>
          </div>
        ) : stage === 'confirm' ? (
          <div className="flex flex-col gap-3 text-sm">
            {chosen.length === 0 ? (
              <div className="text-muted-foreground">没有能退的押金。</div>
            ) : (
              <>
                <div className="text-base font-medium">
                  将退回 {chosen.length} 笔，合计 {ldc(chosenCents)} LDC
                </div>
                <div className="flex flex-col gap-1 text-muted-foreground">
                  {picked.map((st) => {
                    const n = byStatus(st)
                    return n.count ? (
                      <div key={st} className="flex justify-between tabular-nums">
                        <span>{BULK_LABEL[st] ?? st}</span>
                        <span>
                          {n.count} 笔 · {ldc(n.cents)} LDC
                        </span>
                      </div>
                    ) : null
                  })}
                </div>
                <div className="text-muted-foreground">
                  退回后这些押金对应的接力和排队都结束，用户在「我的 → 押金」里会看到已退回。
                </div>
              </>
            )}
            {data.refunding.count ? (
              <div className="text-muted-foreground">另有 {data.refunding.count} 笔正在退，不会重复退。</div>
            ) : null}
          </div>
        ) : stage === 'running' ? (
          <div className="text-sm tabular-nums">
            已处理 {progress.done} / {progress.total} 笔
          </div>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <div className="tabular-nums">
              退回 {refunded.length} 笔，共 {ldc(sum(refunded))} LDC
              {failed.length ? `；失败 ${failed.length} 笔，共 ${ldc(sum(failed))} LDC` : ''}
              {skipped.length ? `；跳过 ${skipped.length} 笔（状态已经变了，比如刚被退过）` : ''}
            </div>
            {runError ? (
              <Alert>
                <AlertTitle>{runError}</AlertTitle>
                <AlertDescription>还没轮到的押金没动，再点一次批量退回会接着退。</AlertDescription>
              </Alert>
            ) : null}
            {failed.length ? (
              <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border p-2 text-xs">
                {failed.map((f) => (
                  <div key={f.id} className="flex justify-between gap-3">
                    <span className="font-mono text-muted-foreground">{f.id.slice(0, 8)}</span>
                    <span className="text-right">{f.error}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )}

        <DialogFooter>
          {stage === 'pick' ? (
            <>
              <Button variant="outline" onClick={() => onClose(changed)}>
                取消
              </Button>
              <Button disabled={!chosen.length || !data?.ldc_configured} onClick={() => setStage('confirm')}>
                下一步
              </Button>
            </>
          ) : stage === 'confirm' ? (
            <>
              <Button variant="outline" onClick={() => (mode === 'pick' ? setStage('pick') : onClose(changed))}>
                {mode === 'pick' ? '返回' : '取消'}
              </Button>
              <Button
                disabled={!chosen.length || !data?.ldc_configured}
                onClick={() =>
                  go(
                    chosen.map((d) => d.id),
                    picked,
                  )
                }
              >
                确定退回 {chosen.length} 笔
              </Button>
            </>
          ) : stage === 'done' ? (
            <>
              {failed.length ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    go(
                      failed.map((f) => f.id),
                      ['refund_failed'],
                    )
                  }
                >
                  重试失败的 {failed.length} 笔
                </Button>
              ) : null}
              <Button onClick={() => onClose(changed)}>关闭</Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Field({
  id,
  label,
  hint,
  value,
  onChange,
}: {
  id: string
  label: string
  hint: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}

// ---------- 凭证 ----------

const CREDENTIAL_INFO: Record<CredentialKey, { title: string; hint: string; secret: boolean }> = {
  LINUXDO_CLIENT_ID: { title: 'LinuxDO Client ID', hint: 'LinuxDO 登录用，在 connect.linux.do 你的应用里看', secret: false },
  LINUXDO_CLIENT_SECRET: { title: 'LinuxDO Client Secret', hint: '和上面是同一个应用', secret: true },
  LDC_CLIENT_ID: { title: 'LDC 商户 Client ID', hint: 'LINUX DO Credit 商户应用里看，发奖励和收押金用', secret: false },
  LDC_CLIENT_SECRET: { title: 'LDC 商户 Client Secret', hint: '和上面是同一个商户应用', secret: true },
  TEST_LOGIN_SECRET: { title: '测试账号密码', hint: '可以不填；不填就没有测试账号入口', secret: true },
  FORUM_PM_API_KEY: { title: '论坛私信密钥', hint: '发论坛私信通知用。一般不用手填，在「论坛私信」标签页点授权就会自动存上', secret: true },
  FORUM_PM_CLIENT_ID: { title: '论坛私信 Client ID', hint: '和上面的密钥是一对，授权时自动存上', secret: false },
}

function CredentialsPanel() {
  const [items, setItems] = useState<Credential[] | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<CredentialKey, string>>>({})
  const [busy, setBusy] = useState<CredentialKey | null>(null)

  const load = useCallback(() => {
    api.admin
      .credentials()
      .then((r) => setItems(r.credentials))
      .catch((e: Error) => toast.error(e.message))
  }, [])
  useEffect(load, [load])

  const save = async (key: CredentialKey) => {
    const value = (drafts[key] ?? '').trim()
    if (!value) return
    setBusy(key)
    try {
      await api.admin.setCredential(key, value)
      setDrafts((d) => ({ ...d, [key]: '' }))
      toast.success(`已保存 ${CREDENTIAL_INFO[key].title}`)
      load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const clear = async (key: CredentialKey) => {
    setBusy(key)
    try {
      await api.admin.clearCredential(key)
      toast.success(`已清除后台填的 ${CREDENTIAL_INFO[key].title}`)
      load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>凭证</CardTitle>
        <CardDescription>
          填 LinuxDO 登录和 LDC 商户的密钥。保存后只存在服务器上，这里不会再显示原值；要改就重新填一次。后台填的优先于服务器配置文件里的。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {!items ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          items.map((it) => {
            const info = CREDENTIAL_INFO[it.key]
            return (
              <div key={it.key} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor={`cred-${it.key}`}>{info.title}</Label>
                  {it.source === 'admin' ? (
                    <Badge>已设置 · {timeAgo(it.updated_at)}</Badge>
                  ) : it.source === 'env' ? (
                    <Badge variant="secondary">已设置 · 服务器配置文件</Badge>
                  ) : (
                    <Badge variant="outline">没设</Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{info.hint}</p>
                <div className="flex gap-2">
                  <Input
                    id={`cred-${it.key}`}
                    type={info.secret ? 'password' : 'text'}
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder={it.source ? '填新值替换' : '填入'}
                    value={drafts[it.key] ?? ''}
                    onChange={(e) => setDrafts((d) => ({ ...d, [it.key]: e.target.value }))}
                  />
                  <Button disabled={busy === it.key || !(drafts[it.key] ?? '').trim()} onClick={() => save(it.key)}>
                    保存
                  </Button>
                  {it.source === 'admin' ? (
                    <Button variant="outline" disabled={busy === it.key} onClick={() => clear(it.key)}>
                      清除
                    </Button>
                  ) : null}
                </div>
              </div>
            )
          })
        )}
      </CardContent>
    </Card>
  )
}
