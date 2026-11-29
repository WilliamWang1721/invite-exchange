// 邀请码报告问题界面的疑难解答（产品级 QA + 全站通用 QA）前端 API 封装
import { request } from './api'

export type FaqItem = {
  id: string
  product_key: string | null
  product_name: string | null
  question: string
  answer: string
  sort_order: number
  active: number
  created_at: number
  updated_at: number
}

export const faqApi = {
  list: (product?: string) => {
    const qs = product ? `?product=${encodeURIComponent(product)}` : ''
    return request<{ product_key: string | null; product_faqs: FaqItem[]; site_faqs: FaqItem[] }>(`/api/faqs${qs}`)
  },

  admin: {
    list: () =>
      request<{ faqs: FaqItem[]; products: { key: string; name: string }[] }>('/api/admin/faqs'),

    create: (body: {
      product_key?: string | null
      product_name?: string | null
      question: string
      answer: string
      sort_order?: number
      active?: boolean
    }) =>
      request<{ faq: FaqItem }>('/api/admin/faqs', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    update: (
      id: string,
      body: Partial<{
        product_key: string | null
        product_name: string | null
        question: string
        answer: string
        sort_order: number
        active: boolean
      }>,
    ) =>
      request<{ ok: boolean }>(`/api/admin/faqs/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),

    remove: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/faqs/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
  },
}
