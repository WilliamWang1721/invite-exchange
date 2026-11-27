// Passkey（WebAuthn）服务端校验：只用 WebCrypto，Workers 和 Node 都能跑，不引第三方库。
// 只做网站登录需要的部分：
//   - 注册：不要求设备证明（attestation: none），只校验 clientDataJSON、rpId、标志位，取出公钥
//   - 登录：校验 clientDataJSON、rpId、标志位、签名、计数器
// 支持的算法：ES256（-7）、EdDSA/Ed25519（-8）、RS256（-257），覆盖苹果、谷歌、微软、1Password、YubiKey 等。

export const SUPPORTED_ALGS = [-7, -8, -257] as const
export type Alg = (typeof SUPPORTED_ALGS)[number]

export class WebAuthnError extends Error {}

type Bytes = Uint8Array<ArrayBuffer>

// ---------- base64url ----------

export function b64urlEncode(bytes: Bytes): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(s: string): Bytes {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new WebAuthnError('不是合法的 base64url')
  const b64 = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function concat(...parts: Bytes[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function equalBytes(a: Bytes, b: Bytes) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]
  return d === 0
}

async function sha256(data: Bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data))
}

// ---------- 最小 CBOR 解码（WebAuthn 用到的子集） ----------

type Cbor = number | bigint | string | boolean | null | undefined | Bytes | Cbor[] | Map<Cbor, Cbor>

export function decodeCbor(buf: Bytes, offset = 0, depth = 0): [Cbor, number] {
  if (depth > 16) throw new WebAuthnError('CBOR 嵌套太深')
  if (offset >= buf.length) throw new WebAuthnError('CBOR 数据不完整')
  const first = buf[offset++]
  const major = first >> 5
  const info = first & 0x1f
  const readLen = (): number => {
    if (info < 24) return info
    const n = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0
    if (!n) throw new WebAuthnError('不支持的 CBOR 长度')
    if (offset + n > buf.length) throw new WebAuthnError('CBOR 数据不完整')
    let v = 0
    for (let i = 0; i < n; i++) v = v * 256 + buf[offset++]
    if (!Number.isSafeInteger(v)) throw new WebAuthnError('CBOR 数字太大')
    return v
  }
  switch (major) {
    case 0:
      return [readLen(), offset]
    case 1:
      return [-1 - readLen(), offset]
    case 2:
    case 3: {
      const len = readLen()
      if (offset + len > buf.length) throw new WebAuthnError('CBOR 数据不完整')
      const bytes = buf.slice(offset, offset + len)
      return [major === 2 ? bytes : new TextDecoder().decode(bytes), offset + len]
    }
    case 4: {
      const len = readLen()
      if (len > 1024) throw new WebAuthnError('CBOR 数组太长')
      const arr: Cbor[] = []
      for (let i = 0; i < len; i++) {
        const [v, o] = decodeCbor(buf, offset, depth + 1)
        arr.push(v)
        offset = o
      }
      return [arr, offset]
    }
    case 5: {
      const len = readLen()
      if (len > 1024) throw new WebAuthnError('CBOR 对象太长')
      const map = new Map<Cbor, Cbor>()
      for (let i = 0; i < len; i++) {
        const [k, o1] = decodeCbor(buf, offset, depth + 1)
        const [v, o2] = decodeCbor(buf, o1, depth + 1)
        map.set(k, v)
        offset = o2
      }
      return [map, offset]
    }
    case 6: {
      // tag：跳过标签号，取里面的值
      readLen()
      return decodeCbor(buf, offset, depth + 1)
    }
    case 7:
      if (info === 20) return [false, offset]
      if (info === 21) return [true, offset]
      if (info === 22) return [null, offset]
      if (info === 23) return [undefined, offset]
      throw new WebAuthnError('不支持的 CBOR 值')
    default:
      throw new WebAuthnError('不支持的 CBOR 类型')
  }
}

// ---------- authenticatorData ----------

export const FLAG_UP = 0x01
export const FLAG_UV = 0x04
export const FLAG_BE = 0x08
export const FLAG_BS = 0x10
export const FLAG_AT = 0x40

type AuthData = {
  rpIdHash: Bytes
  flags: number
  signCount: number
  credentialId?: Bytes
  cosePublicKey?: Map<Cbor, Cbor>
}

export function parseAuthData(data: Bytes): AuthData {
  if (data.length < 37) throw new WebAuthnError('authenticatorData 太短')
  const rpIdHash = data.slice(0, 32)
  const flags = data[32]
  const signCount = ((data[33] << 24) >>> 0) + (data[34] << 16) + (data[35] << 8) + data[36]
  const out: AuthData = { rpIdHash, flags, signCount }
  if (flags & FLAG_AT) {
    let o = 37 + 16 // 跳过 AAGUID
    if (data.length < o + 2) throw new WebAuthnError('authenticatorData 不完整')
    const idLen = (data[o] << 8) + data[o + 1]
    o += 2
    if (idLen < 16 || idLen > 1023 || data.length < o + idLen) throw new WebAuthnError('凭证 ID 不对')
    out.credentialId = data.slice(o, o + idLen)
    o += idLen
    const [key] = decodeCbor(data, o)
    if (!(key instanceof Map)) throw new WebAuthnError('公钥格式不对')
    out.cosePublicKey = key
  }
  return out
}

