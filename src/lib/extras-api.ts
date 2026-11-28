// 二次分享申诉、用户详情、管理员私信、网站反馈、更新日志与公告的前端 API 封装
import { request } from './api'

export type ReshareAppeal = {
  id: string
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
  created_at: number
  resolved_at: number | null
  username: string
  avatar_url: string | null
  resolved_by_username?: string | null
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
  }) => post<{ id: string }>('/appeals', body),
  myAppeals: () => request<{ appeals: ReshareAppeal[] }>('/my/appeals'),

  userProfile: (username: string) =>
    request<{ user: PublicUserProfile }>(`/users/${encodeURIComponent(username)}`),

  myMessages: (unreadOnly = false) =>
    request<{ messages: DirectMessage[] }>(`/my/messages${unreadOnly ? '?unread=1' : ''}`),
  markMessageRead: (id: string) => post<{ ok: true }>(`/my/messages/${id}/read`),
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

  admin: {
    appeals: (status: 'pending' | 'all' = 'pending') =>
      request<{ appeals: ReshareAppeal[] }>(`/admin/appeals?status=${status}`),
    approveAppeal: (id: string, admin_note?: string, notify_user = true) =>
      post<{ ok: true; code_id: string }>(`/admin/appeals/${id}/approve`, { admin_note, notify_user }),
    rejectAppeal: (id: string, admin_note?: string, notify_user = true) =>
      post<{ ok: true }>(`/admin/appeals/${id}/reject`, { admin_note, notify_user }),

    sendMessage: (username: string, content: string) =>
      post<{ id: string; username: string }>('/admin/messages', { username, content }),
    messages: (onlyReplies = true, status: 'open' | 'all' = 'open') =>
      request<{ messages: DirectMessage[] }>(
        `/admin/messages?only_replies=${onlyReplies ? '1' : '0'}&status=${status}`,
      ),
    handleMessageReply: (id: string, reply_content?: string) => post<{ ok: true }>(`/admin/messages/${id}/handle`, { reply_content }),

    feedback: (status: 'open' | 'all' = 'open') =>
      request<{ feedback: SiteFeedback[] }>(`/admin/feedback?status=${status}`),
    resolveFeedback: (id: string, body: { status?: 'resolved' | 'unresolved'; admin_note?: string; notify_user?: boolean }) =>
      post<{ ok: true; status: 'resolved' | 'unresolved'; notified: boolean }>(`/admin/feedback/${id}/resolve`, body),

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
    auditLogs: () => request<{ logs: AdminAuditLog[] }>('/admin/audit-logs'),
  },
}
