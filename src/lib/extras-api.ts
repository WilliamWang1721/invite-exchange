// 二次分享申诉、用户详情、管理员私信、网站反馈、更新日志与公告的前端 API 封装
import { request } from './api'

export type ReshareAppeal = {
  id: string
  category?: string
  deposit_id?: string | null
  amount_cents?: number | null
  product_key: string
  product: string
  mode?: 'single' | 'multi'
  code: string
  uses: number
  note?: string | null
  expires_at?: number | null
  reason: string
  status: 'pending' | 'approved' | 'rejected'
  admin_note: string | null
  in_progress_at?: number | null
  more_info_requested_at?: number | null
  notified_at?: number | null
  created_at: number
  resolved_at: number | null
  username?: string
  avatar_url?: string | null
  resolved_by_username?: string | null
}

export type PublicUserProfile = {
  username: string
  name: string | null
  avatar_url: string | null
  trust_level: number
  created_at: number
  shared_count: number
  claimed_count: number
  thanks_count: number
  linuxdo_url: string
}

export type DirectMessage = {
  id: string
  msg_type?: 'admin_dm' | 'system_notice' | 'order_event'
  content: string
  created_at: number
  read_at: number | null
  reply_content: string | null
  replied_at: number | null
  reply_handled_at?: number | null
  sender_username: string
  sender_avatar: string | null
  recipient_username?: string
  recipient_avatar?: string | null
  handled_by_username?: string | null
}

export type SiteFeedback = {
  id: string
  category: string
  content: string
  status: 'open' | 'resolved' | 'unresolved'
  admin_note: string | null
  in_progress_at?: number | null
  more_info_requested_at?: number | null
  notified_at?: number | null
  created_at: number
  resolved_at: number | null
  username: string
  avatar_url: string | null
  resolved_by_username?: string | null
}

export type ChangelogViews = {
  changelog_id: string
  total_users: number
  viewed_count: number
  unviewed_count: number
  viewed_users: { id: number; username: string; avatar_url: string | null; viewed_at: number }[]
  unviewed_users: { id: number; username: string; avatar_url: string | null; created_at: number }[]
}

export type ChangelogItem = {
  id: string
  version: string
  kind: 'changelog' | 'announcement'
  title: string
  content: string
  force_show: boolean | number
  active?: number
  source?: 'db' | 'code'
  created_at: number
  created_by_username?: string | null
}

export type LinuxdoDmResult = { sent: boolean; channel?: 'api_key' | 'mapp_permit'; reason?: string }

export type NotifySettings = {
  enabled: boolean
  webhook_url: string
  bark_url: string
  tg_bot_token: string
  tg_chat_id: string
  updated_at?: number | null
}

export type AdminAuditLog = {
  id: string
  method: string
  path: string
  action: string
  detail: string | null
  status_code: number
  created_at: number
  admin_username: string
  admin_avatar: string | null
}

export type ExchangeHalfDaySlot = {
  date: string
  half: 'AM' | 'PM'
  start_ms: number
  end_ms: number
  shares: number
  claims: number
  total: number
  active_users: number
}

export type ExchangeIdleGap = {
  start_date: string
  start_half: 'AM' | 'PM'
  end_date: string
  end_half: 'AM' | 'PM'
  half_days: number
}

export type PaidOrder = {
  id: string
  product_key: string
  product: string
  code_id?: string
  price_cents: number
  payment_info: string
  ldc_client_id?: string | null
  pay_url?: string | null
  buyer_note?: string | null
  status: 'pending_payment' | 'buyer_paid' | 'completed' | 'canceled' | 'disputed'
  expires_at: number
  paid_at?: number | null
  completed_at?: number | null
  created_at: number
  sharer_username?: string
  sharer_avatar?: string | null
  buyer_username?: string
  buyer_avatar?: string | null
  code?: string | null
}

