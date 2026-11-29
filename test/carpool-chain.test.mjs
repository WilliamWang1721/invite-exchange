import { webcrypto } from 'node:crypto'
if (!globalThis.crypto) globalThis.crypto = webcrypto
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCarpoolPaymentLink,
  buildInstallmentPaymentSchedule,
  decryptSensitiveText,
  encryptSensitiveText,
  computeBlockHash,
  diffAgreement,
  evaluateDriverCredit,
  GENESIS_PREV_HASH,
  hmacSha256Hex,
  sha256Hex,
  signMatchToken,
  verifyAgreementChain,
  verifyMatchToken,
} from '../worker/agreement-chain.ts'

test('diffAgreement highlights added, removed, and unchanged clauses accurately', () => {
  const std = [
    '1. 车主承诺订阅真实有效。',
    '2. 成员须在 24 小时内支付。',
    '3. 不得私自转卖账号。',
  ].join('\n')
  const edited = [
    '1. 车主承诺订阅真实有效。',
    '2. 成员须在 12 小时内完成支付。',
    '3. 不得私自转卖账号。',
    '4. 仅限个人设备使用，禁止共享给他人。',
  ].join('\n')

  const res = diffAgreement(std, edited)
  assert.equal(res.modified, true)
  assert.equal(res.removedCount, 1)
  assert.equal(res.addedCount, 2)
  assert.equal(res.lines.filter((l) => l.type === 'remove')[0].text, '2. 成员须在 24 小时内支付。')
  assert.ok(res.lines.some((l) => l.type === 'add' && l.text.includes('12 小时内')))
  assert.ok(res.lines.some((l) => l.type === 'add' && l.text.includes('仅限个人设备使用')))

  const identical = diffAgreement(std, std)
  assert.equal(identical.modified, false)
  assert.equal(identical.addedCount, 0)
  assert.equal(identical.removedCount, 0)
})

test('verifyAgreementChain validates intact hash chain and catches payload/hash tampering', async () => {
  const secret = 'test-hmac-secret'
  const p1 = JSON.stringify({ event: 'ride_created', period_start: '2026-12-01', period_end: '2027-01-01' })
  const p1Hash = await sha256Hex(p1)
  const b1Hash = await computeBlockHash({
    prevHash: GENESIS_PREV_HASH,
    timestamp: 1700000000000,
    eventType: 'ride_created',
    rideId: 'ride-1',
    productId: 'prod-1',
    actorId: 101,
    payloadHash: p1Hash,
  })
  const b1 = {
    block_index: 1,
    block_hash: b1Hash,
    prev_hash: GENESIS_PREV_HASH,
    timestamp: 1700000000000,
    event_type: 'ride_created',
    ride_id: 'ride-1',
    product_id: 'prod-1',
    actor_id: 101,
    payload_json: p1,
    payload_hash: p1Hash,
    signature_hmac: await hmacSha256Hex(secret, b1Hash),
  }

  const p2 = JSON.stringify({ event: 'ride_departed', departed_at: 1700003600000, participants: ['alice', 'bob'] })
  const p2Hash = await sha256Hex(p2)
  const b2Hash = await computeBlockHash({
    prevHash: b1Hash,
    timestamp: 1700003600000,
    eventType: 'ride_departed',
    rideId: 'ride-1',
    productId: 'prod-1',
    actorId: 102,
    payloadHash: p2Hash,
  })
  const b2 = {
    block_index: 2,
    block_hash: b2Hash,
    prev_hash: b1Hash,
    timestamp: 1700003600000,
    event_type: 'ride_departed',
    ride_id: 'ride-1',
    product_id: 'prod-1',
    actor_id: 102,
    payload_json: p2,
    payload_hash: p2Hash,
    signature_hmac: await hmacSha256Hex(secret, b2Hash),
  }

  const okRes = await verifyAgreementChain([b1, b2], { checkPrevLink: true, hmacSecret: secret })
  assert.equal(okRes.valid, true)
  assert.equal(okRes.checked, 2)
  assert.equal(okRes.latest_hash, b2Hash)

  // Tamper payload in block 2 -> must fail
  const tampered = { ...b2, payload_json: p2.replace('bob', 'mallory') }
  const badRes = await verifyAgreementChain([b1, tampered], { checkPrevLink: true, hmacSecret: secret })
  assert.equal(badRes.valid, false)
  assert.equal(badRes.broken_at, 2)
})

