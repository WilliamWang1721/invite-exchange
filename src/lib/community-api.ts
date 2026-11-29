// 新手引导、贡献排行榜、感谢打赏的接口（后端在 worker/community.ts）
import { post, request, type Page, type Paged } from '@/lib/api'

export type Prefs = { onboarded: boolean; show_on_leaderboard: boolean; accept_tips: boolean; tip_url: string | null; ldc_receive_target?: string | null }

export type BoardRange = 'all' | '30d'

export type BoardEntry = {
  rank: number
  username: string
  avatar_url: string | null
  /** 分享的码被别人领走的次数 */
  contributions: number
  /** 被领走过的码的个数 */
  codes: number
}

export type Board = {
  range: BoardRange
  entries: BoardEntry[]
  /** 没登录是 null */
  me: { show_on_leaderboard: boolean; contributions: number; rank: number | null } | null
}

export type TipTarget = 'sharer' | 'platform'

export type TipStatus = 'pending' | 'paid' | 'forwarding' | 'forwarded' | 'forward_failed'

export type AdminTip = {
  id: string
  target: TipTarget
  amount_cents: number
  status: TipStatus
  error: string | null
  attempts: number
  refunded_at?: number | null
  refund_error?: string | null
  closed_at?: number | null
  created_at: number
  paid_at: number | null
  forwarded_at: number | null
  forward_trade_no: string | null
  from_username: string
  from_avatar: string | null
  to_username: string | null
  to_avatar: string | null
  product: string | null
}

export type AdminTipSummary = {
  platform_cents: number
  platform_count: number
  forwarded_cents: number
  forwarded_count: number
  owed_cents: number
  failed_count: number
}

/** 打赏最少 1 LDC */
export const TIP_MIN = 1
export const TIP_MAX = 10000

export const communityApi = {
  prefs: () => request<Prefs>('/my/prefs'),
  setPrefs: (body: { onboarded?: true; show_on_leaderboard?: boolean; accept_tips?: boolean; tip_url?: string; ldc_receive_target?: string }) => post<Prefs>('/my/prefs', body),
  leaderboard: (range: BoardRange) => request<Board>(`/leaderboard?range=${range}`),
  tip: (body: { target: TipTarget; claim_id?: string; amount?: string }) =>
    post<{ url: string; id: string; direct?: boolean; amount_cents?: number }>('/tips', body),
  tipStatus: (id: string) =>
    request<{ tip: { id: string; target: TipTarget; amount_cents: number; status: TipStatus; to_username: string | null } }>(
      `/tips/${encodeURIComponent(id)}`,
    ),
  /** 统计（summary）只在第一页带 */
  adminTips: (page?: Page) =>
    request<{ summary?: AdminTipSummary; tips: AdminTip[]; configured: boolean } & Paged>(
      `/admin/tips${page ? `?limit=${page.limit}&offset=${page.offset}` : ''}`,
    ),
  adminRetryTip: (id: string) => post<{ status: TipStatus; error: string | null }>(`/admin/tips/${id}/retry`),
  adminCloseTip: (id: string) => post<{ ok: true }>(`/admin/tips/${id}/close`),
}
