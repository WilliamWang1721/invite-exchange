// 测试用的假 Passkey 设备：用 node:crypto 生成真的密钥，按 WebAuthn 规范拼出 attestationObject / 签名，
// 输出的 JSON 和前端 src/lib/passkey.ts 发给服务器的一样。不需要装依赖。
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

const b64url = (b) => Buffer.from(b).toString('base64url')
const sha256 = (b) => createHash('sha256').update(b).digest()

// ---------- 最小 CBOR 编码 ----------
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n])
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n])
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff])
  const b = Buffer.alloc(5)
  b[0] = (major << 5) | 26
  b.writeUInt32BE(n, 1)
  return b
}
export function cbor(v) {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8')
    return Buffer.concat([head(3, b.length), b])
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)])
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)])
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
  if (v && typeof v === 'object') return cbor(new Map(Object.entries(v)))
  throw new Error('cbor: 不支持 ' + typeof v)
}

function makeKey(alg) {
  if (alg === -7) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const j = publicKey.export({ format: 'jwk' })
    const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(j.x, 'base64url')], [-3, Buffer.from(j.y, 'base64url')]])
    return { cose, sign: (data) => sign('sha256', data, { key: privateKey, dsaEncoding: 'der' }) }
  }
  if (alg === -8) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const j = publicKey.export({ format: 'jwk' })
    const cose = new Map([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(j.x, 'base64url')]])
    return { cose, sign: (data) => sign(null, data, privateKey) }
  }
  if (alg === -257) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const j = publicKey.export({ format: 'jwk' })
    const cose = new Map([[1, 3], [3, -257], [-1, Buffer.from(j.n, 'base64url')], [-2, Buffer.from(j.e, 'base64url')]])
    return { cose, sign: (data) => sign('sha256', data, privateKey) }
  }
  throw new Error('不支持的算法 ' + alg)
}

export class FakeAuthenticator {
  /**
   * @param {{ origin: string, alg?: number, uv?: boolean, counter?: boolean, backedUp?: boolean }} o
   */
  constructor({ origin, alg = -7, uv = true, counter = true, backedUp = true }) {
    this.origin = origin
    this.alg = alg
    this.uv = uv
    this.useCounter = counter
    this.backedUp = backedUp
    this.count = 0
    this.credId = randomBytes(32)
    this.key = makeKey(alg)
    this.userHandle = null
    this.rpId = null
  }

  flags(extra = 0) {
    return 0x01 | (this.uv ? 0x04 : 0) | (this.backedUp ? 0x08 | 0x10 : 0) | extra
  }

  counterBytes() {
    const b = Buffer.alloc(4)
    if (this.useCounter) b.writeUInt32BE(++this.count)
    return b
  }

  /** 模拟 navigator.credentials.create；options 是服务器 /register/options 返回的 options */
  create(options, { origin = this.origin, type = 'webauthn.create', challenge = options.challenge, rpId = options.rp.id } = {}) {
    this.rpId = options.rp.id
    this.userHandle = options.user.id
    const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
    const idLen = Buffer.from([this.credId.length >> 8, this.credId.length & 0xff])
    const authData = Buffer.concat([
      sha256(rpId),
      Buffer.from([this.flags(0x40)]),
      this.counterBytes(),
      Buffer.alloc(16),
      idLen,
      this.credId,
      cbor(this.key.cose),
    ])
    const attestationObject = cbor({ fmt: 'none', attStmt: new Map(), authData })
    return {
      id: b64url(this.credId),
      rawId: b64url(this.credId),
      type: 'public-key',
      response: {
        clientDataJSON: b64url(clientDataJSON),
        attestationObject: b64url(attestationObject),
        transports: ['internal', 'hybrid'],
      },
    }
  }

  /** 模拟 navigator.credentials.get；options 是服务器 /login/options 返回的 options */
  get(options, { origin = this.origin, type = 'webauthn.get', challenge = options.challenge, rpId = options.rpId, counter } = {}) {
    const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
    let cnt = this.counterBytes()
    if (counter !== undefined) {
      cnt = Buffer.alloc(4)
      cnt.writeUInt32BE(counter)
    }
    const authData = Buffer.concat([sha256(rpId), Buffer.from([this.flags()]), cnt])
    const signature = this.key.sign(Buffer.concat([authData, sha256(clientDataJSON)]))
    return {
      id: b64url(this.credId),
      rawId: b64url(this.credId),
      type: 'public-key',
      response: {
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        userHandle: this.userHandle ?? '',
      },
    }
  }
}

export { b64url }
