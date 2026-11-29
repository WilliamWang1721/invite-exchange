// DO Exchange 协议 Diff 计算、区块链式不可篡改存证链、车主信用评分、随机匹配令牌与拼车支付链接生成

export type AgreementDiffLine = {
  type: 'equal' | 'add' | 'remove'
  text: string
}

export type AgreementDiffSummary = {
  lines: AgreementDiffLine[]
  addedCount: number
  removedCount: number
  modified: boolean
}

export type ChainEventType =
  | 'ride_created'
  | 'agreement_amended'
  | 'member_joined'
  | 'member_reconsented'
  | 'member_left'
  | 'member_kicked'
  | 'ride_cancelled'
  | 'ride_departed'
  | 'ride_delivered'
  | 'ride_completed'
  | 'redpacket_confirmed'

export type ChainBlockRow = {
  block_index: number
  block_hash: string
  prev_hash: string
  timestamp: number
  event_type: ChainEventType
  ride_id: string
  product_id: string
  actor_id: number
  payload_json: string
  payload_hash: string
  signature_hmac: string
}

export const GENESIS_PREV_HASH = '0'.repeat(64)

function normalizeLines(text: string): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return []
  return cleaned.split('\n')
}

/**
 * 基于行级 LCS 算法计算标准协议与车主修改后协议之间的差异，
 * 用于向拼车成员以增删高亮形式展示所有改动。
 */
