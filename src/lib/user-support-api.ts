import { request, type AdminUser, type Page, type Paged } from './api'
import type { TrustReport, TrustLevelInfo } from './trust-api'

export const RECORD_KINDS = {
  claims: '领取记录', codes: '分享记录', given: '送出记录', deposits: '接力押金', queue: '排队历史',
  reports: '无效反馈', payouts: '奖励记录', stakes: '信用押金', tips: '打赏记录',
  requests: '产品申请', feedback: '网站反馈', notices: '站内通知', reviews: '协管意见',
} as const
export type RecordKind = keyof typeof RECORD_KINDS
export type SupportRecord = { id: string; at: number } & Record<string, string | number | null>
export type UserOverview = {
  user: Pick<AdminUser, 'id' | 'username' | 'name' | 'avatar_url' | 'trust_level' | 'created_at' | 'last_login_at'> & {
    linuxdo_id: number; xt_adjust: number; xt_note: string | null; xt_adjusted_at: number | null;
    adjusted_by: string | null; show_on_leaderboard: number; accept_tips: number; passkeys: number; api_tokens: number
  }
  trust: TrustReport
  enforced: boolean
  effects: TrustLevelInfo
  summary: Record<RecordKind | 'awaiting_relay' | 'open_reports', number>
}

export const userSupportApi = {
  overview: (id: number) => request<UserOverview>(`/admin/users/${id}/overview`),
  records: (id: number, kind: RecordKind, page: Page) =>
    request<{ records: SupportRecord[] } & Paged>(`/admin/users/${id}/records?kind=${kind}&limit=${page.limit}&offset=${page.offset}`),
  chain: (id: number, claim: string, page: Page) =>
    request<{ records: SupportRecord[] } & Paged>(`/admin/users/${id}/chains/${encodeURIComponent(claim)}?limit=${page.limit}&offset=${page.offset}`),
}

export const RECORD_LABELS: Record<string, string> = {
  id: '记录编号', product: '产品', code: '邀请码', note: '备注', sharer: '分享者', recipient: '领取人 / 收款人',
  sender: '打赏人', status: '状态', kind: '类型', title: '标题', content: '内容', description: '说明',
  max_uses: '可用次数', used: '已用次数', invalid_at: '确认无效时间', thanked_at: '感谢时间', void_at: '作废时间',
  redeem_by: '兑换提醒截止', report_status: '反馈状态', deposit_id: '押金编号', deposit_status: '押金状态',
  claim_id: '领取编号', code_id: '码编号', relay_code_id: '放回码编号', relay_code: '放回的邀请码',
  relayed_at: '放回时间', relay_code_status: '放回码状态', previous_claim: '上游领取编号', next_claims: '下游领取编号',
  amount_cents: '金额（LDC）', trade_no: 'LDC 单号', forward_trade_no: '转交单号', queued: '是否排队',
  queue_misses: '超时未领次数', chain_broken_at: '断链时间', paid_at: '付款时间', refund_due_at: '预计退款时间',
  refunded_at: '退款时间', error: '失败原因', expires_at: '过期时间', reporter: '反馈人', reason: '原因',
  self_return: '是否自己退还', resolved_at: '处理时间', resolved_by: '处理人', due_at: '预计发放时间',
  sent_at: '发放时间', release_at: '信用押金到期', target: '打赏对象', forwarded_at: '转交时间',
  admin_note: '管理员备注', read_at: '已读时间', opinion: '协管意见',
}

const STATUS: Record<string, string> = {
  available: '可领取', claimed: '已领走', withdrawn: '已撤回', pending: '待处理 / 待付款', paid: '已付款',
  used: '已使用，等待接力', refund_due: '待退款', refunding: '退款中', refunded: '已退款',
  refund_failed: '退款失败', forfeited: '已没收', offered: '等候领取', expired: '已过期', canceled: '已取消',
  open: '待处理', confirmed: '确认无效', dismissed: '已驳回', held: '有反馈，暂扣', sending: '发放中',
  sent: '已发放', failed: '发放失败', forwarding: '转交中', forwarded: '已转交', forward_failed: '转交失败',
  approved: '已通过', rejected: '已拒绝', resolved: '已处理', bug: '错误报告', suggestion: '问题建议',
  fake: '认为无效', ok: '认为有效', share: '贡献奖励', claim: '领取奖励', sharer: '分享者', platform: '服务商',
  chains_dead: '接力链中断退款', idle: '押金闲置退款', ldc_notify_missed: '已补认付款', ldc_amount_mismatch: '付款金额待核对',
}

export function recordValue(key: string, value: string | number | null) {
  if (value === null || value === '') return '—'
  if (key.endsWith('_at') || ['redeem_by', 'expires_at'].includes(key)) return new Date(Number(value)).toLocaleString('zh-CN', { hour12: false })
  if (key === 'amount_cents') return String(Number(value) / 100)
  if (['queued', 'self_return'].includes(key)) return value ? '是' : '否'
  return ['status', 'kind', 'target', 'opinion', 'deposit_status', 'report_status', 'relay_code_status'].includes(key)
    ? STATUS[String(value)] ?? String(value) : String(value)
}
