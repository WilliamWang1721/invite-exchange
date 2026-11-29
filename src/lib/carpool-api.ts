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

export type PaymentInstallment = {
  index: number
  due_date: string
  amount: string
  currency: string
  url: string
  memo: string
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
  min_driver_trust_level?: number
  apply_deposit_cents?: number
  can_drive?: boolean
  default_currency: string
  platform_penalty_cents?: number
  low_credit_bond_cents?: number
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
  driver_username: string | null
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
  payment_plan_type?: string
  installment_count?: number
  payment_schedule?: PaymentInstallment[]
  require_approval?: boolean
  apply_deposit_cents?: number
  contact_info?: string | null
  period_start: string
  period_end: string
  subscription_cycle: string
  delivery_method: string
  departed_at: number | null
  departure_block_hash: string | null
  agreement_version?: number
  delivery_note?: string
  delivered_at?: number | null
  completed_at?: number | null
  driver_bond_cents?: number
  driver_bond_status?: string
  platform_penalty_cents?: number
  low_credit_bond_cents?: number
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
  needs_reconsent?: number
  delivery_confirmed_at?: number | null
  redpacket_submitted?: boolean
  redpacket_passcode?: string | null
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
  event_type: 'ride_created' | 'agreement_amended' | 'member_joined' | 'member_reconsented' | 'member_left' | 'member_kicked' | 'ride_cancelled' | 'ride_departed' | 'ride_delivered' | 'ride_completed' | 'redpacket_confirmed'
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

export type CarpoolReview = {
  id: string
  ride_id: string
  reviewer_id: number
  target_user_id: number
  role: 'rider_to_driver' | 'driver_to_rider'
  rating: number
  tags: string | string[]
  comment: string
  created_at: number
  reviewer_username?: string
  target_username?: string
  ride_title?: string | null
}

export type UserCarpoolReviewSummary = {
  username: string
  total: number
  avg_rating: number | null
  positive_rate: number | null
  as_driver_count: number
  as_driver_avg: number | null
  as_rider_count: number
  as_rider_avg: number | null
  reviews: (CarpoolReview & { tags: string[] })[]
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
    }>('/carpool/products'),

  requestProduct: (body: { name: string; description?: string; suggested_params?: string }) =>
    request<{ ok: boolean; id: string }>('/carpool/product-requests', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  rides: (params?: { product_id?: string; status?: string }) => {
    const qs = new URLSearchParams()
    if (params?.product_id) qs.set('product_id', params.product_id)
    if (params?.status) qs.set('status', params.status)
    const q = qs.toString()
    return request<{ rides: CarpoolRideSummary[]; user_trust_score: number }>(
      `/carpool/rides${q ? `?${q}` : ''}`,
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
      pending_applicants: CarpoolMember[]
      is_pending_applicant: boolean
      reviews: CarpoolReview[]
      pending_reconsent_count: number
      my_needs_reconsent: boolean
      my_delivery_confirmed: boolean
      chain_blocks: ChainBlock[]
      chain_verified: ChainVerifyResult
      is_driver: boolean
      is_member: boolean
      can_free_pick: boolean
      user_trust_score: number
    }>(`/carpool/rides/${encodeURIComponent(id)}`),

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
    payment_plan_type?: string
    installment_count?: number
    contact_info?: string
    require_approval?: boolean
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
    }>('/carpool/rides', { method: 'POST', body: JSON.stringify(body) }),

  amendAgreement: (rideId: string, agreement_text: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/agreement`, {
      method: 'PATCH',
      body: JSON.stringify({ agreement_text }),
    }),

  matchRide: (product_id: string) =>
    request<{ match_token: string; matched: CarpoolRideSummary }>('/carpool/match', {
      method: 'POST',
      body: JSON.stringify({ product_id }),
    }),

  joinRide: (
    rideId: string,
    body: { agreed: boolean; match_mode: 'random' | 'manual'; match_token?: string; contact_note?: string },
  ) =>
    request<{
      ok: boolean
      pending_approval?: boolean
      apply_deposit_cents?: number
      message?: string
      seat_no?: number
      departed: boolean
      contact_info: string
      payment_link: string
      payment_target: string
      price_per_seat: string
      price_currency: string
      payment_method: string
      join_block: ChainBlock
      departure_block: ChainBlock | null
    }>(`/carpool/rides/${encodeURIComponent(rideId)}/join`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  departRide: (rideId: string) =>
    request<{ ok: boolean; departure_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/depart`, {
      method: 'POST',
    }),

  submitPayment: (rideId: string, body: { payment_ref: string; amount?: string }) =>
    request<{ ok: boolean }>(`/carpool/rides/${encodeURIComponent(rideId)}/pay`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  confirmPayment: (rideId: string, member_id: string) =>
    request<{ ok: boolean }>(`/carpool/rides/${encodeURIComponent(rideId)}/confirm-payment`, {
      method: 'POST',
      body: JSON.stringify({ member_id }),
    }),

  my: () =>
    request<{
      driven: CarpoolRideSummary[]
      joined: (CarpoolRideSummary & { seat_no: number; payment_status: string; payment_ref: string | null })[]
      requests: CarpoolProductRequest[]
    }>('/carpool/my'),

  reconsent: (rideId: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/reconsent`, {
      method: 'POST',
    }),

  leaveRide: (
    rideId: string,
    body: { driver_penalty_cents: number; penalty_note?: string; agreed_penalty: boolean },
  ) =>
    request<{
      ok?: boolean
      payment_required?: boolean
      pay_url?: string
      order_id?: string
      platform_penalty_cents?: number
      message?: string
      chain_block?: ChainBlock
    }>(`/carpool/rides/${encodeURIComponent(rideId)}/leave`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  kickMember: (rideId: string, member_id: string, reason?: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/kick`, {
      method: 'POST',
      body: JSON.stringify({ member_id, reason }),
    }),

  cancelRide: (rideId: string, reason?: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  deliverRide: (rideId: string, delivery_note: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/deliver`, {
      method: 'POST',
      body: JSON.stringify({ delivery_note }),
    }),

  confirmDelivery: (rideId: string) =>
    request<{ ok: boolean }>(`/carpool/rides/${encodeURIComponent(rideId)}/confirm-delivery`, {
      method: 'POST',
    }),

  completeRide: (rideId: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/complete`, {
      method: 'POST',
    }),

  submitReview: (
    rideId: string,
    body: { target_user_id: number; rating: number; tags?: string[]; comment?: string },
  ) =>
    request<{ ok: boolean }>(`/carpool/rides/${encodeURIComponent(rideId)}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  userReviews: (username: string) =>
    request<UserCarpoolReviewSummary>(`/carpool/reviews/${encodeURIComponent(username)}`),

  sendMessage: (rideId: string, body: { recipient_id?: number; content: string }) =>
    request<{ ok: boolean }>(`/carpool/rides/${encodeURIComponent(rideId)}/message`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createLdcOrder: (body: { ride_id: string; kind: 'driver_fee' | 'rider_fee' | 'driver_bond' }) =>
    request<{ ok: boolean; order_id?: string; pay_url?: string; paid?: boolean; already_free?: boolean }>(
      '/carpool/ldc-orders',
      { method: 'POST', body: JSON.stringify(body) },
    ),

  reviewApplicant: (rideId: string, body: { member_id: string; action: 'approve' | 'reject'; note?: string }) =>
    request<{ ok: boolean; status: string; seat_no?: number }>(
      `/carpool/rides/${encodeURIComponent(rideId)}/review-applicant`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  submitRedpacket: (rideId: string, passcode: string) =>
    request<{ ok: boolean }>(`/carpool/rides/${encodeURIComponent(rideId)}/redpacket`, {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  confirmRedpacket: (rideId: string, member_id: string) =>
    request<{ ok: boolean; chain_block: ChainBlock }>(`/carpool/rides/${encodeURIComponent(rideId)}/confirm-redpacket`, {
      method: 'POST',
      body: JSON.stringify({ member_id }),
    }),

  verifyPayment: (rideId: string) =>
    request<{ ok: boolean; status: string; message: string }>(
      `/carpool/rides/${encodeURIComponent(rideId)}/verify-payment`,
      { method: 'POST' },
    ),

  reportDispute: (rideId: string, body: { reason: string; details?: string }) =>
    request<{ ok: boolean; ticket_id: string; evidence: import('./carpool-evidence-pdf').CarpoolEvidencePackage }>(
      `/carpool/rides/${encodeURIComponent(rideId)}/dispute`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  getEvidence: (rideId: string) =>
    request<{ evidence: import('./carpool-evidence-pdf').CarpoolEvidencePackage }>(
      `/carpool/rides/${encodeURIComponent(rideId)}/evidence`,
    ),

  verifyChain: (rideId?: string) =>
    request<ChainVerifyResult>(`/carpool/chain/verify${rideId ? `?ride_id=${encodeURIComponent(rideId)}` : ''}`),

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
      }>('/admin/carpool/products'),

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
      platform_penalty_cents?: number
      low_credit_bond_cents?: number
      min_driver_trust_level?: number
      apply_deposit_cents?: number
    }) =>
      request<{ ok: boolean; id: string }>('/admin/carpool/products', {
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
        platform_penalty_cents: number
        low_credit_bond_cents: number
        min_driver_trust_level: number
        apply_deposit_cents: number
        active: boolean
      }>,
    ) =>
      request<{ ok: boolean }>(`/admin/carpool/products/${encodeURIComponent(id)}`, {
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
      request<{ ok: boolean }>(`/admin/carpool/requests/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  },
}
