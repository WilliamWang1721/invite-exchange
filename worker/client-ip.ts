// 访客 IP：用于未登录时按 IP 限流。
// 正式部署里请求先经过 Workers 前门再转给 oracle。前门转发时，Cloudflare 会把 cf-connecting-ip 换成前门自己的出口地址，
// 所以前门把访客真实 IP 放进 x-edge-client-ip 一起转过来。只有带 cf-worker 头（Cloudflare 给 Worker 发出的请求自动加上）
// 时才认这个头；Fail open 绕过前门时，请求直接到 oracle，照常用 cf-connecting-ip。
export const EDGE_CLIENT_IP = 'x-edge-client-ip'

type HeaderGetter = (name: string) => string | undefined | null

export function clientIp(get: HeaderGetter): string | null {
  const viaEdge = get('cf-worker') ? get(EDGE_CLIENT_IP)?.trim() : null
  const ip = viaEdge || get('cf-connecting-ip') || get('x-real-ip') || get('x-forwarded-for')?.split(',')[0]?.trim()
  return ip || null
}
