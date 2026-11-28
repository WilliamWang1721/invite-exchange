import { post, request, type Page, type Paged } from '@/lib/api'

export type AppealKind = 'relay' | 'deposit' | 'claim' | 'other'
export type AppealStatus = 'open' | 'approved' | 'rejected'
export const APPEAL_KIND_LABEL: Record<AppealKind, string> = {
  relay: '接力接不上 / 没地方放回码',
  deposit: '押金没退 / 被扣',
  claim: '领到的码有问题',
  other: '其他',
}
export const APPEAL_STATUS_LABEL: Record<AppealStatus | 'handling', string> = {
  open: '待处理',
  handling: '处理中',
  approved: '已通过',
  rejected: '未通过',
}

export type MyAppeal = {
  id: string
  kind: AppealKind
  deposit_id: string | null
  product: string | null
  amount_cents: number | null
  content: string
  status: AppealStatus
  resolution: string | null
  refunded: number
  image_count: number
  created_at: number
  handled_at: number | null
}

export type AdminAppeal = Omit<MyAppeal, 'status'> & {
  status: AppealStatus | 'handling'
  refund_error: string | null
  username: string
  linuxdo_id: number
  handled_by: string | null
  deposit_status: string | null
  trade_no: string | null
  claim_id: string | null
  paid_at: number | null
  refunded_at: number | null
  image_ids: string[]
}

export const appealsApi = {
  submit: (body: { kind: AppealKind; deposit_id?: string; content: string; images: string[] }) => post<{ id: string }>('/appeals', body),
  mine: () => request<{ appeals: MyAppeal[] }>('/appeals'),
  list: (status: 'open' | 'handled' | 'all', page: Page) =>
    request<{ appeals: AdminAppeal[] } & Paged>(`/admin/appeals?status=${status}&limit=${page.limit}&offset=${page.offset}`),
  imageUrl: (id: string, img: string) => `/api/admin/appeals/${encodeURIComponent(id)}/images/${encodeURIComponent(img)}`,
  resolve: (id: string, body: { action: 'approve' | 'reject'; resolution: string; refund: boolean }) =>
    post<{ ok: true; refunded: boolean }>(`/admin/appeals/${encodeURIComponent(id)}/resolve`, body),
}

/** 截图上传前在本机压缩：长边最多 1600 像素，转成 JPEG，压到 300 KB 以内 */
export async function compressImage(file: File, maxBytes = 300 * 1024): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('只能选图片')
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error('这张图打不开，换一张试试')
  let side = 1600
  for (let round = 0; round < 6; round++) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const q of [0.8, 0.65, 0.5]) {
      const url = canvas.toDataURL('image/jpeg', q)
      if (Math.floor(((url.length - url.indexOf(',') - 1) * 3) / 4) <= maxBytes) {
        bitmap.close()
        return url
      }
    }
    side = Math.round(side * 0.75)
  }
  bitmap.close()
  throw new Error('这张图太大了，压缩不下来，截小一点再试')
}