export function diffAgreement(standardText: string, editedText: string): AgreementDiffSummary {
  const a = normalizeLines(standardText)
  const b = normalizeLines(editedText)
  const n = a.length
  const m = b.length

  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
      }
    }
  }

  const lines: AgreementDiffLine[] = []
  let i = 0
  let j = 0
  let addedCount = 0
  let removedCount = 0

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'equal', text: a[i] })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'remove', text: a[i] })
      removedCount++
      i++
    } else {
      lines.push({ type: 'add', text: b[j] })
      addedCount++
      j++
    }
  }
  while (i < n) {
    lines.push({ type: 'remove', text: a[i++] })
    removedCount++
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j++] })
    addedCount++
  }

  return {
    lines,
    addedCount,
    removedCount,
    modified: addedCount > 0 || removedCount > 0,
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export async function hmacSha256Hex(secret: string, input: string): Promise<string> {
  if (!secret) return ''
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(input))
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

/** 递归按 key 字典序序列化 JSON，保证跨运行环境哈希一致 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}'
}

export async function computeBlockHash(parts: {
  prevHash: string
  timestamp: number
  eventType: ChainEventType
  rideId: string
  productId: string
  actorId: number
  payloadHash: string
}): Promise<string> {
  const preimage = [
    'DO_EXCHANGE_CHAIN_V1',
    parts.prevHash,
    String(parts.timestamp),
    parts.eventType,
    parts.rideId,
    parts.productId,
    String(parts.actorId),
    parts.payloadHash,
  ].join('|')
  return sha256Hex(preimage)
}

export async function appendAgreementBlock(
  db: D1Database,
  input: {
    eventType: ChainEventType
    rideId: string
    productId: string
    actorId: number
    payload: Record<string, unknown>
    timestamp?: number
  },
  hmacSecret = '',
): Promise<ChainBlockRow> {
  const timestamp = input.timestamp ?? Date.now()
  const last = await db
    .prepare('SELECT block_index, block_hash FROM agreement_chain_blocks ORDER BY block_index DESC LIMIT 1')
    .first<{ block_index: number; block_hash: string }>()
  const prevHash = last?.block_hash ?? GENESIS_PREV_HASH
  const payloadJson = canonicalJson(input.payload)
  const payloadHash = await sha256Hex(payloadJson)
  const blockHash = await computeBlockHash({
    prevHash,
    timestamp,
    eventType: input.eventType,
    rideId: input.rideId,
    productId: input.productId,
    actorId: input.actorId,
    payloadHash,
  })
  const signatureHmac = hmacSecret ? await hmacSha256Hex(hmacSecret, blockHash) : ''

  const res = await db
    .prepare(
      `INSERT INTO agreement_chain_blocks
        (block_hash, prev_hash, timestamp, event_type, ride_id, product_id, actor_id, payload_json, payload_hash, signature_hmac)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      blockHash,
      prevHash,
      timestamp,
      input.eventType,
      input.rideId,
      input.productId,
      input.actorId,
      payloadJson,
      payloadHash,
      signatureHmac,
    )
    .run()

  const blockIndex = Number(res.meta.last_row_id ?? (last ? last.block_index + 1 : 1))
  return {
    block_index: blockIndex,
    block_hash: blockHash,
    prev_hash: prevHash,
    timestamp,
    event_type: input.eventType,
    ride_id: input.rideId,
    product_id: input.productId,
    actor_id: input.actorId,
    payload_json: payloadJson,
    payload_hash: payloadHash,
    signature_hmac: signatureHmac,
  }
}

export type ChainVerifyResult = {
  valid: boolean
  checked: number
  latest_hash: string | null
  broken_at?: number
  reason?: string
}

/** 校验整条（或子集）协议存证链的哈希连续性、载荷完整性与签名 */
export async function verifyAgreementChain(
  blocks: ChainBlockRow[],
  options: { checkPrevLink?: boolean; hmacSecret?: string; prevHashByIndex?: Map<number, string> } = {},
): Promise<ChainVerifyResult> {
  const checkPrevLink = options.checkPrevLink ?? true
  const hmacSecret = options.hmacSecret ?? ''
  let expectedPrev = GENESIS_PREV_HASH

  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx]
    if (checkPrevLink && b.prev_hash !== expectedPrev) {
      return {
        valid: false,
        checked: idx + 1,
        latest_hash: b.block_hash,
        broken_at: b.block_index,
        reason: `区块 #${b.block_index} 的前序哈希不匹配`,
      }
    }
    if (!checkPrevLink && options.prevHashByIndex) {
      const expectedGlobalPrev = options.prevHashByIndex.get(b.block_index)
      if (expectedGlobalPrev && b.prev_hash !== expectedGlobalPrev) {
        return {
          valid: false,
          checked: idx + 1,
          latest_hash: b.block_hash,
          broken_at: b.block_index,
          reason: `区块 #${b.block_index} 与全局前序区块哈希断裂`,
        }
      }
    }
    const recomputedPayloadHash = await sha256Hex(b.payload_json)
    if (recomputedPayloadHash !== b.payload_hash) {
      return {
        valid: false,
        checked: idx + 1,
        latest_hash: b.block_hash,
        broken_at: b.block_index,
        reason: `区块 #${b.block_index} 的协议载荷哈希被篡改`,
      }
    }
    const recomputedBlockHash = await computeBlockHash({
      prevHash: b.prev_hash,
      timestamp: b.timestamp,
      eventType: b.event_type,
      rideId: b.ride_id,
      productId: b.product_id,
      actorId: b.actor_id,
      payloadHash: b.payload_hash,
    })
    if (recomputedBlockHash !== b.block_hash) {
      return {
        valid: false,
        checked: idx + 1,
        latest_hash: b.block_hash,
        broken_at: b.block_index,
        reason: `区块 #${b.block_index} 的区块哈希校验失败`,
      }
    }
    if (hmacSecret && b.signature_hmac) {
      const expectedSig = await hmacSha256Hex(hmacSecret, b.block_hash)
      if (expectedSig !== b.signature_hmac) {
        return {
          valid: false,
          checked: idx + 1,
          latest_hash: b.block_hash,
          broken_at: b.block_index,
          reason: `区块 #${b.block_index} 的平台签名校验失败`,
        }
      }
    }
    expectedPrev = b.block_hash
  }

  return {
    valid: true,
    checked: blocks.length,
    latest_hash: blocks.length ? blocks[blocks.length - 1].block_hash : null,
  }
}

// ---------- 随机匹配防绕过签名令牌 ----------

export async function signMatchToken(
  secret: string,
  userId: number,
  rideId: string,
  expiresAt = Date.now() + 15 * 60 * 1000,
): Promise<string> {
  const payload = `${userId}:${rideId}:${expiresAt}`
  const sig = await hmacSha256Hex(secret || 'do-exchange-match-fallback', payload)
  return `${expiresAt}.${sig}`
}

