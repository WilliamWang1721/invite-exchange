import { MAPP, mappRequest } from './mapp'
import type { CodeFormat } from '../../worker/code-format'

export type { CodeFormat }

export type User = {
  id: number
  linuxdo_id: number
  username: string
  name: string | null
  avatar_url: string | null
  trust_level: number
  is_admin: boolean
}

export type Limits = { minTrustLevel: number; maxClaimsPerDay: number; maxSharesPerDay: number }

export type Mode = 'single' | 'multi'
export type ExpiryMode = 'none' | 'optional' | 'required'

export type Product = {
  key: string
  name: string
  /** 产品开关「未登录不可查看」 */
  login_required?: number
  /**
   * 1 = 没登录、这个产品「未登录不可查看」：服务器只给了 key、name、description，
   * 其他字段都没有，页面只显示「登录后查看」，也不要再为它请求别的接口
   */
  locked?: number
  mode: Mode
  max_uses: number
  max_codes_per_user: number | null
  description: string | null
  has_pattern: number
  share_reward_cents: number
  claim_reward_cents: number
  available_codes: number
  available: number
  claimed: number
  mine_available: number
  mine_codes: number
  i_claimed: number
  last_shared_at: number | null
  /** 领这个产品需要的最低 LinuxDO 信任等级 */
  min_trust_level: number
  /** 接力产品的标准押金（分）；不是接力产品是 null */
  deposit_base_cents: number | null
  /** 分档押金：信任等级达到 level 时押金改成 cents */
  deposit_tiers: DepositTier[]
  /** 接力产品：领到后还没放回自己码的人数 */
  waiting_relays: number
  /** 我领要付的押金（分）；null = 不用付 */
  deposit_cents: number | null
  /** 我已经付好、还没用的押金 */
  has_deposit: number
  /** 接力产品当前的接力链数：池里能领的码 + 已领走还没放回的 */
  relay_chains: number
  /** 正在排队的人数 */
  queue_count: number
  /** 我在队里排第几；没排队是 null */
  my_queue_pos: number | null
  /** 弃用该产品邀请码后的 12 小时冷静期截止时间（毫秒） */
  cooldown_until?: number | null
  /** 排队要付的押金（分）= 正常押金 + 排队加价；不是接力产品是 null */
  queue_deposit_cents: number | null
  /** 提交格式选项；null = 没设（可能还有旧正则，看 has_pattern） */
  code_format: CodeFormat | null
  /** 给分享的人看的格式说明 */
  format_hint: string | null
  /** 邀请码有效期模式：none 不设，optional 可提供，required 强制提供（过期自动销毁） */
  expiry_mode?: ExpiryMode
  /** 产品固定有效时长（小时）；非空时用户可填启动时间自动计算到期时间 */
  expiry_duration_hours?: number | null
  /** 付费邀请码基准价格（分）；0 = 免费交换 */
  paid_price_cents?: number
  /** 是否允许分享者在基准价基础上微调（0/1） */
  price_adjust_allowed?: number
  /** 允许微调的最低价（分） */
  price_adjust_min_cents?: number
  /** 允许微调的最高价（分） */
  price_adjust_max_cents?: number
  /** 领到后建议多少分钟内兑换；0 = 不提醒 */
  redeem_window_minutes: number
  /** 即时链 / 排队链各几条（按比例和当前链数自动算）；queue = 0 表示现在不开排队；不是接力产品是 null */
  queue_lanes: QueueLanes | null
  /** 管理员设的「即时 : 排队」比例 */
  queue_ratio: { instant: number; queue: number } | null
  /** 留给排队的人、还没领的码 */
  queue_reserved: number
}

export type QueueLanes = { chains: number; instant: number; queue: number }

export type DepositTier = { level: number; cents: number }

export type Totals = {
  available: number | null
  claimed: number | null
  sharers: number | null
  rewarded_cents: number | null
}

