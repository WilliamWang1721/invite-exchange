// DO Exchange 拼车与协议区块链存证前端 API 封装
import { request } from './api'

export type CarpoolParamField = {
  key: string
  label: string
  type: 'text' | 'date' | 'select' | 'number'
  required?: boolean
  options?: string[]
  placeholder?: string
}

export type AgreementDiffLine = {
  type: 'equal' | 'add' | 'remove'
  text: string
}

export type DriverCreditEvaluation = {
  score: number
  grade: 'S' | 'A' | 'B' | 'C' | 'D'
  riskLevel: 'low' | 'medium' | 'high'
  recommendation: string
  summary: string
  driverReminders: string[]
}

export type CarpoolProduct = {
  id: string
  key: string
  name: string
  description: string
  category: string
  driver_fee_cents: number
  rider_fee_cents: number
  standard_agreement: string
  param_schema: CarpoolParamField[]
  min_trust_pick: number
  default_currency: string
  active: boolean
  open_rides?: number
  can_free_pick?: boolean
  created_at: number
}

export type CarpoolRideSummary = {
  id: string
  product_id: string
  product_name: string
  driver_id: number
  driver_username: string
  driver_avatar: string | null
  driver_trust_level: number
  title: string
  total_seats: number
  occupied_seats: number
  remaining_seats: number
  status: 'open' | 'full' | 'departed' | 'completed' | 'cancelled'
  custom_params: Record<string, string>
  agreement_modified: boolean
  agreement_diff_summary?: { added: number; removed: number }
  agreement_diff?: AgreementDiffLine[]
  agreement_text?: string
  standard_agreement_snapshot?: string
  driver_fee_cents: number
  rider_fee_cents: number
  price_per_seat: string
  price_currency: string
  payment_method: string
  payment_target?: string | null
  payment_link?: string | null
  contact_info?: string | null
  period_start: string
  period_end: string
  subscription_cycle: string
  delivery_method: string
  departed_at: number | null
  departure_block_hash: string | null
  created_at: number
  driver_credit: DriverCreditEvaluation
  is_participant?: boolean
  can_free_pick?: boolean
  min_trust_pick?: number
}

export type CarpoolMember = {
  id: string
  ride_id: string
  user_id: number
  seat_no: number
  match_mode: 'random' | 'manual'
  status: string
  agreed_at: number
  agreed_agreement_hash: string
  rider_fee_cents: number
  payment_status: 'unpaid' | 'submitted' | 'confirmed'
  payment_ref: string | null
  payment_amount: string | null
  contact_note: string
  joined_at: number
  username: string
  avatar_url: string | null
  trust_level: number
}

export type ChainBlock = {
  block_index: number
  block_hash: string
  prev_hash: string
  timestamp: number
  event_type: 'ride_created' | 'agreement_amended' | 'member_joined' | 'ride_departed'
  ride_id: string
  product_id: string
  actor_id: number
  payload_json: string
  payload_hash: string
  signature_hmac: string
}

export type ChainVerifyResult = {
  valid: boolean
  checked: number
  latest_hash: string | null
  broken_at?: number
  reason?: string
  scope?: 'ride' | 'global'
  blocks?: ChainBlock[]
}

export type CarpoolProductRequest = {
  id: string
  user_id: number
  username?: string
  avatar_url?: string | null
  name: string
  key: string
  description: string
  suggested_params: string
  status: 'pending' | 'approved' | 'rejected'
  admin_note: string | null
  created_at: number
  reviewed_at: number | null
}

