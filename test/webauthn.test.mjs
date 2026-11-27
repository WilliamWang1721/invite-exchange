// Passkey 校验（worker/webauthn.ts）的单元测试：用假设备生成真的签名。不需要装依赖。
//   node --experimental-strip-types --disable-warning=ExperimentalWarning test/webauthn.test.mjs
import assert from 'node:assert/strict'
import { FakeAuthenticator, b64url } from './passkey-authenticator.mjs'
import { cacheTtl } from '../edge/index.ts'
import { verifyRegistration, verifyAuthentication, derToRaw, decodeCbor, WebAuthnError } from '../worker/webauthn.ts'

let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
}
const rejects = async (p, re) => {
  await assert.rejects(p, (e) => e instanceof WebAuthnError && re.test(e.message))
}

const RP = 'exchange.fshark.cloud'
const ORIGIN = `https://${RP}`
const ORIGINS = [ORIGIN]
const regOptions = (challenge) => ({ challenge, rp: { id: RP, name: '邀请码交换' }, user: { id: b64url(Buffer.from('handle-1')), name: 'u', displayName: 'u' } })
const getOptions = (challenge) => ({ challenge, rpId: RP })

async function register(dev, challenge = 'reg-challenge') {
  return verifyRegistration({ credential: dev.create(regOptions(challenge)), challenge, origins: ORIGINS, rpId: RP, requireUV: true })
}