export type SharedCode = {
  id: string
  product_key: string
  product: string
  mode: Mode
  code: string | null
  note: string | null
  status: 'available' | 'claimed' | 'withdrawn'
  created_at: number
  expires_at?: number | null
  invalid_at?: number | null
  appeal_pending?: number
  max_uses: number
  product_max_uses: number
  used: number
  thanks: number
  reports_open: number
  /** 匿名退回号池次数 */
  unwanted_returns?: number
}

export type Claimer = {
  id: string
  code_id: string
  claimed_at: number
  thanked_at: number | null
  username: string
  avatar_url: string | null
}

export type SharedSummary = {
  available: number | null
  claimed: number | null
  thanks: number | null
  rewarded_cents: number | null
  pending_cents: number | null
}

export type PayoutStatus = 'pending' | 'held' | 'sending' | 'sent' | 'failed' | 'canceled'

export type MyPayout = {
  id: string
  kind: 'share' | 'claim'
  code_id: string
  product: string
  amount_cents: number
  status: PayoutStatus
  due_at: number
  created_at: number
  sent_at: number | null
}

export type Claim = {
  id: string
  product_key: string
  product: string
  mode: Mode
  code: string
  note: string | null
  claimed_at: number
  /** 建议在这个时间前兑换（只提醒）；null = 不提醒 */
  redeem_by: number | null
  thanked_at: number | null
  void_at: number | null
  report_status: 'open' | 'confirmed' | 'dismissed' | null
  report_resolution?: string | null
  /** 1 = 我自己退还的 */
  self_returned: number | null
  sharer_username: string
  sharer_accepts_tips: number
  sharer_avatar: string | null
  deposit_id: string | null
  deposit_status: DepositStatus | null
  deposit_cents: number | null
  relayed: number | null
  refund_due_at: number | null
}

export type DepositStatus =
  | 'pending'
  | 'paid'
  | 'used'
  | 'refund_due'
  | 'refunding'
  | 'refunded'
  | 'refund_failed'
  | 'forfeited'

export const DEPOSIT_STATUS: Record<DepositStatus, string> = {
  pending: '待付款',
  paid: '已付，还没用',
  used: '等你放回码',
  refund_due: '码已被领走，待退回',
  refunding: '退回中',
  refunded: '已退回',
  refund_failed: '退回失败',
  forfeited: '已没收',
}

export type Deposit = {
  id: string
  product_key: string
  product: string
  amount_cents: number
  status: DepositStatus
  claim_id: string | null
  /** 1 = 排队押金 */
  queued: number
  relayed: number
  refund_due_at: number | null
  error: string | null
  created_at: number
  paid_at: number | null
  refunded_at: number | null
  /** 系统自动退的原因（见 RelayNotice.kind），自己或管理员退的为空 */
  auto_refund: string | null
}

export type AdminDeposit = Omit<Deposit, 'product_key'> & {
  trade_no: string | null
  attempts: number
  closed_at?: number | null
  username: string
  avatar_url: string | null
  relay_claims: number
}

export type RefundableDeposits = {
  /** 能批量退的状态，按这个顺序显示 */
  statuses: DepositStatus[]
  deposits: { id: string; status: DepositStatus; amount_cents: number }[]
  /** 正在退的，不会再退一次 */
  refunding: { count: number; total_cents: number }
  ldc_configured: boolean
}

export type BulkRefundResult = { id: string; result: 'refunded' | 'failed' | 'skipped'; error?: string }

export type NewClaim = {
  id: string
  code: string
  note: string | null
  expires_at?: number | null
  claimed_at: number
  redeem_by: number | null
  product: string
  mode: Mode
  /** 这个码一共能给几个人用 */
  code_uses: number
  sharer_username: string
  sharer_accepts_tips: number
  deposit_cents: number | null
}

// ----- 管理员 -----

