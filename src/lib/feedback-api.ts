import { post, request, type Page, type Paged } from '@/lib/api'

export type FeedbackKind = 'bug' | 'suggestion'
export type FeedbackStatus = 'open' | 'resolved' | 'all'
export type Feedback = {
  id: string
  username: string
  kind: FeedbackKind
  title: string
  content: string
  status: 'open' | 'resolved'
  created_at: number
  resolved_at: number | null
}

export const feedbackApi = {
  submit: (body: { kind: FeedbackKind; title: string; content: string }) => post<{ id: string }>('/feedback', body),
  list: (status: FeedbackStatus, page: Page) => request<{ feedback: Feedback[] } & Paged>(`/admin/feedback?status=${status}&limit=${page.limit}&offset=${page.offset}`),
  resolve: (id: string) => post<{ ok: true }>(`/admin/feedback/${encodeURIComponent(id)}/resolve`),
}