// ---------- COSE 公钥 → JWK ----------

export function coseToJwk(key: Map<Cbor, Cbor>): { alg: Alg; jwk: JsonWebKey } {
  const kty = key.get(1)
  const alg = key.get(3)
  const bytes = (label: number) => {
    const v = key.get(label)
    if (!(v instanceof Uint8Array)) throw new WebAuthnError('公钥缺字段')
    return b64urlEncode(v)
  }
  if (alg === -7 && kty === 2) {
    if (key.get(-1) !== 1) throw new WebAuthnError('只支持 P-256 曲线')
    return { alg, jwk: { kty: 'EC', crv: 'P-256', x: bytes(-2), y: bytes(-3), ext: true } }
  }
  if (alg === -8 && kty === 1) {
    if (key.get(-1) !== 6) throw new WebAuthnError('只支持 Ed25519')
    return { alg, jwk: { kty: 'OKP', crv: 'Ed25519', x: bytes(-2), ext: true } }
  }
  if (alg === -257 && kty === 3) {
    return { alg, jwk: { kty: 'RSA', n: bytes(-1), e: bytes(-2), alg: 'RS256', ext: true } }
  }
  throw new WebAuthnError('不支持这种 Passkey 的签名算法')
}

function importParams(alg: Alg): { imp: AlgorithmIdentifier | EcKeyImportParams | RsaHashedImportParams; verify: AlgorithmIdentifier | EcdsaParams } {
  if (alg === -7) return { imp: { name: 'ECDSA', namedCurve: 'P-256' }, verify: { name: 'ECDSA', hash: 'SHA-256' } }
  if (alg === -8) return { imp: { name: 'Ed25519' }, verify: { name: 'Ed25519' } }
  return { imp: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, verify: { name: 'RSASSA-PKCS1-v1_5' } }
}

async function importJwk(alg: Alg, jwk: JsonWebKey) {
  try {
    return await crypto.subtle.importKey('jwk', jwk, importParams(alg).imp, false, ['verify'])
  } catch {
    throw new WebAuthnError('公钥无效')
  }
}

// ES256 的签名是 DER 编码，WebCrypto 要 r||s（各 32 字节）
export function derToRaw(der: Bytes): Bytes {
  let o = 0
  const need = (n: number) => {
    if (o + n > der.length) throw new WebAuthnError('签名格式不对')
  }
  need(2)
  if (der[o++] !== 0x30) throw new WebAuthnError('签名格式不对')
  let seqLen = der[o++]
  if (seqLen & 0x80) {
    const n = seqLen & 0x7f
    need(n)
    seqLen = 0
    for (let i = 0; i < n; i++) seqLen = seqLen * 256 + der[o++]
  }
  const readInt = () => {
    need(2)
    if (der[o++] !== 0x02) throw new WebAuthnError('签名格式不对')
    const len = der[o++]
    need(len)
    let v = der.slice(o, o + len)
    o += len
    while (v.length > 1 && v[0] === 0) v = v.slice(1)
    if (v.length > 32) throw new WebAuthnError('签名格式不对')
    const out = new Uint8Array(32)
    out.set(v, 32 - v.length)
    return out
  }
  const r = readInt()
  const s = readInt()
  return concat(r, s)
}

// ---------- clientDataJSON ----------

type ClientData = { type: string; challenge: string; origin: string; crossOrigin?: boolean }

function checkClientData(raw: Bytes, type: string, challenge: string, origins: string[]) {
  let cd: ClientData
  try {
    cd = JSON.parse(new TextDecoder().decode(raw)) as ClientData
  } catch {
    throw new WebAuthnError('clientDataJSON 格式不对')
  }
  if (cd.type !== type) throw new WebAuthnError('请求类型不对')
  // 有的浏览器会给 challenge 补 =，统一去掉再比
  if (typeof cd.challenge !== 'string' || cd.challenge.replace(/=+$/, '') !== challenge) {
    throw new WebAuthnError('验证已过期，请重试')
  }
  if (!origins.includes(cd.origin)) throw new WebAuthnError('请求来源不对')
  if (cd.crossOrigin === true) throw new WebAuthnError('不接受跨站的 Passkey 请求')
}

