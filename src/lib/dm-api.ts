// 论坛私信通知的接口（后端在 worker/dm.ts）
import { post, request } from '@/lib/api'

export type DmCategory = { key: string; label: string; hint: string }
export type DmChannel = 'auto' | 'forum' | 'mapp'

export type DmSettings = {
  enabled: boolean
  types: Record<string, boolean>
  categories: DmCategory[]
  /** 至少有一条渠道能发：通知号连上了，或者你还有微应用通知次数 */
  ready: boolean
  /** 网站已经连上通知号，而且你是 LINUX DO 账号 */
  forum_ready: boolean
  /** 还剩几次微应用通知（每次发一条） */
  mapp_permits: number
  mapp_until: number | null
  channel: DmChannel
  bot: string | null
  forum: string
  topic_url: string | null
  last_sent_at: number | null
  problem: string | null
}

export type DmAdminStatus = {
  connected: boolean
  bot: string | null
  forum: string
  site: string
  backoff_until: number | null
  last_error: string | null
  pending: number
  sent_24h: number
  new_threads_24h: number
  failed_24h: number
  opted_out: number
  mapp_sent_24h: number
  mapp_users: number
  limits: Record<string, number>
}

export const dmApi = {
  get: () => request<DmSettings>('/my/dm'),
  save: (body: { enabled?: boolean; types?: Record<string, boolean>; channel?: DmChannel }) =>
    post<{ enabled: boolean; types: Record<string, boolean>; channel: DmChannel }>('/my/dm', body),
  admin: {
    status: () => request<DmAdminStatus>('/admin/dm'),
    connect: () => post<{ url: string; expires_at: number }>('/admin/dm/connect'),
    finish: (payload: string) => post<{ ok: boolean; bot: string | null; check: string | null }>('/admin/dm/connect/finish', { payload }),
    disconnect: () => post<{ ok: boolean }>('/admin/dm/connect', undefined, 'DELETE'),
    check: () => post<{ ok: boolean; username?: string; error?: string }>('/admin/dm/check'),
    message: (text: string, username?: string) =>
      post<{ ok: boolean; to: string; queued: boolean; reason: string | null; error: string | null }>('/admin/dm/message', { text, username }),
    run: () => post<{ sent: number; skipped: number; waiting: number; reason?: string }>('/admin/dm/run'),
  },
}