export type AdminProduct = {
  key: string
  name: string
  mode: Mode
  max_uses: number
  max_codes_per_user: number | null
  code_pattern: string | null
  description: string | null
  active: number
  created_at: number
  share_reward_cents: number | null
  claim_reward_cents: number | null
  relay_required: number
  deposit_cents: number | null
  min_trust_level: number | null
  deposit_tiers: DepositTier[]
  /** 兑换时限（分钟）；null = 跟随全站 */
  redeem_window_minutes: number | null
  code_format: CodeFormat | null
  format_hint: string | null
  expiry_mode?: ExpiryMode
  expiry_duration_hours?: number | null
  /** 付费邀请码基准价格（分）；0 = 免费交换 */
  paid_price_cents?: number
  /** 是否允许分享者在基准价基础上微调（0/1） */
  price_adjust_allowed?: number
  /** 允许微调的最低价（分） */
  price_adjust_min_cents?: number
  /** 允许微调的最高价（分） */
  price_adjust_max_cents?: number
  /** 只有旧正则时：能自动看懂就给出对应选项 */
  format_from_pattern: CodeFormat | null
  /** 「未登录不可查看」：1 = 没登录的人只看到名称和说明，服务器不为他们查数据 */
  login_required: number
  codes: number
  available: number
  claimed: number
  sharers: number
}

export type ProductInput = {
  name: string
  mode: Mode
  max_uses?: number
  max_codes_per_user?: number | null
  code_pattern?: string | null
  description?: string | null
  share_reward_cents?: number | null
  claim_reward_cents?: number | null
  relay_required?: boolean
  deposit_cents?: number | null
  min_trust_level?: number | null
  deposit_tiers?: DepositTier[]
  redeem_window_minutes?: number | null
  code_format?: CodeFormat | null
  expiry_mode?: ExpiryMode
  expiry_duration_hours?: number | null
  paid_price_cents?: number
  price_adjust_allowed?: boolean
  price_adjust_min_cents?: number
  price_adjust_max_cents?: number
  active?: boolean
  /** 「未登录不可查看」开关 */
  login_required?: boolean
}

export type AdminCode = SharedCode & { sharer_username: string; sharer_avatar: string | null }

export type AdminUser = {
  id: number
  username: string
  name: string | null
  avatar_url: string | null
  trust_level: number
  created_at: number
  last_login_at: number
  codes: number
  given: number
  received: number
  is_admin: boolean
  is_test: boolean
  /** 待发 + 发送失败的奖励（分） */
  unpaid_cents: number
  /** 有人反馈无效、被扣下的奖励（分） */
  held_cents: number
  sent_cents: number
}

export type ReportCategory = 'code_invalid' | 'wrong_product' | 'unwanted' | 'personal_reason' | 'other'

export type Report = {
  category?: ReportCategory
  id: string
  code_id: string
  claim_id: string
  reason: string | null
  status: 'open' | 'confirmed' | 'dismissed'
  resolution?: 'return_to_pool' | 'appeal_approved' | string | null
  in_progress_at?: number | null
  more_info_requested_at?: number | null
  notified_at?: number | null
  /** 1 = 领取人自己退还的 */
  self_return: number
  created_at: number
  resolved_at: number | null
  product: string
  mode: Mode
  code: string
  code_status: string
  reporter_username: string
  reporter_avatar: string | null
  sharer_username: string
  sharer_avatar: string | null
  used: number
  reports_on_code: number
  held_cents: number
}

export type Settings = {
  ldc_enabled: boolean
  share_reward_cents: number
  claim_reward_cents: number
  daily_cap_cents: number
  hold_hours: number
  relay_enabled: boolean
  relay_deposit_cents: number
  queue_premium_cents: number
  redeem_window_minutes: number
  /** 单条奖励发放最大重试次数（0 = 不限制，默认 5） */
  payout_max_retries?: number
}

export type Chain = {
  /** pool = 码在池子里等人领；waiting = 码在链尾的人手里，等 TA 放回自己的码 */
  state: 'pool' | 'waiting'
  /** 链上一共几个人 */
  length: number
  /** 前面没画出来的人数 */
  earlier: number
  /** 链上的人，只有头像（本站匿名地址），没有名字 */
  nodes: { avatar: string | null; me: boolean }[]
}

