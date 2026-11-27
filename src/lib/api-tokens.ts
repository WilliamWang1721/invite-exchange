import { post, request, type Paged } from './api'

export type ApiToken = {
  id: number
  name: string
  prefix: string
  scope: 'read' | 'write'
  created_at: number
  expires_at: number | null
  last_used_at: number | null
  last_used_ip: string | null
}

export type ApiTokenLog = {
  id: number
  token_id: number
  token_name: string
  prefix: string
  method: string
  path: string
  status: number
  ip: string | null
  at: number
}

export const apiTokensApi = {
  list: () => request<{ tokens: ApiToken[]; max: number; rate_per_minute: number }>('/my/api-tokens'),
  create: (body: { name: string; scope: 'read' | 'write'; expires_days: number }) =>
    post<ApiToken & { token: string }>('/my/api-tokens', body),
  revoke: (id: number) => post<{ ok: true }>(`/my/api-tokens/${id}`, undefined, 'DELETE'),
  logs: (offset = 0) => request<{ logs: ApiTokenLog[] } & Paged>(`/my/api-tokens/logs?limit=20&offset=${offset}`),
}