export async function verifyMatchToken(
  secret: string,
  token: string,
  userId: number,
  rideId: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const [expRaw, sig] = token.split('.')
  const exp = Number(expRaw)
  if (!Number.isFinite(exp) || !sig || exp < nowMs) return false
  const expected = await hmacSha256Hex(secret || 'do-exchange-match-fallback', `${userId}:${rideId}:${exp}`)
  return expected === sig
}

// ---------- 车主信用评分与上车建议 ----------

export type DriverCreditGrade = 'S' | 'A' | 'B' | 'C' | 'D'

export type DriverCreditEvaluation = {
  score: number
  grade: DriverCreditGrade
  riskLevel: 'low' | 'medium' | 'high'
  recommendation: string
  summary: string
  driverReminders: string[]
}

export function evaluateDriverCredit(input: {
  trustScore: number
  trustLevel: number
  completedRides: number
  cancelledRides: number
  totalShares: number
  badReports: number
  avgRating?: number | null
  reviewCount?: number
}): DriverCreditEvaluation {
  // 对齐社区真实信用分布（TL2 正常用户约 45-50 分）：无违规记录默认给予良好基线，不误伤正常用户
  const lvBonus = input.trustLevel >= 3 ? 12 : input.trustLevel >= 2 ? 8 : input.trustLevel >= 1 ? 4 : 0
  const cleanBonus = input.cancelledRides === 0 && input.badReports === 0 ? 15 : 0
  let score = Math.round(input.trustScore + lvBonus + cleanBonus)
  score += Math.min(15, input.completedRides * 4)
  score += Math.min(8, Math.floor(input.totalShares / 2))
  score -= input.cancelledRides * 12
  score -= input.badReports * 14
  if (input.reviewCount && input.reviewCount > 0 && typeof input.avgRating === 'number') {
    score += Math.round((input.avgRating - 3.8) * Math.min(6, input.reviewCount) * 2)
  }
  score = Math.max(0, Math.min(100, score))

  let grade: DriverCreditGrade = 'B'
  let riskLevel: 'low' | 'medium' | 'high' = 'low'
  let recommendation = '正常可上车'
  let summary = '车主信用状态正常、无异常违约记录，核对协议与周期后即可放心上车。'

  if (score >= 85) {
    grade = 'S'
    riskLevel = 'low'
    recommendation = '强烈推荐上车'
    summary = '车主社区信用极高、履约记录优秀，属于高可信优质车主。'
  } else if (score >= 70) {
    grade = 'A'
    riskLevel = 'low'
    recommendation = '推荐上车'
    summary = '车主信用良好且无违规记录，可放心按协议上车。'
  } else if (score >= 50) {
    grade = 'B'
    riskLevel = 'low'
    recommendation = '正常可上车'
    summary = '车主信用处于正常区间，建议核对协议条款与周期后按计划付款。'
  } else if (score >= 35) {
    grade = 'C'
    riskLevel = 'medium'
    recommendation = '建议核实后上车'
    summary = '车主存在历史取消或异常记录，请先沟通确认交付方式并优先使用分批付款。'
  } else {
    grade = 'D'
    riskLevel = 'high'
    recommendation = '高风险，不建议上车'
    summary = '车主存在较多违约或异常记录，建议优先选择更高等级车次。'
  }

  const driverReminders: string[] = [
    `当前车主信用评级为 ${grade} 级（${score} 分），平台已向成员展示「${recommendation}」提示。`,
    '请确保填写的开车时间、结束周期、发放方式准确无误；车满开车后协议与周期将写入区块链存证。',
  ]
  if (score < 75) {
    driverReminders.push('按时履约发车、保持联系方式畅通并减少取消车次，可稳步提升您的车主信用等级。')
  }
  if (input.cancelledRides > 0) {
    driverReminders.push(`系统检测到您历史有 ${input.cancelledRides} 次取消车次记录，频繁取消会显著拉低信用评级。`)
  }
  if (input.badReports > 0) {
    driverReminders.push(`账号存在 ${input.badReports} 条历史异常报告，请务必按协议交付，避免引发纠纷。`)
  }

  return { score, grade, riskLevel, recommendation, summary, driverReminders }
}