export type QueueWaiting = {
  id: string
  product_key: string
  product: string
  amount_cents: number
  paid_at: number
  position: number
  /** 排到了没领的次数 */
  queue_misses: number
}

/** 排到了：留给我的码，要在 expires_at 前点领取 */
export type QueueOffer = {
  id: string
  product_key: string
  product: string
  offered_at: number
  expires_at: number
}

/** 排到了却超时没领的 */
export type QueueMissed = {
  id: string
  product: string
  expires_at: number
  queue_misses: number
  /** 1 = 排回了队尾，0 = 已移出队列 */
  still_queued: number
}

export type MyQueue = {
  waiting: QueueWaiting[]
  offers: QueueOffer[]
  missed: QueueMissed[]
  served: QueueServed[]
  notices: RelayNotice[]
  offer_minutes: number
  redeem_extra_minutes: number
}

export type RelayQueueSettings = {
  queue_offer_minutes: number
  queue_redeem_extra_minutes: number
  relay_return_hours: number
  /** 接力链全断后，多少分钟内没恢复就自动退还没用上的押金（0 = 发现就退） */
  dead_chain_refund_minutes: number
  /** 付了押金一直没用上（不在排队、没领码），多少小时后自动退 */
  idle_deposit_refund_hours: number
}

export type RelayQueueProduct = {
  key: string
  name: string
  queue_count: number
  offers: number
  broken: number
  instant_weight: number
  queue_weight: number
  lanes: QueueLanes
}

/** 付款回调的看护：最近一次收到 LDC 付款回调、最近一次有回调被拒的时间（毫秒，没有为 null） */
export type PaymentHealth = { last_notify_at: number | null; last_reject_at: number | null; pending_1h: number }

export type RelayAlert = {
  id: string
  kind: 'chain_broken' | 'chains_dead' | 'refund_failed' | 'refund_stuck' | string
  ref_id?: string | null
  product_key: string | null
  product: string | null
  detail: string
  created_at: number
  /** 只在「最近自动处理」里有 */
  resolved_at?: number
}

/** 押金相关的站内通知。chains_dead = 这个产品的接力链全断了；idle = 押金付了一直没用上（这两种是自动退款）；
 *  late_paid = 付了钱但当时没记上，已补记；paid_mismatch = LDC 实收金额和单子对不上，等管理员核对 */
export type RelayNotice = {
  id: string
  kind: 'chains_dead' | 'idle' | 'late_paid' | 'paid_mismatch' | string
  amount_cents: number
  created_at: number
  product: string
  /** 押金现在的状态：refunded 已退回；refunding / refund_failed 还在退（失败会自动重试） */
  deposit_status: DepositStatus
  refunded_at: number | null
}

export type QueueServed = {
  id: string
  claim_id: string
  product: string
  code: string | null
  claimed_at: number
  redeem_by: number | null
}

export type PayoutStats = {
  sent_24h_cents: number
  sent_total_cents: number
  pending: number
  held: number
  failed: number
}

export type AdminPayout = {
  id: string
  kind: 'share' | 'claim'
  code_id: string
  amount_cents: number
  status: PayoutStatus
  due_at: number
  trade_no: string | null
  error: string | null
  attempts: number
  created_at: number
  sent_at: number | null
  product: string
  sharer_username: string
  sharer_avatar: string | null
}

export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'canceled'

export type ProductRequest = {
  id: string
  name: string
  product_key: string
  mode: Mode
  max_uses: number | null
  description: string | null
  status: RequestStatus
  admin_note: string | null
  created_at: number
  resolved_at: number | null
}

export type AdminProductRequest = ProductRequest & {
  username: string
  avatar_url: string | null
  resolved_by_username: string | null
  existing_product: string | null
  existing_active: number | null
}

export type NewProductRequest = { name: string; mode: Mode; max_uses?: number; description?: string }

export const REQUEST_STATUS: Record<RequestStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '没通过',
  canceled: '已撤回',
}