try {
  console.log('Passkey 校验')

  for (const [alg, label] of [[-7, 'ES256'], [-8, 'Ed25519'], [-257, 'RS256']]) {
    const dev = new FakeAuthenticator({ origin: ORIGIN, alg })
    const reg = await register(dev)
    assert.equal(reg.alg, alg)
    assert.equal(reg.credentialId, b64url(dev.credId))
    assert.equal(reg.signCount, 1)
    assert.deepEqual(reg.transports, ['internal', 'hybrid'])
    assert.equal(reg.backedUp, true)
    const r = await verifyAuthentication({
      credential: dev.get(getOptions('login-1')),
      challenge: 'login-1',
      origins: ORIGINS,
      rpId: RP,
      publicKey: reg.publicKey,
      alg: reg.alg,
      storedSignCount: reg.signCount,
      requireUV: true,
    })
    assert.equal(r.signCount, 2)
    assert.equal(r.userVerified, true)
    ok(`${label}：绑定和登录都能通过`)
  }

  const dev = new FakeAuthenticator({ origin: ORIGIN })
  const reg = await register(dev)
  const login = (cred, challenge, extra = {}) =>
    verifyAuthentication({ credential: cred, challenge, origins: ORIGINS, rpId: RP, publicKey: reg.publicKey, alg: reg.alg, storedSignCount: reg.signCount, requireUV: true, ...extra })

  // 注册时的各种错误
  await rejects(verifyRegistration({ credential: dev.create(regOptions('a')), challenge: 'b', origins: ORIGINS, rpId: RP }), /过期/)
  ok('注册：挑战对不上拒绝')
  await rejects(verifyRegistration({ credential: dev.create(regOptions('a'), { origin: 'https://evil.example' }), challenge: 'a', origins: ORIGINS, rpId: RP }), /来源/)
  ok('注册：别的网站发起的拒绝')
  await rejects(verifyRegistration({ credential: dev.create(regOptions('a'), { rpId: 'evil.example' }), challenge: 'a', origins: ORIGINS, rpId: RP }), /不属于本站/)
  ok('注册：rpId 不对拒绝')
  await rejects(verifyRegistration({ credential: dev.create(regOptions('a'), { type: 'webauthn.get' }), challenge: 'a', origins: ORIGINS, rpId: RP }), /类型/)
  ok('注册：类型不对拒绝')
  {
    const c = dev.create(regOptions('a'))
    c.id = b64url(Buffer.alloc(32, 7))
    await rejects(verifyRegistration({ credential: c, challenge: 'a', origins: ORIGINS, rpId: RP }), /对不上/)
    ok('注册：凭证 ID 和设备数据对不上拒绝')
  }
  {
    const noUv = new FakeAuthenticator({ origin: ORIGIN, uv: false })
    await rejects(verifyRegistration({ credential: noUv.create(regOptions('a')), challenge: 'a', origins: ORIGINS, rpId: RP, requireUV: true }), /指纹/)
    ok('注册：没有验证指纹/面容/密码拒绝')
  }
  await rejects(verifyRegistration({ credential: { type: 'public-key', id: 'x', response: { clientDataJSON: '!!', attestationObject: 'x' } }, challenge: 'a', origins: ORIGINS, rpId: RP }), /base64url/)
  ok('注册：乱码数据拒绝')

  // 登录时的各种错误
  await rejects(login(dev.get(getOptions('x')), 'y'), /过期/)
  ok('登录：挑战对不上拒绝（防重放）')
  await rejects(login(dev.get(getOptions('x'), { origin: 'https://exchange.fshark.cloud.evil.example' }), 'x'), /来源/)
  ok('登录：来源不对拒绝')
  await rejects(login(dev.get(getOptions('x'), { rpId: 'fshark.cloud' }), 'x'), /不属于本站/)
  ok('登录：rpId 不对拒绝')
  {
    const c = dev.get(getOptions('x'))
    const sig = Buffer.from(c.response.signature, 'base64url')
    sig[sig.length - 1] ^= 1
    c.response.signature = b64url(sig)
    await rejects(login(c, 'x'), /签名不对|签名格式/)
    ok('登录：签名被改过拒绝')
  }
  {
    const c = dev.get(getOptions('x'))
    const ad = Buffer.from(c.response.authenticatorData, 'base64url')
    ad[36] ^= 0x7f // 改计数器
    c.response.authenticatorData = b64url(ad)
    await rejects(login(c, 'x'), /签名不对/)
    ok('登录：设备数据被改过拒绝')
  }
  {
    const other = new FakeAuthenticator({ origin: ORIGIN })
    await register(other)
    await rejects(login(other.get(getOptions('x')), 'x'), /签名不对/)
    ok('登录：别的钥匙签的拒绝')
  }
  await rejects(login(dev.get(getOptions('x'), { counter: 1 }), 'x'), /计数器/)
  ok('登录：计数器没变大（可能被复制）拒绝')
  {
    const noCounter = new FakeAuthenticator({ origin: ORIGIN, counter: false })
    const r0 = await register(noCounter)
    assert.equal(r0.signCount, 0)
    for (let i = 0; i < 2; i++) {
      const r = await verifyAuthentication({ credential: noCounter.get(getOptions('z')), challenge: 'z', origins: ORIGINS, rpId: RP, publicKey: r0.publicKey, alg: r0.alg, storedSignCount: 0, requireUV: true })
      assert.equal(r.signCount, 0)
    }
    ok('登录：不支持计数器的设备（一直是 0，比如 iCloud 钥匙串）可以正常登录')
  }

  // 小工具
  {
    const r = new Uint8Array(32).fill(0x80)
    const s = new Uint8Array(32)
    s[31] = 5
    // r 最高位是 1，DER 里前面补 0；s 前面的 0 在 DER 里被去掉
    const der = Buffer.concat([Buffer.from([0x30, 2 + 33 + 2 + 1, 0x02, 33, 0]), r, Buffer.from([0x02, 1, 5])])
    assert.deepEqual([...derToRaw(der)], [...r, ...s])
    ok('ES256 签名 DER → r||s 转换正确')
  }
  {
    const [v] = decodeCbor(new Uint8Array([0xa2, 0x01, 0x02, 0x20, 0x43, 1, 2, 3]))
    assert.equal(v.get(1), 2)
    assert.deepEqual([...v.get(-1)], [1, 2, 3])
    assert.throws(() => decodeCbor(new Uint8Array([0x5a, 0xff, 0xff, 0xff, 0xff])), WebAuthnError)
    ok('CBOR 解码正确，长度越界报错')
  }

  {
    const req = (method, path, cookie) =>
      new Request(`https://${RP}${path}`, { method, headers: cookie ? { cookie: 'sid=abc' } : {} })
    for (const [m, p, ck] of [
      ['POST', '/api/auth/passkey/register/options', true],
      ['POST', '/api/auth/passkey/register', true],
      ['POST', '/api/auth/passkey/login/options', false],
      ['POST', '/api/auth/passkey/login', false],
      ['GET', '/api/my/passkeys', true],
      ['GET', '/api/my/passkeys', false],
      ['DELETE', '/api/my/passkeys/abc', true],
    ]) {
      assert.equal(cacheTtl(req(m, p, ck)), null, `${m} ${p}`)
    }
    ok('Workers 前门不缓存任何 Passkey 接口')
  }

  console.log(`\nPasskey 校验全部通过：${passed} 项`)
} catch (e) {
  console.error('\n测试失败：', e)
  process.exitCode = 1
}