// ---------- 拼车支付链接生成（LDC / 常规收款方式，不含加密货币） ----------

export type CarpoolPaymentMethod = 'ldc' | 'alipay_redpacket' | 'alipay' | 'wechat' | 'custom_link'

const METHOD_LABEL: Record<CarpoolPaymentMethod, string> = {
  ldc: 'LINUX DO Credit (LDC)',
  alipay_redpacket: '人民币 · 支付宝口令红包（脱离平台监管）',
  alipay: '支付宝',
  wechat: '微信支付',
  custom_link: '自定义收款链接',
}

export function isCarpoolPaymentMethod(v: string): v is CarpoolPaymentMethod {
  return v in METHOD_LABEL
}

export type CarpoolPaymentLinkResult = {
  url: string
  method: CarpoolPaymentMethod
  methodLabel: string
  currency: string
  amount: string
  target: string
  orderMemo: string
}

/**
 * 车主发起拼车后自动生成标准化的成员付款链接：
 * - 若收款方提供以 https:// 开头的直付链接（如 LDC 个人收款链接 / 爱发电 / 支付宝链接等），自动附加订单备注参数；
 * - 否则生成 DO Exchange 站内拼车支付页链接，展示收款账号、单人车费与唯一订单备注。
 */
export function buildCarpoolPaymentLink(input: {
  origin?: string
  method: string
  target: string
  amount: string
  currency?: string
  rideId: string
  ldcBase?: string
}): CarpoolPaymentLinkResult {
  const method: CarpoolPaymentMethod = isCarpoolPaymentMethod(input.method) ? input.method : 'ldc'
  const currency = (input.currency || (method === 'ldc' ? 'LDC' : 'CNY')).trim().toUpperCase().slice(0, 12)
  const numAmount = Number.parseFloat(input.amount)
  const amount = Number.isFinite(numAmount) && numAmount > 0 ? String(Number(numAmount.toFixed(2))) : '0'
  const target = input.target.trim()
  const orderMemo = `DO-CAR-${input.rideId.slice(0, 8).toUpperCase()}`
  const baseOrigin = (input.origin || '').replace(/\/+$/, '')

  let url = ''
  if (/^https?:\/\//i.test(target)) {
    try {
      const parsed = new URL(target)
      if (!parsed.searchParams.has('memo')) parsed.searchParams.set('memo', orderMemo)
      if (amount !== '0' && !parsed.searchParams.has('amount')) parsed.searchParams.set('amount', amount)
      url = parsed.toString()
    } catch {
      url = target
    }
  } else if (method === 'ldc') {
    const ldcRoot = (input.ldcBase || 'https://credit.linux.do').replace(/\/+$/, '')
    const qs = new URLSearchParams({
      to: target,
      amount,
      memo: orderMemo,
    })
    url = `${ldcRoot}/transfer?${qs.toString()}`
  } else {
    url = `${baseOrigin}/#carpool?pay=${encodeURIComponent(input.rideId)}&memo=${encodeURIComponent(orderMemo)}`
  }

  return {
    url,
    method,
    methodLabel: METHOD_LABEL[method],
    currency,
    amount,
    target,
    orderMemo,
  }
}


export type PaymentPlanType = 'full' | 'weekly' | 'biweekly' | 'monthly' | 'custom'

export type PaymentInstallment = {
  index: number
  due_date: string
  amount: string
  currency: string
  url: string
  memo: string
}