async function checkRp(auth: AuthData, rpId: string, requireUV: boolean) {
  if (!equalBytes(auth.rpIdHash, await sha256(new TextEncoder().encode(rpId)))) {
    throw new WebAuthnError('这个 Passkey 不属于本站')
  }
  if (!(auth.flags & FLAG_UP)) throw new WebAuthnError('没有完成设备确认')
  if (requireUV && !(auth.flags & FLAG_UV)) throw new WebAuthnError('需要在设备上验证指纹、面容或密码')
}

// ---------- 注册 ----------

export type RegistrationInput = {
  id?: unknown
  rawId?: unknown
  type?: unknown
  response?: { clientDataJSON?: unknown; attestationObject?: unknown; transports?: unknown }
}

export type VerifiedRegistration = {
  credentialId: string
  publicKey: JsonWebKey
  alg: Alg
  signCount: number
  transports: string[]
  backedUp: boolean
}

export async function verifyRegistration(opts: {
  credential: RegistrationInput
  challenge: string
  origins: string[]
  rpId: string
  requireUV?: boolean
}): Promise<VerifiedRegistration> {
  const c = opts.credential
  if (!c || c.type !== 'public-key' || typeof c.id !== 'string' || !c.response) throw new WebAuthnError('Passkey 数据不完整')
  const r = c.response
  if (typeof r.clientDataJSON !== 'string' || typeof r.attestationObject !== 'string') throw new WebAuthnError('Passkey 数据不完整')

  checkClientData(b64urlDecode(r.clientDataJSON), 'webauthn.create', opts.challenge, opts.origins)

  const [att] = decodeCbor(b64urlDecode(r.attestationObject))
  if (!(att instanceof Map)) throw new WebAuthnError('attestationObject 格式不对')
  const authBytes = att.get('authData')
  if (!(authBytes instanceof Uint8Array)) throw new WebAuthnError('attestationObject 缺 authData')
  const auth = parseAuthData(authBytes)
  await checkRp(auth, opts.rpId, opts.requireUV ?? false)
  if (!auth.credentialId || !auth.cosePublicKey) throw new WebAuthnError('没有拿到新的 Passkey')

  const credentialId = b64urlEncode(auth.credentialId)
  if (credentialId !== c.id.replace(/=+$/, '')) throw new WebAuthnError('凭证 ID 对不上')

  const { alg, jwk } = coseToJwk(auth.cosePublicKey)
  await importJwk(alg, jwk) // 确认公钥能用

  const transports = Array.isArray(r.transports)
    ? r.transports.filter((t): t is string => typeof t === 'string' && /^[a-z-]{1,20}$/.test(t)).slice(0, 8)
    : []
  return { credentialId, publicKey: jwk, alg, signCount: auth.signCount, transports, backedUp: Boolean(auth.flags & FLAG_BS) }
}

// ---------- 登录 ----------

export type AssertionInput = {
  id?: unknown
  rawId?: unknown
  type?: unknown
  response?: { clientDataJSON?: unknown; authenticatorData?: unknown; signature?: unknown; userHandle?: unknown }
}

export async function verifyAuthentication(opts: {
  credential: AssertionInput
  challenge: string
  origins: string[]
  rpId: string
  publicKey: JsonWebKey
  alg: Alg
  storedSignCount: number
  requireUV?: boolean
}): Promise<{ signCount: number; userVerified: boolean }> {
  const c = opts.credential
  const r = c?.response
  if (!c || c.type !== 'public-key' || !r) throw new WebAuthnError('Passkey 数据不完整')
  if (typeof r.clientDataJSON !== 'string' || typeof r.authenticatorData !== 'string' || typeof r.signature !== 'string') {
    throw new WebAuthnError('Passkey 数据不完整')
  }
  const clientData = b64urlDecode(r.clientDataJSON)
  checkClientData(clientData, 'webauthn.get', opts.challenge, opts.origins)

  const authBytes = b64urlDecode(r.authenticatorData)
  const auth = parseAuthData(authBytes)
  await checkRp(auth, opts.rpId, opts.requireUV ?? false)

  const key = await importJwk(opts.alg, opts.publicKey)
  let sig = b64urlDecode(r.signature)
  if (opts.alg === -7) sig = derToRaw(sig)
  const signed = concat(authBytes, await sha256(clientData))
  const ok = await crypto.subtle.verify(importParams(opts.alg).verify, key, sig, signed).catch(() => false)
  if (!ok) throw new WebAuthnError('Passkey 签名不对')

  // 计数器：设备支持计数时必须一直变大，变小说明这把钥匙可能被复制了
  if ((auth.signCount > 0 || opts.storedSignCount > 0) && auth.signCount <= opts.storedSignCount) {
    throw new WebAuthnError('Passkey 计数器异常，为安全起见拒绝登录')
  }
  return { signCount: auth.signCount, userVerified: Boolean(auth.flags & FLAG_UV) }
}

export function randomChallenge() {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(32)))
}
