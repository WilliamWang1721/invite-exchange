// Exchange Trust 信用机制的前端接口（后端在 worker/trust.ts）
import { ApiError, pageQs, type Page, type Paged } from '@/lib/api'
import { MAPP, mappRequest } from '@/lib/mapp'

export type TrustLevelInfo = {
  level: number
  name: string
  min: number
  max: number
  can_share: boolean
  can_claim: boolean
  limit_pct: number
  reward_pct: number
  deposit_pct: number
  can_moderate: boolean
}

export type TrustReport = {
  score: number
  level: number
  name: string
  breakdown: { community: number; shares: number; relays: number; fakes: number; cap: number; stake: number; adjust: number }
  details: {
    trust_level: number
    good_shares: number
    admin_fakes: number
    self_returns: number
    relays: { prompt: number; ok: number; slow: number; late: number; overdue: number; pending: number }
    stake_cents: number
    adjust_note: string | null
    capped: boolean
  }
  computed_at: number
}

export type StakeStatus = 'pending' | 'paid' | 'refunding' | 'refunded' | 'refund_failed' | 'forfeited'

export const STAKE_STATUS: Record<StakeStatus, string> = {
  pending: '待付款',
  paid: '生效中',
  refunding: '退回中',
  refunded: '已退回',
  refund_failed: '退回失败',
  forfeited: '已没收',
}

export type Stake = {
  id: string
  amount_cents: number
  status: StakeStatus
  error: string | null
  created_at: number
  paid_at: number | null
  release_at: number | null
  refunded_at: number | null
}

export type AdminStake = Stake & {
  user_id: number
  trade_no: string | null
  attempts: number
  closed_at?: number | null
  username: string
  avatar_url: string | null
}

export type MyTrust = {
  trust: TrustReport
  effects: TrustLevelInfo
  enforced: boolean
  levels: TrustLevelInfo[]
  stake_tiers: { cents: number; points: number }[]
  stake_period_days: number
  stakes: Stake[]
  ldc_configured: boolean
}

export type ReviewReport = {
  id: string
  reason: string | null
  self_return: number
  created_at: number
  product: string
  mode: 'single' | 'multi'
  used: number
  reports_on_code: number
  fake_votes: number
  ok_votes: number
  my_opinion: 'fake' | 'ok' | null
}

export type AdminTrustUser = {
  id: number
  username: string
  avatar_url: string | null
  trust_level: number
  xt_score: number | null
  xt_level: number | null
  xt_at: number | null
  xt_adjust: number
  xt_note: string | null
  stake_cents: number
}

export type AdminReview = {
  report_id: string
  opinion: 'fake' | 'ok'
  note: string | null
  created_at: number
  username: string
  avatar_url: string | null
  product: string
  reason: string | null
  report_status: 'open' | 'confirmed' | 'dismissed'
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (MAPP) {
    const r = await mappRequest(path, init)
    const d = (r.body ?? {}) as { error?: string; message?: string }
    if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, d.error ?? 'unknown', d.message ?? '请求失败，稍后再试')
    return r.body as T
  }
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'unknown', data.message ?? '请求失败，稍后再试')
  return data as T
}

const send = <T>(path: string, body?: unknown, method = 'POST') =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })

export const trustApi = {
  me: () => request<MyTrust>('/trust/me'),
  stake: (amount_cents: number) => send<{ url: string; id: string; amount_cents: number }>('/trust/stakes', { amount_cents }),
  reviews: () => request<{ reports: ReviewReport[] }>('/trust/reviews'),
  review: (id: string, opinion: 'fake' | 'ok', note: string) => send<{ ok: true }>(`/trust/reviews/${id}`, { opinion, note }),
  admin: {
    settings: () => request<{ enforce: boolean; levels: TrustLevelInfo[]; ldc_configured: boolean }>('/admin/trust/settings'),
    setEnforce: (enforce: boolean) => send<{ enforce: boolean }>('/admin/trust/settings', { enforce }, 'PUT'),
    users: (q = '', sort: 'low' | 'high' = 'low', page?: Page) =>
      request<{ users: AdminTrustUser[] } & Paged>(`/admin/trust/users?q=${encodeURIComponent(q)}&sort=${sort}${pageQs(page)}`),
    user: (id: number) => request<{ trust: TrustReport; stakes: Stake[] }>(`/admin/trust/users/${id}`),
    adjust: (id: number, adjust: number, note: string) =>
      send<{ trust: TrustReport }>(`/admin/trust/users/${id}`, { adjust, note }, 'PUT'),
    recompute: () => send<{ recomputed: number; left: number }>('/admin/trust/recompute'),
    stakes: (status = 'all', page?: Page) =>
      request<{ stakes: AdminStake[] } & Paged>(`/admin/trust/stakes?status=${status}${pageQs(page)}`),
    refundStake: (id: string) => send<{ ok: true }>(`/admin/trust/stakes/${id}/refund`),
    forfeitStake: (id: string) => send<{ ok: true }>(`/admin/trust/stakes/${id}/forfeit`),
    closeStake: (id: string) => send<{ ok: true }>(`/admin/trust/stakes/${id}/close`),
    run: () => send<{ refunded: number; failed: number; held: number; recomputed: number }>('/admin/trust/run'),
    reviews: (page?: Page) =>
      request<{ reviews: AdminReview[] } & Paged>(`/admin/trust/reviews?${pageQs(page).slice(1)}`),
    // 补认付了钱、但回调没被认下的押金单（接力押金和信用押金）；dry_run 只列出不改
    reconcile: (dry_run = false) =>
      send<{
        checked: number
        settled: number
        users: number
        paid_cents: number
        found: { kind: 'deposit' | 'stake'; id: string; username: string; product: string | null; ordered_cents: number; paid_cents: number; mismatch: boolean; created_at: number }[]
      }>('/admin/deposits/reconcile', { dry_run }),
  },
}

export const BREAKDOWN_LABELS: { key: keyof TrustReport['breakdown']; label: string }[] = [
  { key: 'community', label: '社区信用（LinuxDO 等级）' },
  { key: 'shares', label: '分享的码被正常领走' },
  { key: 'relays', label: '接力补码' },
  { key: 'fakes', label: '假码和退还' },
  { key: 'cap', label: '执行信用封顶（+25 / -60）' },
  { key: 'stake', label: '信用押金' },
  { key: 'adjust', label: '管理员调整' },
]

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n))

// 一个等级能做什么、受什么限制
export function levelPerks(l: TrustLevelInfo) {
  const out: string[] = []
  if (!l.can_share) out.push('不能分享')
  if (!l.can_claim) out.push('不能领取')
  if (l.can_share && l.limit_pct < 100) out.push(`每天能分享、能领的数量 ${l.limit_pct}%`)
  if (l.reward_pct < 100) out.push(l.reward_pct === 0 ? '贡献奖励全扣' : `贡献奖励 ${l.reward_pct}%`)
  if (l.deposit_pct === 0) out.push('免接力押金')
  else if (l.deposit_pct < 100) out.push(`接力押金 ${l.deposit_pct}%`)
  if (l.can_moderate) out.push('可以参与协管')
  if (!out.length) out.push('没有限制')
  return out
}