export const carpoolApi = {
  products: () =>
    request<{
      products: CarpoolProduct[]
      user_trust_score: number
      my_driver_credit: DriverCreditEvaluation | null
    }>('/api/carpool/products'),

  requestProduct: (body: { name: string; description?: string; suggested_params?: string }) =>
    request<{ ok: boolean; id: string }>('/api/carpool/product-requests', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  rides: (params?: { product_id?: string; status?: string }) => {
    const qs = new URLSearchParams()
    if (params?.product_id) qs.set('product_id', params.product_id)
    if (params?.status) qs.set('status', params.status)
    const q = qs.toString()
    return request<{ rides: CarpoolRideSummary[]; user_trust_score: number }>(
      `/api/carpool/rides${q ? `?${q}` : ''}`,
    )
  },

  rideDetail: (id: string) =>
    request<{
      ride: CarpoolRideSummary & {
        param_schema: CarpoolParamField[]
        agreement_diff: AgreementDiffLine[]
        agreement_text: string
        standard_agreement_snapshot: string
      }
      driver_credit: DriverCreditEvaluation
      members: CarpoolMember[]
      chain_blocks: ChainBlock[]
      chain_verified: ChainVerifyResult
      is_driver: boolean
      is_member: boolean
      can_free_pick: boolean
      user_trust_score: number
    }>(`/api/carpool/rides/${encodeURIComponent(id)}`),

  createRide: (body: {
    product_id: string
    title?: string
    total_seats: number
    agreed_standard: boolean
    agreement_text?: string
    custom_params: Record<string, string>
    price_per_seat: string
    price_currency: string
    payment_method: string
    payment_target: string
    contact_info: string
    period_start?: string
    period_end?: string
    subscription_cycle?: string
    delivery_method?: string
  }) =>
    request<{
      ok: boolean
      ride_id: string
      payment_link: { url: string; methodLabel: string; currency: string; amount: string; target: string; orderMemo: string }
      driver_credit: DriverCreditEvaluation
      chain_block: ChainBlock
    }>('/api/carpool/rides', { method: 'POST', body: JSON.stringify(body) }),

  amendAgreement: (rideId: string, agreement_text: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/api/carpool/rides/${encodeURIComponent(rideId)}/agreement`, {
      method: 'PATCH',
      body: JSON.stringify({ agreement_text }),
    }),

  matchRide: (product_id: string) =>
    request<{ match_token: string; matched: CarpoolRideSummary }>('/api/carpool/match', {
      method: 'POST',
      body: JSON.stringify({ product_id }),
    }),

  joinRide: (
    rideId: string,
    body: { agreed: boolean; match_mode: 'random' | 'manual'; match_token?: string; contact_note?: string },
  ) =>
    request<{
      ok: boolean
      seat_no: number
      departed: boolean
      contact_info: string
      payment_link: string
      payment_target: string
      price_per_seat: string
      price_currency: string
      payment_method: string
      join_block: ChainBlock
      departure_block: ChainBlock | null
    }>(`/api/carpool/rides/${encodeURIComponent(rideId)}/join`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  departRide: (rideId: string) =>
    request<{ ok: boolean; departure_block: ChainBlock }>(`/api/carpool/rides/${encodeURIComponent(rideId)}/depart`, {
      method: 'POST',
    }),

  submitPayment: (rideId: string, body: { payment_ref: string; amount?: string }) =>
    request<{ ok: boolean }>(`/api/carpool/rides/${encodeURIComponent(rideId)}/pay`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  confirmPayment: (rideId: string, member_id: string) =>
    request<{ ok: boolean }>(`/api/carpool/rides/${encodeURIComponent(rideId)}/confirm-payment`, {
      method: 'POST',
      body: JSON.stringify({ member_id }),
    }),

  my: () =>
    request<{
      driven: CarpoolRideSummary[]
      joined: (CarpoolRideSummary & { seat_no: number; payment_status: string; payment_ref: string | null })[]
      requests: CarpoolProductRequest[]
    }>('/api/carpool/my'),

  verifyChain: (rideId?: string) =>
    request<ChainVerifyResult>(`/api/carpool/chain/verify${rideId ? `?ride_id=${encodeURIComponent(rideId)}` : ''}`),

  admin: {
    list: () =>
      request<{
        products: CarpoolProduct[]
        requests: CarpoolProductRequest[]
        rides: {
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
      }>('/api/admin/carpool/products'),

    createProduct: (body: {
      name: string
      description?: string
      category?: string
      driver_fee_cents: number
      rider_fee_cents: number
      standard_agreement: string
      param_schema: CarpoolParamField[]
      min_trust_pick: number
      default_currency?: string
    }) =>
      request<{ ok: boolean; id: string }>('/api/admin/carpool/products', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    updateProduct: (
      id: string,
      body: Partial<{
        name: string
        description: string
        category: string
        driver_fee_cents: number
        rider_fee_cents: number
        standard_agreement: string
        param_schema: CarpoolParamField[]
        min_trust_pick: number
        default_currency: string
        active: boolean
      }>,
    ) =>
      request<{ ok: boolean }>(`/api/admin/carpool/products/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),

    reviewRequest: (
      id: string,
      body: {
        action: 'approve' | 'reject'
        admin_note?: string
        driver_fee_cents?: number
        rider_fee_cents?: number
        standard_agreement?: string
        param_schema?: CarpoolParamField[]
      },
    ) =>
      request<{ ok: boolean }>(`/api/admin/carpool/requests/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  },
}