export type AdminUserFull = {
  user: {
    id: number
    linuxdo_id: number
    username: string
    name: string | null
    avatar_url: string | null
    trust_level: number
    created_at: number
    last_login_at: number
    is_admin: boolean
    xt_score: number | null
    xt_adjust: number
    xt_note: string | null
    linuxdo_url: string
  }
  trust: {
    score: number
    level: string | number
    name: string
    breakdown?: Record<string, number>
  }
  deposits: {
    id: string
    product_key: string
    product: string
    amount_cents: number
    status: string
    trade_no: string | null
    claim_id: string | null
    queued: number
    relayed: number
    refund_due_at: number | null
    error: string | null
    attempts: number
    created_at: number
    paid_at: number | null
    refunded_at: number | null
    closed_at: number | null
  }[]
  stakes: {
    id: string
    amount_cents: number
    status: string
    trade_no: string | null
    release_at: number | null
    error: string | null
    created_at: number
    paid_at: number | null
    refunded_at: number | null
    closed_at: number | null
  }[]
  payouts: {
    id: string
    kind: string
    code_id: string
    product: string
    amount_cents: number
    status: string
    due_at: number
    trade_no: string | null
    error: string | null
    attempts: number
    created_at: number
    sent_at: number | null
  }[]
  codes: {
    id: string
    product_key: string
    product: string
    mode: string
    code: string | null
    note: string | null
    status: string
    created_at: number
    expires_at: number | null
    invalid_at: number | null
    max_uses: number
    used: number
  }[]
  claims: {
    id: string
    product_key: string
    product: string
    code: string
    sharer_username: string
    claimed_at: number
    thanked_at: number | null
    void_at: number | null
  }[]
  reports: {
    id: string
    code_id: string
    claim_id: string
    category: string | null
    reason: string | null
    status: string
    resolution: string | null
    self_return: number
    created_at: number
    resolved_at: number | null
    product: string
    code: string
    code_status: string
    reporter_username: string
    sharer_username: string
  }[]
  appeals: {
    id: string
    category: string
    product_key: string | null
    product: string | null
    reason: string
    status: string
    admin_note: string | null
    created_at: number
    resolved_at: number | null
  }[]
  tips: {
    id: string
    target: string
    amount_cents: number
    status: string
    error: string | null
    attempts: number
    created_at: number
    paid_at: number | null
    forwarded_at: number | null
    closed_at: number | null
    from_username: string
    to_username: string | null
    product: string | null
  }[]
  paid_orders: PaidOrder[]
}

export type ExchangeAnalytics = {
  days: number
  product_key: string | null
  tz_offset: number
  products: { key: string; name: string; active: number }[]
  slots: ExchangeHalfDaySlot[]
  gaps: ExchangeIdleGap[]
  summary: {
    total_shares: number
    total_claims: number
    total_exchanges: number
    unique_users: number
    active_half_days: number
    total_half_days: number
    active_ratio: number
    longest_idle_half_days: number
    last_exchange_at: number | null
  }
}

const post = <T,>(path: string, body?: unknown, method: 'POST' | 'PATCH' | 'DELETE' = 'POST') =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })

export const extrasApi = {
  submitAppeal: (body: {
    product_key: string
    code: string
    reason: string
    uses?: number
    note?: string
    expires_at?: number
    activated_at?: number
    category?: 'appeal' | 'takedown_appeal'
  }) => post<{ id: string }>('/appeals', body),
  myAppeals: () => request<{ appeals: ReshareAppeal[] }>('/my/appeals'),

  userProfile: (username: string) =>
    request<{ user: PublicUserProfile }>(`/users/${encodeURIComponent(username)}`),

  myMessages: (unreadOnly = false) =>
    request<{ messages: DirectMessage[] }>(`/my/messages${unreadOnly ? '?unread=1' : ''}`),
  unreadCount: () => request<{ unread_messages: number }>('/my/unread-count'),
  markMessageRead: (id: string) => post<{ ok: true }>(`/my/messages/${id}/read`),
  markAllMessagesRead: () => post<{ ok: true }>('/my/messages/read-all'),
  submitRelayBreakAppeal: (body: { deposit_id: string; reason: string }) => post<{ id: string }>('/relay-break-appeals', body),
  createPaidOrder: (productKey: string) =>
    post<{ order: PaidOrder; reused: boolean }>(`/products/${encodeURIComponent(productKey)}/paid-orders`),
  myPaidOrders: () => request<{ as_buyer: PaidOrder[]; as_sharer: PaidOrder[] }>('/my/paid-orders'),
  markPaidOrderPaid: (id: string, buyer_note?: string) => post<{ ok: true }>(`/paid-orders/${id}/mark-paid`, { buyer_note }),
  confirmPaidOrder: (id: string) => post<{ ok: true; claim_id: string }>(`/paid-orders/${id}/confirm`),
  cancelPaidOrder: (id: string) => post<{ ok: true }>(`/paid-orders/${id}/cancel`),
  disputePaidOrder: (id: string, reason?: string) => post<{ ok: true }>(`/paid-orders/${id}/dispute`, { reason }),
  replyMessage: (id: string, content: string) => post<{ ok: true }>(`/my/messages/${id}/reply`, { content }),

  submitFeedback: (body: { category?: string; content: string }) => post<{ id: string }>('/feedback', body),
  myFeedback: () => request<{ feedback: SiteFeedback[] }>('/my/feedback'),
  notifySettings: () => request<{ settings: NotifySettings }>('/my/notify-settings'),
  saveNotifySettings: (body: NotifySettings) =>
    request<{ ok: true }>('/my/notify-settings', { method: 'PUT', body: JSON.stringify(body) }),
  testNotifySettings: () =>
    post<{ ok: boolean; results: { channel: string; ok: boolean; error?: string }[] }>('/my/notify-settings/test'),

  changelogs: () =>
    request<{
      latest_version: string | null
      changelogs: ChangelogItem[]
      announcements: ChangelogItem[]
    }>('/changelogs'),
  markChangelogViewed: (id: string) => post<{ ok: true }>(`/changelogs/${encodeURIComponent(id)}/view`),

  admin: {
    appeals: (status: 'pending' | 'in_progress' | 'all' = 'pending', stage?: 'waiting') =>
      request<{ appeals: ReshareAppeal[] }>(`/admin/appeals?status=${status}${stage ? `&stage=${stage}` : ''}`),
    approveAppeal: (id: string, admin_note?: string, notify_user = true, send_linuxdo_dm = true) =>
      post<{ ok: true; code_id: string; linuxdo_dm?: LinuxdoDmResult }>(`/admin/appeals/${id}/approve`, { admin_note, notify_user, send_linuxdo_dm }),
    refundTerminateRelayAppeal: (id: string, admin_note?: string, notify_user = true) =>
      post<{ ok: true; deposit_id: string }>(`/admin/relay-break-appeals/${id}/refund-terminate`, { admin_note, notify_user }),
    rejectAppeal: (id: string, admin_note?: string, notify_user = true, send_linuxdo_dm = true) =>
      post<{ ok: true; linuxdo_dm?: LinuxdoDmResult }>(`/admin/appeals/${id}/reject`, { admin_note, notify_user, send_linuxdo_dm }),

    sendMessage: (
      username: string,
      content: string,
      send_linuxdo_dm = true,
      channels?: 'both' | 'site' | 'linuxdo',
      title?: string,
      issue?: { issue_type: 'report' | 'appeal' | 'feedback'; issue_id: string; issue_action: 'more_info' | 'notify' },
    ) =>
      post<{ id: string | null; username: string; channels?: string; linuxdo_dm?: LinuxdoDmResult }>('/admin/messages', {
        username,
        content,
        send_linuxdo_dm,
        channels,
        title,
        ...(issue ?? {}),
      }),
    messages: (onlyReplies = true, status: 'open' | 'all' = 'open') =>
      request<{ messages: DirectMessage[] }>(
        `/admin/messages?only_replies=${onlyReplies ? '1' : '0'}&status=${status}`,
      ),
    handleMessageReply: (id: string, reply_content?: string, send_linuxdo_dm = true) => post<{ ok: true; linuxdo_dm?: LinuxdoDmResult }>(`/admin/messages/${id}/handle`, { reply_content, send_linuxdo_dm }),

    feedback: (status: 'open' | 'in_progress' | 'all' = 'open', stage?: 'waiting') =>
      request<{ feedback: SiteFeedback[] }>(`/admin/feedback?status=${status}${stage ? `&stage=${stage}` : ''}`),
    resolveFeedback: (id: string, body: { status?: 'resolved' | 'unresolved'; admin_note?: string; notify_user?: boolean; send_linuxdo_dm?: boolean }) =>
      post<{ ok: true; status: 'resolved' | 'unresolved'; notified: boolean; linuxdo_dm?: LinuxdoDmResult }>(`/admin/feedback/${id}/resolve`, body),

    changelogs: () =>
      request<{ changelogs: ChangelogItem[]; builtin: ChangelogItem[] }>('/admin/changelogs'),
    createChangelog: (body: {
      version?: string
      kind: 'changelog' | 'announcement'
      title: string
      content: string
      force_show?: boolean
    }) => post<{ id: string; version: string; kind: string }>('/admin/changelogs', body),
    updateChangelog: (
      id: string,
      body: { version?: string; title?: string; content?: string; force_show?: boolean; active?: boolean },
    ) => post<{ ok: true }>(`/admin/changelogs/${id}`, body, 'PATCH'),
    deleteChangelog: (id: string) => post<{ ok: true }>(`/admin/changelogs/${id}`, undefined, 'DELETE'),
    changelogViews: (id: string) => request<ChangelogViews>(`/admin/changelogs/${encodeURIComponent(id)}/views`),
    replyPresets: () => request<{ presets: string[] }>('/admin/reply-presets'),
    saveReplyPresets: (presets: string[]) =>
      request<{ presets: string[] }>('/admin/reply-presets', { method: 'PUT', body: JSON.stringify({ presets }) }),
    userFull: (username: string) => request<AdminUserFull>(`/admin/users/${encodeURIComponent(username)}/full`),
    auditLogs: () => request<{ logs: AdminAuditLog[] }>('/admin/audit-logs'),
    exchangeAnalytics: (params: { days?: number; product_key?: string; tz_offset?: number } = {}) => {
      const q = new URLSearchParams()
      if (params.days) q.set('days', String(params.days))
      if (params.product_key) q.set('product_key', params.product_key)
      if (params.tz_offset !== undefined) q.set('tz_offset', String(params.tz_offset))
      const qs = q.toString()
      return request<ExchangeAnalytics>(`/admin/analytics/exchange${qs ? `?${qs}` : ''}`)
    },
  },
}