export type RunResult = { configured: boolean; enabled: boolean; sent: number; failed: number; waiting: number }

export class ApiError extends Error {
  code: string
  status: number
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export type CredentialKey =
  | 'LINUXDO_CLIENT_ID'
  | 'LINUXDO_CLIENT_SECRET'
  | 'LDC_CLIENT_ID'
  | 'LDC_CLIENT_SECRET'
  | 'TEST_LOGIN_SECRET'
  | 'LINUXDO_DM_API_KEY'
  | 'LINUXDO_DM_USERNAME'

export type Credential = {
  key: CredentialKey
  /** admin = 在后台填的，env = 服务器环境变量里的，null = 没设 */
  source: 'admin' | 'env' | null
  updated_at: number | null
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const cleanPath = path.startsWith('/api/') ? path.slice(4) : path
  if (MAPP) {
    // LINUX DO 微应用：走平台 SDK（带论坛登录令牌），见 lib/mapp.ts
    const res = await mappRequest(cleanPath, init)
    const data = (res.body ?? {}) as { error?: string; message?: string }
    if (res.status < 200 || res.status >= 300) {
      throw new ApiError(res.status, data.error ?? 'unknown', data.message ?? '请求失败，稍后再试')
    }
    return data as T
  }
  const res = await fetch(`/api${cleanPath}`, {
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'unknown', data.message ?? '请求失败，稍后再试')
  }
  return data as T
}

/** 管理后台列表分页：一页多少条、从第几条开始 */
export type Page = { limit: number; offset: number }
/** 分页列表都会带上：后面还有没有、下一页从哪开始 */
export type Paged = { has_more: boolean; next_offset: number }
export const pageQs = (p?: Page) => (p ? `&limit=${p.limit}&offset=${p.offset}` : '')

export const post = <T>(path: string, body?: unknown, method = 'POST') =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })

export const api = {
  me: () => request<{ user: User | null; limits: Limits; test_login: boolean }>('/me'),
  testLogin: (password: string) => post<{ ok: true }>('/auth/test-login', { password }),
  logout: () => post<{ ok: true }>('/auth/logout'),
  products: () => request<{ products: Product[]; totals: Totals }>('/products'),
  share: (body: { product_key: string; codes: string; note: string; uses?: number; expires_at?: number; activated_at?: number; price_cents?: number; ldc_client_id?: string; ldc_client_secret?: string }) =>
    post<{ added: number; duplicates: number; product_key: string; relayed: number }>('/codes', body),
  withdraw: (id: string) => post<{ ok: true }>(`/codes/${id}`, undefined, 'DELETE'),
  setRemaining: (id: string, remaining: number) =>
    post<{ ok: true; remaining: number }>(`/codes/${id}`, { remaining }, 'PATCH'),
  claim: (product_key: string) => post<{ claim: NewClaim }>('/claim', { product_key }),
  thank: (id: string) => post<{ ok: true }>(`/claims/${id}/thanks`),
  report: (id: string, reason: string, category: ReportCategory = 'code_invalid') =>
    post<{ ok: true; returned_to_pool?: boolean; credit_deducted?: number; cooldown_until?: number }>(`/claims/${id}/report`, { category, reason }),
  returnClaim: (id: string, reason: string) =>
    post<{ ok: true; invalidated: boolean }>(`/claims/${id}/return`, { reason }),
  chains: (key: string) => request<{ chains: Chain[]; relays: number }>(`/products/${encodeURIComponent(key)}/chains`),
  myShared: () =>
    request<{ codes: SharedCode[]; claimers: Claimer[]; summary: SharedSummary; payouts: MyPayout[] }>('/my/shared'),
  myClaimed: () => request<{ claims: Claim[] }>('/my/claimed'),
  payDeposit: (product_key: string, queue = false) =>
    post<{ url: string; id: string; amount_cents: number; queued: boolean }>(
      `/products/${encodeURIComponent(product_key)}/deposit`,
      queue ? { queue: true } : undefined,
    ),
  myQueue: () => request<MyQueue>('/my/queue'),
  claimQueueOffer: (id: string) =>
    post<{
      claim: { id: string; code: string; claimed_at: number; redeem_by: number | null; product: string }
      redeem_extra_minutes: number
    }>(
      `/queue-offers/${id}/claim`,
    ),
  myDeposits: () => request<{ deposits: Deposit[] }>('/my/deposits'),
  refundDeposit: (id: string) => post<{ ok: true }>(`/deposits/${id}/refund`),
  readNotice: (id: string) => post<{ ok: true }>(`/my/notices/${id}/read`),
  requestProduct: (b: NewProductRequest) => post<{ id: string }>('/product-requests', b),
  myRequests: () => request<{ requests: ProductRequest[] }>('/my/product-requests'),
  cancelRequest: (id: string) => post<{ ok: true }>(`/product-requests/${id}`, undefined, 'DELETE'),

  admin: {
    relayQueue: () =>
      request<{ settings: RelayQueueSettings; products: RelayQueueProduct[]; alerts: RelayAlert[]; handled: RelayAlert[]; payment?: PaymentHealth }>(
        '/admin/relay-queue',
      ),
    saveRelayQueueSettings: (b: Partial<RelayQueueSettings>) =>
      post<{ settings: RelayQueueSettings }>('/admin/relay-queue/settings', b, 'PUT'),
    setQueueRatio: (key: string, instant_weight: number, queue_weight: number) =>
      post<{ lanes: QueueLanes }>(`/admin/relay-queue/products/${encodeURIComponent(key)}`, { instant_weight, queue_weight }, 'PUT'),
    resolveRelayAlert: (id: string) => post<{ ok: true }>(`/admin/relay-queue/alerts/${id}/resolve`),
    runRelayQueue: () => post<Record<string, number>>('/admin/relay-queue/run'),
    credentials: () => request<{ credentials: Credential[] }>('/admin/credentials'),
    setCredential: (key: CredentialKey, value: string) =>
      post<{ ok: true }>(`/admin/credentials/${key}`, { value }, 'PUT'),
    clearCredential: (key: CredentialKey) => post<{ ok: true }>(`/admin/credentials/${key}`, undefined, 'DELETE'),
    products: () => request<{ products: AdminProduct[] }>('/admin/products'),
    /** 只要产品名（不算统计），给筛选下拉框用 */
    productNames: () =>
      request<{ products: Pick<AdminProduct, 'key' | 'name' | 'mode' | 'active'>[] }>('/admin/products?lite=1'),
    /** 后台标签上的数字（只数个数） */
    summary: () => request<{ open_reports: number; pending_requests: number; pending_appeals?: number; open_feedback?: number; unread_replies?: number; open_relay_alerts?: number; in_progress_issues?: number; total_issues?: number }>('/admin/summary'),
    createProduct: (b: ProductInput) => post<{ key: string }>('/admin/products', b),
    updateProduct: (key: string, b: Partial<ProductInput>) =>
      post<{ ok: true }>(`/admin/products/${encodeURIComponent(key)}`, b, 'PATCH'),
    deleteProduct: (key: string) =>
      post<{ ok: true }>(`/admin/products/${encodeURIComponent(key)}`, undefined, 'DELETE'),
    codes: (product = '', q = '', page?: Page) =>
      request<{ codes: AdminCode[] } & Paged>(
        `/admin/codes?product=${encodeURIComponent(product)}&q=${encodeURIComponent(q)}${pageQs(page)}`,
      ),
    removeCode: (id: string) => post<{ ok: true }>(`/admin/codes/${id}`, undefined, 'DELETE'),
    users: (q = '', page?: Page) =>
      request<{ users: AdminUser[] } & Paged>(`/admin/users?q=${encodeURIComponent(q)}${pageQs(page)}`),
    productRequests: (status = 'pending', page?: Page) =>
      request<{ requests: AdminProductRequest[] } & Paged>(`/admin/product-requests?status=${status}${pageQs(page)}`),
    approveRequest: (id: string, b: ProductInput & { admin_note?: string | null }) =>
      post<{ key: string; reactivated: boolean }>(`/admin/product-requests/${id}/approve`, b),
    rejectRequest: (id: string, note: string) =>
      post<{ ok: true }>(`/admin/product-requests/${id}/reject`, { note }),
    reports: (status = 'open', page?: Page, stage?: 'waiting') =>
      request<{ reports: Report[] } & Paged>(`/admin/reports?status=${status}${stage ? `&stage=${stage}` : ''}${pageQs(page)}`),
    resolveReport: (id: string, action: 'confirm' | 'dismiss' | 'return_to_pool') =>
      post<{ ok: true }>(`/admin/reports/${id}/resolve`, { action }),
    settings: () => request<{ settings: Settings; ldc_configured: boolean; stats: PayoutStats }>('/admin/settings'),
    /** 只要设置，不算发放统计 */
    settingsOnly: () => request<{ settings: Settings; ldc_configured: boolean }>('/admin/settings?stats=0'),
    saveSettings: (s: Partial<Settings>) => post<{ settings: Settings }>('/admin/settings', s, 'PUT'),
    /** 统计（stats）只在第一页带 */
    payouts: (status = 'all', page?: Page) =>
      request<{ payouts: AdminPayout[]; stats?: PayoutStats } & Paged>(`/admin/payouts?status=${status}${pageQs(page)}`),
    runPayouts: () => post<RunResult>('/admin/payouts/run'),
    retryPayout: (id: string) => post<{ ok: true }>(`/admin/payouts/${id}/retry`),
    cancelPayout: (id: string) => post<{ ok: true }>(`/admin/payouts/${id}/cancel`),
    sendPayoutNow: (id: string) => post<RunResult>(`/admin/payouts/${id}/send-now`),
    sendUserNow: (userId: number) => post<RunResult>(`/admin/users/${userId}/send-now`),
    deposits: (status = 'all', page?: Page) =>
      request<{ deposits: AdminDeposit[] } & Paged>(`/admin/deposits?status=${status}${pageQs(page)}`),
    runRefunds: () => post<{ refunded: number; failed: number }>('/admin/deposits/run'),
    refundDeposit: (id: string) => post<{ ok: true }>(`/admin/deposits/${id}/refund`),
    refundableDeposits: () => request<RefundableDeposits>('/admin/deposits/refundable'),
    bulkRefund: (ids: string[], statuses: DepositStatus[]) =>
      post<{ results: BulkRefundResult[] }>('/admin/deposits/bulk-refund', { ids, statuses }),
    forfeitDeposit: (id: string) => post<{ ok: true }>(`/admin/deposits/${id}/forfeit`),
    closeDeposit: (id: string) => post<{ ok: true }>(`/admin/deposits/${id}/close`),
  },
}

export const loginUrl = '/api/auth/login'

export function timeAgo(ms: number | null | undefined) {
  if (!ms) return '—'
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 0) return timeUntil(ms)
  if (s < 60) return '刚刚'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} 分钟前`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} 天前`
  return new Date(ms).toLocaleDateString('zh-CN')
}

export function timeUntil(ms: number) {
  const s = Math.round((ms - Date.now()) / 1000)
  if (s <= 60) return '马上'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} 分钟后`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} 小时后`
  return `${Math.round(h / 24)} 天后`
}

/** 分 → 「1.5」这样的 LDC 数字 */
export function ldc(cents: number | null | undefined) {
  return String(Number(((cents ?? 0) / 100).toFixed(2)))
}

/** 「1.5」→ 150；不合法返回 null */
export function parseLdc(s: string) {
  const t = s.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}

export const PAYOUT_STATUS: Record<PayoutStatus, string> = {
  pending: '待发放',
  held: '有反馈，暂扣',
  sending: '发送中',
  sent: '已到账',
  failed: '发送失败',
  canceled: '已取消',
}
