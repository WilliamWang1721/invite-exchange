// Passkey（WebAuthn）前端：调浏览器的 navigator.credentials，和 /api/auth/passkey/* 对接。
import { ApiError } from '@/lib/api'

export type Passkey = {
  id: string
  name: string
  backed_up: number
  created_at: number
  last_used_at: number | null
}

async function call<T>(path: string, method = 'POST', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'unknown', data.message ?? '请求失败，稍后再试')
  return data as T
}

export const passkeyApi = {
  list: () => call<{ passkeys: Passkey[]; max: number; can_add: boolean }>('/my/passkeys', 'GET'),
  rename: (id: string, name: string) => call<{ ok: true; name: string }>(`/my/passkeys/${encodeURIComponent(id)}`, 'PATCH', { name }),
  remove: (id: string) => call<{ ok: true }>(`/my/passkeys/${encodeURIComponent(id)}`, 'DELETE'),
}

export function passkeySupported() {
  return typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials
}

// ---------- base64url ↔ ArrayBuffer ----------

function toBuf(s: string): ArrayBuffer {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

function fromBuf(buf: ArrayBuffer | null | undefined) {
  if (!buf) return ''
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 浏览器弹窗里的错误换成中文；用户自己取消返回 null（不用提示） */
function browserError(e: unknown, creating: boolean): Error | null {
  if (e instanceof ApiError) return e
  const name = e instanceof DOMException ? e.name : ''
  if (name === 'NotAllowedError' || name === 'AbortError') return null
  if (name === 'InvalidStateError' && creating) return new Error('这台设备或这个密码管理器里已经有本站的 Passkey 了')
  if (name === 'SecurityError') return new Error('当前网址不能使用 Passkey')
  if (name === 'NotSupportedError') return new Error('这台设备不支持需要的 Passkey 类型')
  return new Error('Passkey 操作没有完成，请再试一次')
}

/** 给新 Passkey 起个默认名字，方便以后认出是哪台设备加的 */
export function defaultPasskeyName() {
  const ua = navigator.userAgent
  const device = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : '这台设备'
  return `${device} 上添加的 Passkey`
}

type CreationJSON = {
  challenge: string
  rp: PublicKeyCredentialRpEntity
  user: { id: string; name: string; displayName: string }
  pubKeyCredParams: PublicKeyCredentialParameters[]
  timeout: number
  attestation: AttestationConveyancePreference
  authenticatorSelection: AuthenticatorSelectionCriteria
  excludeCredentials: { type: 'public-key'; id: string; transports?: AuthenticatorTransport[] }[]
}

type RequestJSON = {
  challenge: string
  rpId: string
  timeout: number
  userVerification: UserVerificationRequirement
}

/** 绑定一个新 Passkey（要先登录）。用户取消返回 null */
export async function addPasskey(name: string): Promise<Passkey | null> {
  try {
    const { options } = await call<{ options: CreationJSON }>('/auth/passkey/register/options')
    const cred = (await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: toBuf(options.challenge),
        user: { ...options.user, id: toBuf(options.user.id) },
        excludeCredentials: options.excludeCredentials.map((c) => ({ ...c, id: toBuf(c.id) })),
      },
    })) as PublicKeyCredential | null
    if (!cred) return null
    const r = cred.response as AuthenticatorAttestationResponse
    const { passkey } = await call<{ passkey: Passkey }>('/auth/passkey/register', 'POST', {
      name,
      credential: {
        id: cred.id,
        rawId: fromBuf(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: fromBuf(r.clientDataJSON),
          attestationObject: fromBuf(r.attestationObject),
          transports: typeof r.getTransports === 'function' ? r.getTransports() : [],
        },
      },
    })
    return passkey
  } catch (e) {
    const err = browserError(e, true)
    if (err) throw err
    return null
  }
}

/** 用 Passkey 登录。成功返回 true，用户取消返回 false */
export async function loginWithPasskey(): Promise<boolean> {
  try {
    const { options } = await call<{ options: RequestJSON }>('/auth/passkey/login/options')
    const cred = (await navigator.credentials.get({
      publicKey: { ...options, challenge: toBuf(options.challenge), allowCredentials: [] },
    })) as PublicKeyCredential | null
    if (!cred) return false
    const r = cred.response as AuthenticatorAssertionResponse
    await call('/auth/passkey/login', 'POST', {
      credential: {
        id: cred.id,
        rawId: fromBuf(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: fromBuf(r.clientDataJSON),
          authenticatorData: fromBuf(r.authenticatorData),
          signature: fromBuf(r.signature),
          userHandle: fromBuf(r.userHandle),
        },
      },
    })
    return true
  } catch (e) {
    const err = browserError(e, false)
    if (err) throw err
    return false
  }
}
