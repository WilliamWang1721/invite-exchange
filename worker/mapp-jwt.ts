// LINUX DO 微应用的平台 JWT 验签（ES256 / P-256）。
// 规则照着官方 @discourse-mini-app/sdk/server 的 verifyPlatformRequest 写，只是用 WebCrypto，
// 这样 Cloudflare Workers 和 oracle 上的 Node 都能跑。验不过一律抛 MappAuthError，不区分原因。

export class MappAuthError extends Error {
  /** 哪一项没对上（只用于日志和排查，不含令牌内容） */
  reason: string
  constructor(reason = 'invalid') {
    super(`Invalid platform request: ${reason}`)
    this.reason = reason
  }
}

const bad = (reason = 'invalid'): never => {
  throw new MappAuthError(reason)
}

export type MappJwk = { kty: string; crv: string; alg?: string; use?: string; kid?: string; x: string; y: string; d?: string }

export type MappClaims = {
  iss: string
  aud: string
  sub: string
  app_id: string
  channel: 'production' | 'sandbox'
  version: string
  trust_level?: number
  scopes: string[]
  iat: number
  nbf: number
  exp: number
  jti: string
  htm: string
  htu: string
}

function b64urlBytes(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) bad()
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  let bin: string
  try {
    bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad)
  } catch {
    return bad()
  }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  // 不接受非规范编码（多余的位）
  const back = btoa(String.fromCharCode(...out)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  if (back !== s) bad()
  return out
}

function jsonPart(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(b64urlBytes(s)))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad()
  } catch (e) {
    if (e instanceof MappAuthError) throw e
    return bad()
  }
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('')

/** 检查社区 JWKS 里的公钥，导入成 WebCrypto 公钥，并算出 kid（SPKI DER 的 SHA-256） */
export async function importMappKey(jwk: MappJwk): Promise<{ key: CryptoKey; kid: string }> {
  if (
    !jwk ||
    jwk.kty !== 'EC' ||
    jwk.crv !== 'P-256' ||
    (jwk.alg !== undefined && jwk.alg !== 'ES256') ||
    (jwk.use !== undefined && jwk.use !== 'sig') ||
    typeof jwk.x !== 'string' ||
    typeof jwk.y !== 'string' ||
    Object.hasOwn(jwk, 'd')
  ) {
    throw new Error('社区 JWKS 里的公钥格式不对')
  }
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify'],
  )
  const spki = (await crypto.subtle.exportKey('spki', key)) as ArrayBuffer
  return { key, kid: hex(await crypto.subtle.digest('SHA-256', spki)) }
}

export type VerifyOptions = {
  authorization: string
  /** 按 kid 找公钥（找不到返回 null，可以在里面刷新一次 JWKS） */
  keyFor: (kid: string) => Promise<CryptoKey | null>
  /** 社区地址，例如 https://linux.do，不以 / 结尾 */
  issuer: string
  /** 我们服务的对外 https origin，例如 https://exchange.fshark.cloud */
  audience: string
  appId: string
  channels: readonly ('production' | 'sandbox')[]
  method: string
  /** 请求的对外完整地址（audience + 路径 + query） */
  url: string
  now?: number
}

export async function verifyMappRequest(o: VerifyOptions): Promise<MappClaims> {
  if (typeof o.authorization !== 'string' || o.authorization.length > 131079 || !o.authorization.startsWith('Bearer ')) bad('format')
  const parts = o.authorization.slice(7).split('.')
  if (parts.length !== 3) bad('format')
  const header = jsonPart(parts[0])
  const p = jsonPart(parts[1])
  if (header.alg !== 'ES256' || header.typ !== 'mini-app-access+jwt' || 'jku' in header || 'jwk' in header || 'x5u' in header || 'crit' in header) bad('header')
  if (typeof header.kid !== 'string' || !header.kid) bad('header')
  const key = await o.keyFor(header.kid as string)
  if (!key) bad('kid')
  const sig = b64urlBytes(parts[2])
  if (sig.length !== 64) bad('signature')
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key!,
    sig,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  )
  if (!ok) bad('signature')

  const t = Math.floor(o.now ?? Date.now() / 1000)
  const ints = [p.iat, p.nbf, p.exp].every((v) => Number.isSafeInteger(v))
  if (p.iss !== o.issuer) bad('iss')
  if (p.aud !== o.audience) bad('aud')
  if (p.app_id !== o.appId) bad('app_id')
  if (!o.channels.includes(p.channel as 'production')) bad('channel')
  if (
    typeof p.sub !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(p.sub) ||
    (Object.hasOwn(p, 'trust_level') &&
      (typeof p.trust_level !== 'number' || !Number.isInteger(p.trust_level) || p.trust_level < 0 || p.trust_level > 4)) ||
    typeof p.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/.test(p.version) ||
    !Array.isArray(p.scopes) ||
    p.scopes.length !== 1 ||
    p.scopes[0] !== 'network.request' ||
    !ints
  ) {
    bad('claims')
  }
  const iat = p.iat as number
  const nbf = p.nbf as number
  const exp = p.exp as number
  if (exp <= iat || exp - iat > 900 || nbf > iat || iat - nbf > 5) bad('claims')
  if (iat > t + 5 || nbf > t + 5 || exp <= t) bad('time')
  if (typeof p.jti !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(p.jti)) bad('claims')
  if (p.htm !== o.method.toUpperCase() || typeof p.htu !== 'string') bad('htm')
  // 我们的端点都没有动态 query，所以令牌里的 htu 必须和实际请求地址完全一样
  const htu = p.htu as string
  if (htu.length > 16384 || /[^\x21-\x7e]|\\|#/.test(htu)) bad('htu')
  let a: URL, b: URL
  try {
    a = new URL(htu)
    b = new URL(o.url)
  } catch {
    return bad('htu')
  }
  if (a.protocol !== 'https:' || a.origin !== new URL(o.audience).origin || a.origin !== b.origin) bad('htu')
  if (a.pathname !== b.pathname || a.search !== b.search) bad('htu')
  return p as unknown as MappClaims
}