function formatDateIso(ms: number): string {
  const d = new Date(ms)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 根据总车费、订阅起止时间与分期模式（一次性 / 按周 / 每两周 / 按月 / 自定义期数）
 * 自动生成每期付款金额、付款日期与独立 LINUX DO Credit / 收款支付链接。
 */
export function buildInstallmentPaymentSchedule(input: {
  origin?: string
  method: string
  target: string
  totalAmount: string
  currency?: string
  rideId: string
  planType?: string
  installmentCount?: number
  periodStart?: string
  periodEnd?: string
  ldcBase?: string
  nowMs?: number
}): { planType: PaymentPlanType; installmentCount: number; schedule: PaymentInstallment[] } {
  const planType: PaymentPlanType =
    input.planType === 'weekly' ||
    input.planType === 'biweekly' ||
    input.planType === 'monthly' ||
    input.planType === 'custom'
      ? input.planType
      : 'full'

  const DAY_MS = 24 * 60 * 60 * 1000
  const startMs = input.periodStart && Number.isFinite(Date.parse(input.periodStart))
    ? Date.parse(input.periodStart)
    : (input.nowMs ?? Date.now())
  const endMs = input.periodEnd && Number.isFinite(Date.parse(input.periodEnd))
    ? Date.parse(input.periodEnd)
    : startMs + 30 * DAY_MS
  const spanDays = Math.max(1, Math.round((endMs - startMs) / DAY_MS))

  let count = 1
  let stepDays = 0
  if (planType === 'weekly') {
    stepDays = 7
    count = Math.max(2, Math.min(12, Math.round(spanDays / 7) || 4))
  } else if (planType === 'biweekly') {
    stepDays = 14
    count = Math.max(2, Math.min(12, Math.round(spanDays / 14) || 2))
  } else if (planType === 'monthly') {
    stepDays = 30
    count = Math.max(2, Math.min(12, Math.round(spanDays / 30) || 3))
  } else if (planType === 'custom') {
    count = Math.max(2, Math.min(12, Math.round(Number(input.installmentCount ?? 2)) || 2))
    stepDays = Math.max(1, Math.floor(spanDays / count))
  }

  const totalNum = Number.parseFloat(input.totalAmount)
  const totalCents = Number.isFinite(totalNum) && totalNum > 0 ? Math.round(totalNum * 100) : 0
  const baseCents = Math.floor(totalCents / count)
  const remainder = totalCents - baseCents * count
  const currency = (input.currency || (input.method === 'ldc' ? 'LDC' : 'CNY')).trim().toUpperCase().slice(0, 12)

  const schedule: PaymentInstallment[] = []
  for (let i = 0; i < count; i++) {
    const cents = i === count - 1 ? baseCents + remainder : baseCents
    const amtStr = String(Number((cents / 100).toFixed(2)))
    const dueMs = startMs + i * stepDays * DAY_MS
    const dueDate = formatDateIso(dueMs)
    const perRideId = count > 1 ? `${input.rideId.slice(0, 8)}-P${i + 1}` : input.rideId
    const link = buildCarpoolPaymentLink({
      origin: input.origin,
      method: input.method,
      target: input.target,
      amount: amtStr,
      currency,
      rideId: perRideId,
      ldcBase: input.ldcBase,
    })
    schedule.push({
      index: i + 1,
      due_date: dueDate,
      amount: amtStr,
      currency,
      url: link.url,
      memo: count > 1 ? `DO-CAR-${input.rideId.slice(0, 8).toUpperCase()}-P${i + 1}` : link.orderMemo,
    })
  }

  return { planType, installmentCount: count, schedule }
}


// ---------- 敏感数据 AES-256-GCM 加密（用于支付宝口令红包等高敏凭据） ----------

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret || 'do-exchange-aes-fallback-key'))
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

function bytesToB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function encryptSensitiveText(secret: string, plaintext: string): Promise<{ cipher: string; iv: string }> {
  const key = await deriveAesKey(secret)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const enc = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  )
  return { cipher: bytesToB64(new Uint8Array(enc)), iv: bytesToB64(iv) }
}

export async function decryptSensitiveText(secret: string, cipherB64: string, ivB64: string): Promise<string | null> {
  try {
    const key = await deriveAesKey(secret)
    const iv = b64ToBytes(ivB64)
    const cipher = b64ToBytes(cipherB64)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      key,
      cipher as unknown as BufferSource,
    )
    return new TextDecoder().decode(plain)
  } catch {
    return null
  }
}
