// 站内搜索的接口（后端在 worker/search.ts）
import { request } from '@/lib/api'

export type SearchKind = 'product' | 'user' | 'code' | 'claim' | 'request' | 'report' | 'deposit' | 'payout' | 'tip'
export type SearchFilter = 'all' | 'mine' | SearchKind

export type SearchResult = {
  kind: SearchKind
  ref: string
  /** 标题和摘要里 \u0002…\u0003 之间是命中的词 */
  title: string
  snippet: string | null
  meta: string
  at: number | null
  product_key: string | null
  /** 是不是我自己的记录 */
  mine: boolean
}

export type SearchResponse = {
  q: string
  kind: SearchFilter
  page: number
  page_size: number
  has_more: boolean
  results: SearchResult[]
  took_ms: number
}

export type SearchDetail = { kind: SearchKind; ref: string; label: string; fields: { label: string; value: string }[] }

export const KIND_LABEL: Record<SearchKind, string> = {
  product: '产品',
  user: '用户',
  code: '邀请码',
  claim: '领取记录',
  request: '产品申请',
  report: '反馈',
  deposit: '接力押金',
  payout: 'LDC 奖励',
  tip: '打赏',
}

export const searchApi = {
  search: (q: string, kind: SearchFilter, page: number, signal?: AbortSignal) =>
    request<SearchResponse>(`/search?${new URLSearchParams({ q, kind, page: String(page) })}`, { signal }),
  detail: (kind: SearchKind, ref: string) =>
    request<SearchDetail>(`/admin/search/${encodeURIComponent(kind)}/${encodeURIComponent(ref)}`),
}