test('evaluateDriverCredit assigns grades, boarding advice, and driver reminders', () => {
  const topDriver = evaluateDriverCredit({
    trustScore: 95,
    trustLevel: 3,
    completedRides: 5,
    cancelledRides: 0,
    totalShares: 12,
    badReports: 0,
  })
  assert.equal(topDriver.grade, 'S')
  assert.equal(topDriver.riskLevel, 'low')
  assert.equal(topDriver.recommendation, '强烈推荐上车')
  assert.ok(topDriver.driverReminders.length >= 2)

  const riskyDriver = evaluateDriverCredit({
    trustScore: 40,
    trustLevel: 1,
    completedRides: 0,
    cancelledRides: 2,
    totalShares: 0,
    badReports: 2,
  })
  assert.equal(riskyDriver.grade, 'D')
  assert.equal(riskyDriver.riskLevel, 'high')
  assert.ok(riskyDriver.recommendation.includes('不建议'))
  assert.ok(riskyDriver.driverReminders.some((r) => r.includes('取消')))
})

test('buildCarpoolPaymentLink generates LDC and custom payment links without crypto', () => {
  const ldcPay = buildCarpoolPaymentLink({
    method: 'ldc',
    target: 'StarFox',
    amount: '25.5',
    currency: 'LDC',
    rideId: 'ride-abcdef123456',
  })
  assert.equal(ldcPay.currency, 'LDC')
  assert.ok(ldcPay.url.startsWith('https://credit.linux.do/transfer?'))
  assert.ok(ldcPay.url.includes('to=StarFox'))
  assert.ok(ldcPay.url.includes('amount=25.5'))

  const customPay = buildCarpoolPaymentLink({
    method: 'custom_link',
    target: 'https://pay.example.com/u/starfox',
    amount: '18',
    currency: 'CNY',
    rideId: 'ride-99887766',
  })
  assert.ok(customPay.url.startsWith('https://pay.example.com/u/starfox?'))
  assert.ok(customPay.url.includes('memo=DO-CAR-RIDE-998'))
})

test('signMatchToken and verifyMatchToken prevent low-trust manual selection bypass', async () => {
  const secret = 'match-secret'
  const tok = await signMatchToken(secret, 42, 'ride-xyz', Date.now() + 60_000)
  assert.equal(await verifyMatchToken(secret, tok, 42, 'ride-xyz'), true)
  assert.equal(await verifyMatchToken(secret, tok, 42, 'ride-other'), false)
  assert.equal(await verifyMatchToken(secret, tok, 99, 'ride-xyz'), false)
})


test('evaluateDriverCredit gives normal TL2 47-point user an A grade (never C/D)', () => {
  const normalTl2 = evaluateDriverCredit({
    trustScore: 47,
    trustLevel: 2,
    completedRides: 0,
    cancelledRides: 0,
    totalShares: 0,
    badReports: 0,
  })
  assert.equal(normalTl2.score, 70)
  assert.equal(normalTl2.grade, 'A')
  assert.equal(normalTl2.riskLevel, 'low')
  assert.equal(normalTl2.recommendation, '推荐上车')
})

test('buildInstallmentPaymentSchedule splits 1-month 28 LDC into 4 weekly payment links with dates', () => {
  const plan = buildInstallmentPaymentSchedule({
    method: 'ldc',
    target: 'StarFox',
    totalAmount: '28',
    currency: 'LDC',
    rideId: 'ride-12345678',
    planType: 'weekly',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-29',
  })
  assert.equal(plan.planType, 'weekly')
  assert.equal(plan.installmentCount, 4)
  assert.equal(plan.schedule.length, 4)
  assert.equal(plan.schedule[0].due_date, '2026-12-01')
  assert.equal(plan.schedule[1].due_date, '2026-12-08')
  assert.equal(plan.schedule[2].due_date, '2026-12-15')
  assert.equal(plan.schedule[3].due_date, '2026-12-22')
  assert.equal(plan.schedule.reduce((s, x) => s + Number(x.amount), 0), 28)
  assert.ok(plan.schedule[0].url.includes('to=StarFox'))
  assert.ok(plan.schedule[0].url.includes('amount=7'))
})


test('encryptSensitiveText & decryptSensitiveText protect Alipay red-packet passcodes with AES-256-GCM', async () => {
  const secret = 'do-exchange-secret-key'
  const passcode = '支付宝口令红包-886699'
  const enc1 = await encryptSensitiveText(secret, passcode)
  const enc2 = await encryptSensitiveText(secret, passcode)
  // 每次加密必须使用随机 IV，同一口令生成不同密文
  assert.notEqual(enc1.iv, enc2.iv)
  assert.notEqual(enc1.cipher, enc2.cipher)
  assert.ok(!enc1.cipher.includes('886699'))

  // 正确密钥可还原明文，错误密钥解密失败返回 null
  assert.equal(await decryptSensitiveText(secret, enc1.cipher, enc1.iv), passcode)
  assert.equal(await decryptSensitiveText('wrong-secret', enc1.cipher, enc1.iv), null)
})
