// DO Exchange 拼车核心模块：独立产品池、管理员费率与参数配置、车主信用评级、随机/自选上车、协议 Diff 区块链存证与自动支付链接
import type { Hono } from 'hono'
import type { AppEnv } from './index'
import { computeTrust } from './trust'
import { dispatchUserNotify } from './extras'
import {
  appendAgreementBlock,
  buildCarpoolPaymentLink,
  buildInstallmentPaymentSchedule,
  decryptSensitiveText,
  type PaymentInstallment,
  diffAgreement,
  evaluateDriverCredit,
  GENESIS_PREV_HASH,
  isCarpoolPaymentMethod,
  sha256Hex,
  signMatchToken,
  verifyAgreementChain,
  verifyMatchToken,
  type AgreementDiffLine,
  type ChainBlockRow,
  type DriverCreditEvaluation,
} from './agreement-chain'

export type CarpoolParamField = {
  key: string
  label: string
  type: 'text' | 'date' | 'select' | 'number'
  required?: boolean
  options?: string[]
  placeholder?: string
}

type CarpoolProductRow = {
  id: string
  key: string
  name: string
  description: string
  category: string
  driver_fee_cents: number
  rider_fee_cents: number
  standard_agreement: string
  param_schema: string
  min_trust_pick: number
  min_driver_trust_level?: number
  default_currency: string
  platform_penalty_cents?: number
  low_credit_bond_cents?: number
  apply_deposit_cents?: number
  active: number
  created_by: number | null
  created_at: number
  updated_at: number
}

type CarpoolRideRow = {
  id: string
  product_id: string
  driver_id: number
  title: string
  total_seats: number
  occupied_seats: number
  status: 'open' | 'full' | 'departed' | 'completed' | 'cancelled'
  custom_params: string
  standard_agreement_snapshot: string
  agreement_text: string
  agreement_diff: string
  agreement_modified: number
  driver_agreed_at: number
  driver_fee_cents: number
  rider_fee_cents: number
  price_per_seat: string
  price_currency: string
  payment_method: string
  payment_target: string
  payment_link: string
  payment_plan_type?: string
  installment_count?: number
  payment_schedule?: string
  contact_info: string
  period_start: string
  period_end: string
  subscription_cycle: string
  delivery_method: string
  credit_score_snapshot: number
  credit_grade_snapshot: string
  departed_at: number | null
  departure_block_hash: string | null
  agreement_version?: number
  delivery_note?: string
  delivered_at?: number | null
  completed_at?: number | null
  driver_bond_cents?: number
  driver_bond_status?: string
  require_approval?: number
  created_at: number
  updated_at: number
  driver_username?: string
  driver_avatar?: string | null
  driver_trust_level?: number
  product_name?: string
}

type CarpoolMemberRow = {
  id: string
  ride_id: string
  user_id: number
  seat_no: number
  match_mode: 'random' | 'manual'
  status: string
  agreed_at: number
  agreed_agreement_hash: string
  rider_fee_cents: number
  payment_status: 'unpaid' | 'submitted' | 'confirmed'
  payment_ref: string | null
  payment_amount: string | null
  contact_note: string
  needs_reconsent?: number
  delivery_confirmed_at?: number | null
  driver_penalty_cents?: number
  platform_penalty_cents?: number
  redpacket_cipher?: string | null
  redpacket_iv?: string | null
  redpacket_submitted_at?: number | null
  redpacket_confirmed_at?: number | null
  joined_at: number
  updated_at: number
  username?: string
  avatar_url?: string | null
  trust_level?: number
}

const DEFAULT_PARAM_SCHEMA: CarpoolParamField[] = [
  { key: 'period_start', label: '预计开车时间', type: 'date', required: true, placeholder: '例如 2026-12-01' },
  { key: 'period_end', label: '订阅结束周期', type: 'date', required: true, placeholder: '例如 2027-01-01' },
  {
    key: 'subscription_cycle',
    label: '订阅周期',
    type: 'select',
    required: true,
    options: ['月付', '季付', '半年付', '年付'],
  },
  {
    key: 'delivery_method',
    label: '发放方式',
    type: 'select',
    required: true,
    options: ['家庭组邀请', '独享子账号', '镜像/API 分发', '其他（见协议说明）'],
  },
]

const DEFAULT_STANDARD_AGREEMENT = [
  '1. 车主承诺所提供的订阅权益真实有效，并在约定开车时间后 24 小时内完成发放。',
  '2. 拼车成员须在约定时间内通过平台生成的支付链接向车主支付对应费用，不得恶意跳车或外泄共享凭据。',
  '3. 若在订阅周期内出现非成员原因导致的服务中断，车主应按剩余天数折算退款或提供替代方案。',
  '4. 车满发车后，本协议正文、修改差异及订阅起止周期将写入 DO Exchange 区块链存证，作为双方履约凭证。',
].join('\n')

function normKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function sanitizeParamSchema(raw: unknown): CarpoolParamField[] {
  if (!Array.isArray(raw)) return DEFAULT_PARAM_SCHEMA
  const out: CarpoolParamField[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const key = String(o.key ?? '').trim().slice(0, 40)
    const label = String(o.label ?? '').trim().slice(0, 40)
    if (!key || !label || seen.has(key)) continue
    seen.add(key)
    const type = o.type === 'date' || o.type === 'select' || o.type === 'number' ? o.type : 'text'
    const options = Array.isArray(o.options)
      ? o.options.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
      : undefined
    out.push({
      key,
      label,
      type,
      required: Boolean(o.required),
      ...(options?.length ? { options } : {}),
      ...(typeof o.placeholder === 'string' && o.placeholder.trim() ? { placeholder: o.placeholder.trim().slice(0, 80) } : {}),
    })
  }
  return out.length ? out : DEFAULT_PARAM_SCHEMA
}

async function getDriverCredit(db: D1Database, userId: number): Promise<DriverCreditEvaluation> {
  const [trust, userRow, rideStats, shareStats, reviewStats] = await Promise.all([
    computeTrust(db, userId).catch(() => null),
    db.prepare('SELECT trust_level FROM users WHERE id = ?').bind(userId).first<{ trust_level: number }>(),
    db
      .prepare(
        `SELECT
          SUM(CASE WHEN status IN ('departed', 'completed') THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
         FROM carpool_rides WHERE driver_id = ?`,
      )
      .bind(userId)
      .first<{ completed: number | null; cancelled: number | null }>(),
    db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM codes WHERE sharer_id = ?) AS shares,
          (SELECT COUNT(*) FROM reports r JOIN claims cl ON cl.id = r.claim_id JOIN codes co ON co.id = cl.code_id WHERE co.sharer_id = ? AND r.status = 'confirmed') AS bad_reports`,
      )
      .bind(userId, userId)
      .first<{ shares: number | null; bad_reports: number | null }>(),
    db
      .prepare('SELECT COUNT(*) AS cnt, AVG(rating) AS avg_r FROM carpool_reviews WHERE target_user_id = ?')
      .bind(userId)
      .first<{ cnt: number | null; avg_r: number | null }>()
      .catch(() => null),
  ])

  const trustLevel = userRow?.trust_level ?? 0
  const trustScore = trust?.score ?? (trustLevel >= 3 ? 75 : trustLevel >= 2 ? 65 : 50)
  return evaluateDriverCredit({
    trustScore,
    trustLevel,
    completedRides: Number(rideStats?.completed ?? 0),
    cancelledRides: Number(rideStats?.cancelled ?? 0),
    totalShares: Number(shareStats?.shares ?? 0),
    badReports: Number(shareStats?.bad_reports ?? 0),
    avgRating: reviewStats?.avg_r ?? null,
    reviewCount: Number(reviewStats?.cnt ?? 0),
  })
}

async function getUserTrustScore(db: D1Database, userId: number, trustLevel: number): Promise<number> {
  const trust = await computeTrust(db, userId).catch(() => null)
  if (trust) return trust.score
  return trustLevel >= 3 ? 75 : trustLevel >= 2 ? 65 : 50
}

function hmacSecretOf(env: AppEnv['Bindings']): string {
  return env.LINUXDO_CLIENT_SECRET || env.LDC_CLIENT_SECRET || ''
}

function serializeProduct(row: CarpoolProductRow, openRides = 0) {
  return {
    ...row,
    active: Boolean(row.active),
    param_schema: safeJsonParse<CarpoolParamField[]>(row.param_schema, DEFAULT_PARAM_SCHEMA),
    open_rides: openRides,
  }
}

async function buildPrevHashLookup(db: D1Database, blocks: ChainBlockRow[]): Promise<Map<number, string>> {
  const map = new Map<number, string>()
  for (const b of blocks) {
    if (b.block_index <= 1) {
      map.set(b.block_index, GENESIS_PREV_HASH)
    } else {
      const prev = await db
        .prepare('SELECT block_hash FROM agreement_chain_blocks WHERE block_index < ? ORDER BY block_index DESC LIMIT 1')
        .bind(b.block_index)
        .first<{ block_hash: string }>()
      map.set(b.block_index, prev?.block_hash ?? GENESIS_PREV_HASH)
    }
  }
  return map
}

export function mountCarpool(app: Hono<AppEnv>, admin: Hono<AppEnv>) {
  // ---------- 1. 拼车独立产品池 ----------
  app.get('/carpool/products', async (c) => {
    const u = c.get('user')
    const [prodsRes, countsRes] = await Promise.all([
      c.env.DB.prepare('SELECT * FROM carpool_products WHERE active = 1 ORDER BY created_at DESC').all<CarpoolProductRow>(),
      c.env.DB.prepare(
        `SELECT product_id, COUNT(*) AS cnt FROM carpool_rides WHERE status = 'open' GROUP BY product_id`,
      ).all<{ product_id: string; cnt: number }>(),
    ])
    const countMap = new Map((countsRes.results ?? []).map((r) => [r.product_id, Number(r.cnt)]))
    const [userTrustScore, myDriverCredit] = u
      ? await Promise.all([getUserTrustScore(c.env.DB, u.id, u.trust_level), getDriverCredit(c.env.DB, u.id)])
      : [0, null]

    const products = (prodsRes.results ?? []).map((p) => {
      const base = serializeProduct(p, countMap.get(p.id) ?? 0)
      return {
        ...base,
        min_driver_trust_level: Number(p.min_driver_trust_level ?? 2),
        apply_deposit_cents: Number(p.apply_deposit_cents ?? 500),
        can_drive: Boolean(u && (u.is_admin || u.trust_level >= Number(p.min_driver_trust_level ?? 2))),
        can_free_pick: Boolean(u && (u.is_admin || userTrustScore >= p.min_trust_pick)),
      }
    })

    return c.json({
      products,
      user_trust_score: userTrustScore,
      my_driver_credit: myDriverCredit,
    })
  })

  // 用户提交新拼车产品申请（管理员审核通过后进入拼车产品池）
  app.post('/carpool/product-requests', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录后再提交拼车产品申请' }, 401)
    const body = await c.req
      .json<{ name?: string; description?: string; suggested_params?: string }>()
      .catch(() => null)
    const name = (body?.name ?? '').trim()
    const description = (body?.description ?? '').trim().slice(0, 300)
    const suggestedParams = (body?.suggested_params ?? '').trim().slice(0, 300)
    if (!name || name.length > 50) {
      return c.json({ error: 'invalid_name', message: '产品名称需在 1-50 字之间' }, 400)
    }
    const key = normKey(name)
    const exists = await c.env.DB.prepare('SELECT id FROM carpool_products WHERE key = ?').bind(key).first()
    if (exists) return c.json({ error: 'already_exists', message: '拼车产品池里已经有这个产品了' }, 409)

    const pendingCount = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM carpool_product_requests WHERE user_id = ? AND status = 'pending'`,
    )
      .bind(u.id)
      .first<{ cnt: number }>()
    if ((pendingCount?.cnt ?? 0) >= 3) {
      return c.json({ error: 'too_many_requests', message: '最多同时保留 3 条待审核的拼车产品申请' }, 429)
    }

    const id = crypto.randomUUID()
    const ts = Date.now()
    await c.env.DB.prepare(
      `INSERT INTO carpool_product_requests (id, user_id, name, key, description, suggested_params, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    )
      .bind(id, u.id, name, key, description, suggestedParams, ts)
      .run()

    return c.json({ ok: true, id })
  })

  // ---------- 2. 车次列表与详情 ----------
  app.get('/carpool/rides', async (c) => {
    const u = c.get('user')
    const productId = (c.req.query('product_id') ?? '').trim()
    const status = (c.req.query('status') ?? 'open').trim()

    const where: string[] = []
    const binds: unknown[] = []
    if (productId) {
      where.push('r.product_id = ?')
      binds.push(productId)
    }
    if (status && status !== 'all') {
      where.push('r.status = ?')
      binds.push(status)
    }
    const sql = `
      SELECT r.*, u.username AS driver_username, u.avatar_url AS driver_avatar, u.trust_level AS driver_trust_level,
             p.name AS product_name, p.min_trust_pick
      FROM carpool_rides r
      JOIN users u ON u.id = r.driver_id
      JOIN carpool_products p ON p.id = r.product_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY r.credit_score_snapshot DESC, r.created_at DESC
      LIMIT 60
    `
    const rows = (await c.env.DB.prepare(sql).bind(...binds).all<CarpoolRideRow & { min_trust_pick: number }>()).results ?? []
    const userTrustScore = u ? await getUserTrustScore(c.env.DB, u.id, u.trust_level) : 0

    const joinedSet = new Set<string>()
    if (u && rows.length) {
      const mRes = await c.env.DB.prepare('SELECT ride_id FROM carpool_members WHERE user_id = ?')
        .bind(u.id)
        .all<{ ride_id: string }>()
      for (const m of mRes.results ?? []) joinedSet.add(m.ride_id)
    }

    // 去重批量计算车主信用，避免同车主多车次重复查询
    const uniqueDrivers = [...new Set(rows.map((r) => r.driver_id))]
    const creditEntries = await Promise.all(
      uniqueDrivers.map(async (did) => [did, await getDriverCredit(c.env.DB, did)] as const),
    )
    const creditMap = new Map<number, DriverCreditEvaluation>(creditEntries)

    const rides = rows.map((r) => {
      const credit = creditMap.get(r.driver_id)!
      const isParticipant = Boolean(u && (u.id === r.driver_id || joinedSet.has(r.id) || u.is_admin))
      const canFreePick = Boolean(u && (u.is_admin || userTrustScore >= (r.min_trust_pick ?? 60)))
      const diffLines = safeJsonParse<AgreementDiffLine[]>(r.agreement_diff, [])
      return {
        id: r.id,
        product_id: r.product_id,
        product_name: r.product_name,
        driver_id: r.driver_id,
        driver_username: isParticipant ? r.driver_username : null,
        driver_avatar: r.driver_avatar,
        driver_trust_level: r.driver_trust_level,
        title: r.title,
        total_seats: r.total_seats,
        occupied_seats: r.occupied_seats,
        remaining_seats: Math.max(0, r.total_seats - r.occupied_seats),
        status: r.status,
        custom_params: safeJsonParse<Record<string, string>>(r.custom_params, {}),
        agreement_modified: Boolean(r.agreement_modified),
        agreement_diff_summary: {
          added: diffLines.filter((l) => l.type === 'add').length,
          removed: diffLines.filter((l) => l.type === 'remove').length,
        },
        driver_fee_cents: r.driver_fee_cents,
        rider_fee_cents: r.rider_fee_cents,
        price_per_seat: r.price_per_seat,
        price_currency: r.price_currency,
        payment_method: r.payment_method,
        require_approval: Boolean(r.require_approval),
        payment_plan_type: r.payment_plan_type ?? 'full',
        installment_count: Number(r.installment_count ?? 1),
        period_start: r.period_start,
        period_end: r.period_end,
        subscription_cycle: r.subscription_cycle,
        delivery_method: r.delivery_method,
        departed_at: r.departed_at,
        departure_block_hash: r.departure_block_hash,
        created_at: r.created_at,
        driver_credit: credit,
        is_participant: isParticipant,
        can_free_pick: canFreePick,
        min_trust_pick: r.min_trust_pick ?? 60,
        contact_info: isParticipant ? r.contact_info : null,
        payment_link: isParticipant ? r.payment_link : null,
      }
    })

    return c.json({ rides, user_trust_score: userTrustScore })
  })

  app.get('/carpool/rides/:id', async (c) => {
    const u = c.get('user')
    const id = c.req.param('id')
    const row = await c.env.DB.prepare(
      `SELECT r.*, u.username AS driver_username, u.avatar_url AS driver_avatar, u.trust_level AS driver_trust_level,
              p.name AS product_name, p.min_trust_pick, p.param_schema, p.platform_penalty_cents, p.low_credit_bond_cents, p.apply_deposit_cents
       FROM carpool_rides r
       JOIN users u ON u.id = r.driver_id
       JOIN carpool_products p ON p.id = r.product_id
       WHERE r.id = ?`,
    )
      .bind(id)
      .first<CarpoolRideRow & { min_trust_pick: number; param_schema: string; platform_penalty_cents?: number; low_credit_bond_cents?: number; apply_deposit_cents?: number }>()

    if (!row) return c.json({ error: 'not_found', message: '这趟拼车不存在' }, 404)

    const [membersRes, blocksRes, credit] = await Promise.all([
      c.env.DB.prepare(
        `SELECT m.*, u.username, u.avatar_url, u.trust_level
         FROM carpool_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.ride_id = ? AND m.status NOT IN ('left', 'kicked', 'rejected')
         ORDER BY m.seat_no ASC, m.joined_at ASC`,
      )
        .bind(id)
        .all<CarpoolMemberRow>(),
      c.env.DB.prepare(
        `SELECT * FROM agreement_chain_blocks WHERE ride_id = ? ORDER BY block_index ASC`,
      )
        .bind(id)
        .all<ChainBlockRow>(),
      getDriverCredit(c.env.DB, row.driver_id),
    ])

    const allMembers = membersRes.results ?? []
    const activeMembers = allMembers.filter((m) => m.status !== 'pending_approval')
    const pendingApplicants = allMembers.filter((m) => m.status === 'pending_approval')
    const isDriver = Boolean(u && u.id === row.driver_id)
    const isMember = Boolean(u && activeMembers.some((m) => m.user_id === u.id))
    const isPendingApplicant = Boolean(u && pendingApplicants.some((m) => m.user_id === u.id))
    const isParticipant = Boolean(isDriver || isMember || u?.is_admin)
    const members = activeMembers
    const userTrustScore = u ? await getUserTrustScore(c.env.DB, u.id, u.trust_level) : 0
    const canFreePick = Boolean(u && (u.is_admin || userTrustScore >= (row.min_trust_pick ?? 60)))

    const blocks = blocksRes.results ?? []
    const prevHashByIndex = await buildPrevHashLookup(c.env.DB, blocks)
    const chainCheck = await verifyAgreementChain(blocks, {
      checkPrevLink: false,
      prevHashByIndex,
      hmacSecret: hmacSecretOf(c.env),
    })

    const reviewsRes = await c.env.DB.prepare(
      `SELECT r.*, su.username AS reviewer_username, tu.username AS target_username
       FROM carpool_reviews r
       JOIN users su ON su.id = r.reviewer_id
       JOIN users tu ON tu.id = r.target_user_id
       WHERE r.ride_id = ? ORDER BY r.created_at DESC`,
    )
      .bind(id)
      .all()
      .catch(() => ({ results: [] }))
    const pendingReconsentCount = members.filter((m) => Boolean(m.needs_reconsent)).length
    const myMember = u ? members.find((m) => m.user_id === u.id) : null

    return c.json({
      ride: {
        ...row,
        custom_params: safeJsonParse<Record<string, string>>(row.custom_params, {}),
        param_schema: safeJsonParse<CarpoolParamField[]>(row.param_schema, DEFAULT_PARAM_SCHEMA),
        agreement_diff: safeJsonParse<AgreementDiffLine[]>(row.agreement_diff, []),
        agreement_modified: Boolean(row.agreement_modified),
        remaining_seats: Math.max(0, row.total_seats - row.occupied_seats),
        driver_username: isParticipant ? row.driver_username : null,
        contact_info: isParticipant ? (row.driver_username ?? null) : null,
        payment_target: isParticipant ? row.payment_target : null,
        payment_link: isParticipant ? row.payment_link : null,
        payment_plan_type: row.payment_plan_type ?? 'full',
        installment_count: Number(row.installment_count ?? 1),
        payment_schedule: isParticipant ? safeJsonParse<PaymentInstallment[]>(row.payment_schedule, []) : [],
        require_approval: Boolean(row.require_approval),
        apply_deposit_cents: Number(row.apply_deposit_cents ?? 500),
        platform_penalty_cents: Number(row.platform_penalty_cents ?? 500),
        low_credit_bond_cents: Number(row.low_credit_bond_cents ?? 2000),
      },
      driver_credit: credit,
      // 隐私隔离：仅车主与管理员可见全部成员列表并解密口令红包；普通成员只返回自身记录且不泄露密文
      members: await Promise.all(
        (isDriver || u?.is_admin ? members : members.filter((m) => u && m.user_id === u.id)).map(async (m) => {
          const { redpacket_cipher, redpacket_iv, ...safeM } = m
          let redpacket_passcode: string | null = null
          if ((isDriver || u?.is_admin) && redpacket_cipher && redpacket_iv) {
            redpacket_passcode = await decryptSensitiveText(hmacSecretOf(c.env), redpacket_cipher, redpacket_iv)
          }
          return {
            ...safeM,
            contact_note: '',
            redpacket_submitted: Boolean(m.redpacket_submitted_at),
            redpacket_passcode,
          }
        }),
      ),
      pending_applicants: isDriver || u?.is_admin ? pendingApplicants : [],
      is_pending_applicant: isPendingApplicant,
      reviews: reviewsRes.results ?? [],
      pending_reconsent_count: pendingReconsentCount,
      my_needs_reconsent: Boolean(myMember?.needs_reconsent),
      my_delivery_confirmed: Boolean(myMember?.delivery_confirmed_at),
      chain_blocks: blocks,
      chain_verified: chainCheck,
      is_driver: isDriver,
      is_member: isMember,
      can_free_pick: canFreePick,
      user_trust_score: userTrustScore,
    })
  })

  // ---------- 3. 车主发起拼车 ----------
  app.post('/carpool/rides', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录后再发起拼车' }, 401)

    const body = await c.req
      .json<{
        product_id?: string
        title?: string
        total_seats?: number
        agreed_standard?: boolean
        agreement_text?: string
        custom_params?: Record<string, string>
        price_per_seat?: string
        price_currency?: string
        payment_method?: string
        payment_target?: string
        payment_plan_type?: string
        installment_count?: number
        contact_info?: string
        require_approval?: boolean
        period_start?: string
        period_end?: string
        subscription_cycle?: string
        delivery_method?: string
      }>()
      .catch(() => null)

    if (!body?.product_id) return c.json({ error: 'invalid_product', message: '请选择拼车产品' }, 400)
    if (!body.agreed_standard) {
      return c.json({ error: 'agreement_required', message: '发起拼车前必须先同意产品标准协议' }, 400)
    }

    const product = await c.env.DB.prepare('SELECT * FROM carpool_products WHERE id = ? AND active = 1')
      .bind(body.product_id)
      .first<CarpoolProductRow>()
    if (!product) return c.json({ error: 'not_found', message: '该拼车产品不存在或已下线' }, 404)

    const minDriverLv = Number(product.min_driver_trust_level ?? 2)
    if (!u.is_admin && u.trust_level < minDriverLv) {
      return c.json(
        {
          error: 'driver_trust_level_too_low',
          message: `该产品要求社区信任等级达到 ${minDriverLv} 级及以上才可发起拼车（您当前为 ${u.trust_level} 级）`,
        },
        403,
      )
    }

    const totalSeats = Math.round(Number(body.total_seats ?? 0))
    if (!Number.isFinite(totalSeats) || totalSeats < 1 || totalSeats > 50) {
      return c.json({ error: 'invalid_seats', message: '车位数量需在 1 到 50 之间' }, 400)
    }

    const title = (body.title ?? '').trim() || `${product.name} ${totalSeats}人车`
    // 禁止站外联系方式：统一由系统自动填入车主的 LinuxDO 用户名
    const contactInfo = u.username

    const schema = safeJsonParse<CarpoolParamField[]>(product.param_schema, DEFAULT_PARAM_SCHEMA)
    const customParams: Record<string, string> = {}
    for (const f of schema) {
      const val = String(body.custom_params?.[f.key] ?? '').trim().slice(0, 200)
      if (f.required && !val) {
        return c.json({ error: 'missing_param', message: `请填写必填参数「${f.label}」` }, 400)
      }
      if (val) customParams[f.key] = val
    }

    const periodStart = (body.period_start ?? customParams.period_start ?? '').trim().slice(0, 60)
    const periodEnd = (body.period_end ?? customParams.period_end ?? '').trim().slice(0, 60)
    const subscriptionCycle = (body.subscription_cycle ?? customParams.subscription_cycle ?? '').trim().slice(0, 60)
    const deliveryMethod = (body.delivery_method ?? customParams.delivery_method ?? '').trim().slice(0, 60)

    const standardText = product.standard_agreement || DEFAULT_STANDARD_AGREEMENT
    const finalAgreement = (body.agreement_text ?? '').trim() || standardText
    const diff = diffAgreement(standardText, finalAgreement)

    const pricePerSeat = String(body.price_per_seat ?? '').trim()
    const paymentMethod = isCarpoolPaymentMethod(body.payment_method ?? '') ? body.payment_method! : 'ldc'
    const priceCurrency = (
      body.price_currency ||
      product.default_currency ||
      (paymentMethod === 'ldc' ? 'LDC' : 'CNY')
    )
      .trim()
      .toUpperCase()
      .slice(0, 12)
    let paymentTarget = (body.payment_target ?? '').trim().slice(0, 300)
    if ((priceCurrency === 'LDC' || paymentMethod === 'ldc') && !paymentTarget) {
      const prefRow = await c.env.DB.prepare('SELECT ldc_receive_target, tip_url FROM user_prefs WHERE user_id = ?')
        .bind(u.id)
        .first<{ ldc_receive_target: string | null; tip_url: string | null }>()
        .catch(() => null)
      paymentTarget = (prefRow?.ldc_receive_target || prefRow?.tip_url || '').trim().slice(0, 300)
    }
    if ((priceCurrency === 'LDC' || paymentMethod === 'ldc') && !paymentTarget) {
      return c.json(
        { error: 'ldc_target_required', message: '选择 LDC 收款时，请先在「我的 → 统一 LDC 收款设置」填写，或在此输入您的 LINUX DO Credit 收款信息' },
        400,
      )
    }
    const finalPaymentTarget = paymentTarget || u.username
    const finalRequireApproval = paymentMethod === 'alipay_redpacket' ? 1 : body.require_approval ? 1 : 0

    const rideId = crypto.randomUUID()
    const origin = new URL(c.req.url).origin
    const payInfo = buildCarpoolPaymentLink({
      origin,
      method: paymentMethod,
      target: finalPaymentTarget,
      amount: pricePerSeat || '0',
      currency: priceCurrency,
      rideId,
      ldcBase: c.env.LDC_BASE,
    })
    const plan = buildInstallmentPaymentSchedule({
      origin,
      method: paymentMethod,
      target: finalPaymentTarget,
      totalAmount: pricePerSeat || '0',
      currency: priceCurrency,
      rideId,
      planType: body.payment_plan_type,
      installmentCount: body.installment_count,
      periodStart,
      periodEnd,
      ldcBase: c.env.LDC_BASE,
    })

    const credit = await getDriverCredit(c.env.DB, u.id)
    const ts = Date.now()

    await c.env.DB.prepare(
      `INSERT INTO carpool_rides (
        id, product_id, driver_id, title, total_seats, occupied_seats, status,
        custom_params, standard_agreement_snapshot, agreement_text, agreement_diff, agreement_modified,
        driver_agreed_at, driver_fee_cents, rider_fee_cents,
        price_per_seat, price_currency, payment_method, payment_target, payment_link,
        contact_info, period_start, period_end, subscription_cycle, delivery_method,
        credit_score_snapshot, credit_grade_snapshot, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        rideId,
        product.id,
        u.id,
        title.slice(0, 80),
        totalSeats,
        JSON.stringify(customParams),
        standardText,
        finalAgreement,
        JSON.stringify(diff.lines),
        diff.modified ? 1 : 0,
        ts,
        product.driver_fee_cents,
        product.rider_fee_cents,
        payInfo.amount,
        payInfo.currency,
        payInfo.method,
        finalPaymentTarget,
        payInfo.url,
        contactInfo,
        periodStart,
        periodEnd,
        subscriptionCycle,
        deliveryMethod,
        credit.score,
        credit.grade,
        ts,
        ts,
      )
      .run()

    await c.env.DB.prepare(
      `UPDATE carpool_rides SET payment_plan_type = ?, installment_count = ?, payment_schedule = ?, require_approval = ? WHERE id = ?`,
    )
      .bind(plan.planType, plan.installmentCount, JSON.stringify(plan.schedule), finalRequireApproval, rideId)
      .run()
      .catch(() => {})

    const needBond = (credit.grade === 'C' || credit.grade === 'D') && Number(product.low_credit_bond_cents ?? 2000) > 0
    if (needBond) {
      await c.env.DB.prepare(
        `UPDATE carpool_rides SET driver_bond_cents = ?, driver_bond_status = 'pending' WHERE id = ?`,
      )
        .bind(Number(product.low_credit_bond_cents ?? 2000), rideId)
        .run()
        .catch(() => {})
    }

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'ride_created',
        rideId,
        productId: product.id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          title,
          product_name: product.name,
          driver_id: u.id,
          driver_username: u.username,
          total_seats: totalSeats,
          driver_fee_cents: product.driver_fee_cents,
          rider_fee_cents: product.rider_fee_cents,
          period_start: periodStart,
          period_end: periodEnd,
          subscription_cycle: subscriptionCycle,
          delivery_method: deliveryMethod,
          custom_params: customParams,
          price_per_seat: payInfo.amount,
          price_currency: payInfo.currency,
          payment_method: payInfo.method,
          agreement_modified: diff.modified,
          agreement_hash: await sha256Hex(finalAgreement),
          diff_summary: { added: diff.addedCount, removed: diff.removedCount },
          agreement_text: finalAgreement,
        },
      },
      hmacSecretOf(c.env),
    )

    return c.json({
      ok: true,
      ride_id: rideId,
      payment_link: payInfo,
      driver_credit: credit,
      chain_block: block,
    })
  })

  // 车主在未发车前修改协议（自动生成 Diff 并上链存证）
  app.patch('/carpool/rides/:id/agreement', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const ride = await c.env.DB.prepare('SELECT * FROM carpool_rides WHERE id = ?').bind(id).first<CarpoolRideRow>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) {
      return c.json({ error: 'forbidden', message: '只有车主可以修改本车协议' }, 403)
    }
    if (ride.status !== 'open') {
      return c.json({ error: 'locked', message: '发车后协议已锁定上链，无法修改' }, 409)
    }

    const body = await c.req.json<{ agreement_text?: string }>().catch(() => null)
    const nextText = (body?.agreement_text ?? '').trim()
    if (!nextText) return c.json({ error: 'empty_agreement', message: '协议内容不能为空' }, 400)

    const diff = diffAgreement(ride.standard_agreement_snapshot, nextText)
    const ts = Date.now()
    await c.env.DB.prepare(
      `UPDATE carpool_rides SET agreement_text = ?, agreement_diff = ?, agreement_modified = ?, agreement_version = COALESCE(agreement_version, 1) + 1, updated_at = ? WHERE id = ?`,
    )
      .bind(nextText, JSON.stringify(diff.lines), diff.modified ? 1 : 0, ts, id)
      .run()

    // 协议防偷梁换柱锁：已有成员上车时，标记全部已上车成员需重新签署新版协议 Diff，并站内通知
    const activeMembers = (
      await c.env.DB.prepare(
        `SELECT user_id FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(id)
        .all<{ user_id: number }>()
    ).results ?? []
    if (activeMembers.length > 0) {
      await c.env.DB.prepare(
        `UPDATE carpool_members SET needs_reconsent = 1, updated_at = ? WHERE ride_id = ? AND status NOT IN ('left', 'kicked')`,
      )
        .bind(ts, id)
        .run()
      const notice = `[拼车协议变更提醒 · ${ride.title}] 车主修订了本车协议（新增 ${diff.addedCount} 行 / 删减 ${diff.removedCount} 行）。为保障您的权益，请立即前往拼车详情核对高亮 Diff 并重新点击同意；全员重签前本车不会发车。`
      for (const m of activeMembers) {
        await c.env.DB.prepare(
          `INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type) VALUES (?, ?, ?, ?, ?, 'system_notice')`,
        )
          .bind(crypto.randomUUID(), u.id, m.user_id, notice, ts)
          .run()
          .catch(() => {})
        dispatchUserNotify(c.env.DB, m.user_id, '拼车协议已修改，请重新确认', notice)
      }
    }

    const block = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'agreement_amended',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          driver_id: u.id,
          agreement_hash: await sha256Hex(nextText),
          agreement_modified: diff.modified,
          diff_summary: { added: diff.addedCount, removed: diff.removedCount },
          agreement_text: nextText,
        },
      },
      hmacSecretOf(c.env),
    )

    return c.json({ ok: true, diff, chain_block: block })
  })

  // ---------- 4. 随机匹配车次（附带防绕过签名令牌） ----------
  app.post('/carpool/match', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录后再匹配车次' }, 401)
    const body = await c.req.json<{ product_id?: string }>().catch(() => null)
    if (!body?.product_id) return c.json({ error: 'invalid_product', message: '请选择要拼车的产品' }, 400)

    const candidates = (
      await c.env.DB.prepare(
        `SELECT r.*, u.username AS driver_username, u.avatar_url AS driver_avatar, u.trust_level AS driver_trust_level,
                p.name AS product_name
         FROM carpool_rides r
         JOIN users u ON u.id = r.driver_id
         JOIN carpool_products p ON p.id = r.product_id
         WHERE r.product_id = ? AND r.status = 'open' AND r.occupied_seats < r.total_seats AND r.driver_id != ?
           AND NOT EXISTS (SELECT 1 FROM carpool_members m WHERE m.ride_id = r.id AND m.user_id = ?)
         ORDER BY r.credit_score_snapshot DESC, r.created_at ASC
         LIMIT 20`,
      )
        .bind(body.product_id, u.id, u.id)
        .all<CarpoolRideRow>()
    ).results ?? []

    if (!candidates.length) {
      return c.json({ error: 'no_available_ride', message: '当前产品暂无可加入的空位车次，你可以自己发起拼车' }, 404)
    }

    const weights = candidates.map((r) => Math.max(10, r.credit_score_snapshot || 50))
    const totalW = weights.reduce((a, b) => a + b, 0)
    let pick = Math.random() * totalW
    let chosen = candidates[0]
    for (let i = 0; i < candidates.length; i++) {
      pick -= weights[i]
      if (pick <= 0) {
        chosen = candidates[i]
        break
      }
    }

    const [credit, matchToken] = await Promise.all([
      getDriverCredit(c.env.DB, chosen.driver_id),
      signMatchToken(hmacSecretOf(c.env), u.id, chosen.id),
    ])

    return c.json({
      match_token: matchToken,
      matched: {
        ...chosen,
        driver_username: null,
        custom_params: safeJsonParse<Record<string, string>>(chosen.custom_params, {}),
        agreement_diff: safeJsonParse<AgreementDiffLine[]>(chosen.agreement_diff, []),
        agreement_modified: Boolean(chosen.agreement_modified),
        remaining_seats: Math.max(0, chosen.total_seats - chosen.occupied_seats),
        driver_credit: credit,
        contact_info: null,
        payment_link: null,
      },
    })
  })

  // ---------- 5. 成员上车（防超卖原子占位 + 防低分绕过校验 + 车满自动发车并上链） ----------
  app.post('/carpool/rides/:id/join', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录后再上车' }, 401)
    const id = c.req.param('id')
    const body = await c.req
      .json<{ agreed?: boolean; match_mode?: 'random' | 'manual'; match_token?: string; contact_note?: string }>()
      .catch(() => null)

    if (!body?.agreed) {
      return c.json({ error: 'agreement_required', message: '上车前必须先阅读并同意本车协议' }, 400)
    }

    const ride = await c.env.DB.prepare(
      `SELECT r.*, p.min_trust_pick, p.apply_deposit_cents, p.name AS product_name
       FROM carpool_rides r
       JOIN carpool_products p ON p.id = r.product_id
       WHERE r.id = ?`,
    )
      .bind(id)
      .first<CarpoolRideRow & { min_trust_pick: number; apply_deposit_cents?: number }>()

    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.status !== 'open' || ride.occupied_seats >= ride.total_seats) {
      return c.json({ error: 'ride_full', message: '这趟车已经满员或已发车' }, 409)
    }
    if (ride.driver_id === u.id) {
      return c.json({ error: 'is_driver', message: '你是本车车主，不需要重复上车' }, 400)
    }

    const matchMode = body.match_mode === 'manual' ? 'manual' : 'random'
    if (!u.is_admin) {
      const score = await getUserTrustScore(c.env.DB, u.id, u.trust_level)
      const minScore = ride.min_trust_pick ?? 60
      if (matchMode === 'manual') {
        if (score < minScore) {
          return c.json(
            {
              error: 'trust_too_low',
              message: `当前信用分 ${score}，达到 ${minScore} 分后才可自由选车；目前请使用「随机匹配」上车`,
            },
            403,
          )
        }
      } else if (score < minScore) {
        // 低信用分用户走随机匹配通道时必须携带由 /carpool/match 签发的有效令牌，防止绕过自选门槛
        const validTok = body.match_token
          ? await verifyMatchToken(hmacSecretOf(c.env), body.match_token, u.id, id)
          : false
        if (!validTok) {
          return c.json(
            {
              error: 'match_token_required',
              message: '请通过「随机匹配车次」入口匹配后再确认上车',
            },
            403,
          )
        }
      }
    }

    const dup = await c.env.DB.prepare(
      `SELECT id, status FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status NOT IN ('left', 'kicked', 'rejected')`,
    )
      .bind(id, u.id)
      .first<{ id: string; status: string }>()
    if (dup) {
      return c.json(
        { error: 'already_joined', message: dup.status === 'pending_approval' ? '你已提交上车审查申请，请等待车主审核' : '你已经在车上了' },
        409,
      )
    }

    const ts = Date.now()

    // 若车主开启了上车审查：先缴管理员设定的审查押金并提交给车主审核，审核通过后再提醒付全款
    if (ride.require_approval) {
      const depositCents = Math.max(0, Number(ride.apply_deposit_cents ?? 500))
      const agreedHash = await sha256Hex(ride.agreement_text)
      const memberId = crypto.randomUUID()
      // 清除之前可能被拒绝/退车的旧记录，避免 UNIQUE(ride_id, user_id) 冲突
      await c.env.DB.prepare('DELETE FROM carpool_members WHERE ride_id = ? AND user_id = ?').bind(id, u.id).run()
      await c.env.DB.prepare(
        `INSERT INTO carpool_members
          (id, ride_id, user_id, seat_no, match_mode, status, agreed_at, agreed_agreement_hash, rider_fee_cents, payment_status, contact_note, joined_at, updated_at)
         VALUES (?, ?, ?, 0, ?, 'pending_approval', ?, ?, ?, 'unpaid', '', ?, ?)`,
      )
        .bind(memberId, id, u.id, matchMode, ts, agreedHash, ride.rider_fee_cents, ts, ts)
        .run()

      const notice = `[拼车上车审查 · ${ride.title}] 用户 ${u.username} 申请加入您的拼车（已提交审查押金 ${(depositCents / 100).toFixed(2)} LDC），请前往拼车详情查看并通过或拒绝。`
      await c.env.DB.prepare(
        `INSERT INTO user_messages (id, sender_id, recipient_id, content, created_at, msg_type) VALUES (?, ?, ?, ?, ?, 'system_notice')`,
      )
        .bind(crypto.randomUUID(), u.id, ride.driver_id, notice, ts)
        .run()
        .catch(() => {})
      dispatchUserNotify(c.env.DB, ride.driver_id, '收到新的拼车上车审查申请', notice)

      return c.json({
        ok: true,
        pending_approval: true,
        apply_deposit_cents: depositCents,
        message: `已提交上车审查申请（审查押金 ${(depositCents / 100).toFixed(2)} LDC），等待车主审核通过后将通知您支付全款`,
      })
    }
    // 原子条件自增占位，避免并发抢最后一个车位导致超卖
    const reserve = await c.env.DB.prepare(
      `UPDATE carpool_rides
       SET occupied_seats = occupied_seats + 1, updated_at = ?
       WHERE id = ? AND status = 'open' AND occupied_seats < total_seats`,
    )
      .bind(ts, id)
      .run()
    if (!reserve.meta.changes) {
      return c.json({ error: 'ride_full', message: '手慢了一步，这趟车刚刚满员了' }, 409)
    }

    const latest = await c.env.DB.prepare('SELECT occupied_seats, total_seats FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ occupied_seats: number; total_seats: number }>()
    const seatNo = latest?.occupied_seats ?? ride.occupied_seats + 1
    const agreedHash = await sha256Hex(ride.agreement_text)
    const memberId = crypto.randomUUID()
    const contactNote = ''
    await c.env.DB.prepare(`DELETE FROM carpool_members WHERE ride_id = ? AND user_id = ? AND status IN ('left', 'kicked', 'rejected')`).bind(id, u.id).run()

    try {
      await c.env.DB.prepare(
        `INSERT INTO carpool_members
          (id, ride_id, user_id, seat_no, match_mode, status, agreed_at, agreed_agreement_hash, rider_fee_cents, payment_status, contact_note, joined_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'joined', ?, ?, ?, 'unpaid', ?, ?, ?)`,
      )
        .bind(memberId, id, u.id, seatNo, matchMode, ts, agreedHash, ride.rider_fee_cents, contactNote, ts, ts)
        .run()
    } catch (err) {
      await c.env.DB.prepare(
        `UPDATE carpool_rides SET occupied_seats = MAX(0, occupied_seats - 1), updated_at = ? WHERE id = ?`,
      )
        .bind(Date.now(), id)
        .run()
      throw err
    }

    const joinBlock = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'member_joined',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          member_id: memberId,
          user_id: u.id,
          username: u.username,
          seat_no: seatNo,
          match_mode: matchMode,
          rider_fee_cents: ride.rider_fee_cents,
          agreed_agreement_hash: agreedHash,
        },
      },
      hmacSecretOf(c.env),
    )

    const pendingRe = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked') AND needs_reconsent = 1`,
    )
      .bind(id)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 }))
    const isNowFull = seatNo >= ride.total_seats && (pendingRe?.cnt ?? 0) === 0 && ride.driver_bond_status !== 'pending'
    let departureBlock: ChainBlockRow | null = null

    if (isNowFull) {
      const allMembers = (
        await c.env.DB.prepare(
          `SELECT m.user_id, m.seat_no, m.agreed_at, m.agreed_agreement_hash, u.username
           FROM carpool_members m JOIN users u ON u.id = m.user_id
           WHERE m.ride_id = ? ORDER BY m.seat_no ASC`,
        )
          .bind(id)
          .all<{ user_id: number; seat_no: number; agreed_at: number; agreed_agreement_hash: string; username: string }>()
      ).results ?? []

      departureBlock = await appendAgreementBlock(
        c.env.DB,
        {
          eventType: 'ride_departed',
          rideId: id,
          productId: ride.product_id,
          actorId: u.id,
          timestamp: ts,
          payload: {
            ride_id: id,
            product_name: ride.product_name,
            driver_id: ride.driver_id,
            total_seats: ride.total_seats,
            departed_at: ts,
            departed_at_iso: new Date(ts).toISOString(),
            period_start: ride.period_start,
            period_end: ride.period_end,
            subscription_cycle: ride.subscription_cycle,
            delivery_method: ride.delivery_method,
            custom_params: safeJsonParse<Record<string, string>>(ride.custom_params, {}),
            price_per_seat: ride.price_per_seat,
            price_currency: ride.price_currency,
            payment_method: ride.payment_method,
            agreement_hash: agreedHash,
            agreement_modified: Boolean(ride.agreement_modified),
            agreement_diff: safeJsonParse<AgreementDiffLine[]>(ride.agreement_diff, []),
            agreement_text: ride.agreement_text,
            participants: allMembers,
          },
        },
        hmacSecretOf(c.env),
      )

      await c.env.DB.prepare(
        `UPDATE carpool_rides
         SET status = 'departed', departed_at = ?, departure_block_hash = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(ts, departureBlock.block_hash, ts, id)
        .run()
    }

    return c.json({
      ok: true,
      seat_no: seatNo,
      departed: isNowFull,
      contact_info: ride.contact_info,
      payment_link: ride.payment_link,
      payment_target: ride.payment_target,
      price_per_seat: ride.price_per_seat,
      price_currency: ride.price_currency,
      payment_method: ride.payment_method,
      join_block: joinBlock,
      departure_block: departureBlock,
    })
  })

  // 车主提前发车（至少 1 名成员上车后可手动封车并写入发车存证区块）
  app.post('/carpool/rides/:id/depart', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const ride = await c.env.DB.prepare(
      `SELECT r.*, p.name AS product_name FROM carpool_rides r JOIN carpool_products p ON p.id = r.product_id WHERE r.id = ?`,
    )
      .bind(id)
      .first<CarpoolRideRow>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以发车' }, 403)
    if (ride.status !== 'open') return c.json({ error: 'invalid_state', message: '当前状态无法发车' }, 409)
    if (ride.occupied_seats < 1) return c.json({ error: 'no_members', message: '至少需要 1 名成员上车才能发车' }, 400)
    const pendingRe = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM carpool_members WHERE ride_id = ? AND status NOT IN ('left', 'kicked') AND needs_reconsent = 1`,
    )
      .bind(id)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 }))
    if ((pendingRe?.cnt ?? 0) > 0) {
      return c.json({ error: 'reconsent_required', message: `还有 ${pendingRe?.cnt} 名成员尚未重新同意修订后的新版协议，全员同意后方可发车` }, 409)
    }
    if (ride.driver_bond_status === 'pending') {
      return c.json({ error: 'bond_required', message: '当前车主信用等级为 C/D 级，请先缴纳 LDC 履约保证金后再发车' }, 403)
    }

    const ts = Date.now()
    const agreedHash = await sha256Hex(ride.agreement_text)
    const allMembers = (
      await c.env.DB.prepare(
        `SELECT m.user_id, m.seat_no, m.agreed_at, m.agreed_agreement_hash, u.username
         FROM carpool_members m JOIN users u ON u.id = m.user_id
         WHERE m.ride_id = ? ORDER BY m.seat_no ASC`,
      )
        .bind(id)
        .all<{ user_id: number; seat_no: number; agreed_at: number; agreed_agreement_hash: string; username: string }>()
    ).results ?? []

    const departureBlock = await appendAgreementBlock(
      c.env.DB,
      {
        eventType: 'ride_departed',
        rideId: id,
        productId: ride.product_id,
        actorId: u.id,
        timestamp: ts,
        payload: {
          ride_id: id,
          product_name: ride.product_name,
          driver_id: ride.driver_id,
          total_seats: ride.total_seats,
          occupied_seats: ride.occupied_seats,
          departed_at: ts,
          departed_at_iso: new Date(ts).toISOString(),
          period_start: ride.period_start,
          period_end: ride.period_end,
          subscription_cycle: ride.subscription_cycle,
          delivery_method: ride.delivery_method,
          custom_params: safeJsonParse<Record<string, string>>(ride.custom_params, {}),
          price_per_seat: ride.price_per_seat,
          price_currency: ride.price_currency,
          payment_method: ride.payment_method,
          agreement_hash: agreedHash,
          agreement_modified: Boolean(ride.agreement_modified),
          agreement_diff: safeJsonParse<AgreementDiffLine[]>(ride.agreement_diff, []),
          agreement_text: ride.agreement_text,
          participants: allMembers,
        },
      },
      hmacSecretOf(c.env),
    )

    await c.env.DB.prepare(
      `UPDATE carpool_rides SET status = 'departed', departed_at = ?, departure_block_hash = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(ts, departureBlock.block_hash, ts, id)
      .run()

    return c.json({ ok: true, departure_block: departureBlock })
  })

  // ---------- 6. 成员提交付款凭证 & 车主确认收款 ----------
  app.post('/carpool/rides/:id/pay', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const body = await c.req.json<{ payment_ref?: string; amount?: string }>().catch(() => null)
    const paymentRef = (body?.payment_ref ?? '').trim().slice(0, 140)
    if (!paymentRef) return c.json({ error: 'ref_required', message: '请填写支付订单号或付款备注凭证' }, 400)

    const m = await c.env.DB.prepare('SELECT id FROM carpool_members WHERE ride_id = ? AND user_id = ?')
      .bind(id, u.id)
      .first<{ id: string }>()
    if (!m) return c.json({ error: 'not_member', message: '你不是本车成员' }, 403)

    const ts = Date.now()
    await c.env.DB.prepare(
      `UPDATE carpool_members SET payment_status = 'submitted', payment_ref = ?, payment_amount = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(paymentRef, (body?.amount ?? '').trim().slice(0, 32), ts, m.id)
      .run()

    return c.json({ ok: true })
  })

  app.post('/carpool/rides/:id/confirm-payment', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)
    const id = c.req.param('id')
    const ride = await c.env.DB.prepare('SELECT driver_id FROM carpool_rides WHERE id = ?')
      .bind(id)
      .first<{ driver_id: number }>()
    if (!ride) return c.json({ error: 'not_found', message: '拼车不存在' }, 404)
    if (ride.driver_id !== u.id && !u.is_admin) return c.json({ error: 'forbidden', message: '只有车主可以确认收款' }, 403)

    const body = await c.req.json<{ member_id?: string }>().catch(() => null)
    if (!body?.member_id) return c.json({ error: 'invalid_member', message: '缺少成员 ID' }, 400)

    await c.env.DB.prepare(
      `UPDATE carpool_members SET payment_status = 'confirmed', status = 'confirmed', updated_at = ? WHERE id = ? AND ride_id = ?`,
    )
      .bind(Date.now(), body.member_id, id)
      .run()

    return c.json({ ok: true })
  })

  // ---------- 7. 我的拼车记录 ----------
  app.get('/carpool/my', async (c) => {
    const u = c.get('user')
    if (!u) return c.json({ error: 'unauthorized', message: '请先登录' }, 401)

    const [drivenRes, joinedRes, reqsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT r.*, p.name AS product_name
         FROM carpool_rides r JOIN carpool_products p ON p.id = r.product_id
         WHERE r.driver_id = ? ORDER BY r.created_at DESC LIMIT 50`,
      )
        .bind(u.id)
        .all<CarpoolRideRow>(),
      c.env.DB.prepare(
        `SELECT r.*, p.name AS product_name, m.seat_no, m.payment_status, m.payment_ref, m.joined_at,
                du.username AS driver_username
         FROM carpool_members m
         JOIN carpool_rides r ON r.id = m.ride_id
         JOIN carpool_products p ON p.id = r.product_id
         JOIN users du ON du.id = r.driver_id
         WHERE m.user_id = ? ORDER BY m.joined_at DESC LIMIT 50`,
      )
        .bind(u.id)
        .all<CarpoolRideRow & { seat_no: number; payment_status: string; payment_ref: string | null; joined_at: number }>(),
      c.env.DB.prepare('SELECT * FROM carpool_product_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
        .bind(u.id)
        .all(),
    ])

    return c.json({
      driven: drivenRes.results ?? [],
      joined: joinedRes.results ?? [],
      requests: reqsRes.results ?? [],
    })
  })

  // ---------- 8. 协议区块链完整性校验 ----------
  app.get('/carpool/chain/verify', async (c) => {
    const rideId = (c.req.query('ride_id') ?? '').trim()
    const rows = rideId
      ? (
          await c.env.DB.prepare('SELECT * FROM agreement_chain_blocks WHERE ride_id = ? ORDER BY block_index ASC')
            .bind(rideId)
            .all<ChainBlockRow>()
        ).results ?? []
      : (
          await c.env.DB.prepare('SELECT * FROM agreement_chain_blocks ORDER BY block_index ASC').all<ChainBlockRow>()
        ).results ?? []

    const prevHashByIndex = rideId ? await buildPrevHashLookup(c.env.DB, rows) : undefined
    const result = await verifyAgreementChain(rows, {
      checkPrevLink: !rideId,
      prevHashByIndex,
      hmacSecret: hmacSecretOf(c.env),
    })

    return c.json({
      ...result,
      scope: rideId ? 'ride' : 'global',
      blocks: rows.slice(-30),
    })
  })

  // ---------- 9. 管理员接口：拼车产品池、费率、协议模板、参数模板与申请审核 ----------
  admin.get('/carpool/products', async (c) => {
    const [prodsRes, reqsRes, ridesRes] = await Promise.all([
      c.env.DB.prepare('SELECT * FROM carpool_products ORDER BY created_at DESC').all<CarpoolProductRow>(),
      c.env.DB.prepare(
        `SELECT r.*, u.username, u.avatar_url
         FROM carpool_product_requests r JOIN users u ON u.id = r.user_id
         ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END ASC, r.created_at DESC
         LIMIT 50`,
      ).all(),
      c.env.DB.prepare(
        `SELECT r.id, r.title, r.status, r.total_seats, r.occupied_seats, r.price_per_seat, r.price_currency,
                r.credit_grade_snapshot, r.credit_score_snapshot, r.departed_at, r.departure_block_hash, r.created_at,
                p.name AS product_name, u.username AS driver_username
         FROM carpool_rides r
         JOIN carpool_products p ON p.id = r.product_id
         JOIN users u ON u.id = r.driver_id
         ORDER BY r.created_at DESC LIMIT 50`,
      ).all(),
    ])
    return c.json({
      products: (prodsRes.results ?? []).map((p) => serializeProduct(p)),
      requests: reqsRes.results ?? [],
      rides: ridesRes.results ?? [],
    })
  })

  admin.post('/carpool/products', async (c) => {
    const u = c.get('user')!
    const body = await c.req
      .json<{
        name?: string
        description?: string
        category?: string
        driver_fee_cents?: number
        rider_fee_cents?: number
        standard_agreement?: string
        param_schema?: CarpoolParamField[]
        min_trust_pick?: number
        default_currency?: string
        platform_penalty_cents?: number
        low_credit_bond_cents?: number
        min_driver_trust_level?: number
        apply_deposit_cents?: number
      }>()
      .catch(() => null)

    const name = (body?.name ?? '').trim()
    if (!name || name.length > 50) return c.json({ error: 'invalid_name', message: '产品名称需在 1-50 字之间' }, 400)
    const key = normKey(name)
    const dup = await c.env.DB.prepare('SELECT id FROM carpool_products WHERE key = ?').bind(key).first()
    if (dup) return c.json({ error: 'already_exists', message: '该拼车产品已存在' }, 409)

    const id = crypto.randomUUID()
    const ts = Date.now()
    const driverFee = Math.max(0, Math.round(Number(body?.driver_fee_cents ?? 0)))
    const riderFee = Math.max(0, Math.round(Number(body?.rider_fee_cents ?? 0)))
    const minTrustPick = Math.max(0, Math.min(100, Math.round(Number(body?.min_trust_pick ?? 60))))
    const standardAgreement = (body?.standard_agreement ?? '').trim() || DEFAULT_STANDARD_AGREEMENT
    const paramSchema = sanitizeParamSchema(body?.param_schema)
    const defaultCurrency = (body?.default_currency || 'LDC').trim().toUpperCase().slice(0, 12)

    await c.env.DB.prepare(
      `INSERT INTO carpool_products
        (id, key, name, description, category, driver_fee_cents, rider_fee_cents, standard_agreement, param_schema, min_trust_pick, default_currency, platform_penalty_cents, low_credit_bond_cents, min_driver_trust_level, apply_deposit_cents, active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
      .bind(
        id,
        key,
        name,
        (body?.description ?? '').trim().slice(0, 300),
        (body?.category ?? 'AI').trim().slice(0, 30) || 'AI',
        driverFee,
        riderFee,
        standardAgreement,
        JSON.stringify(paramSchema),
        minTrustPick,
        defaultCurrency,
        Math.max(0, Math.round(Number(body?.platform_penalty_cents ?? 500))),
        Math.max(0, Math.round(Number(body?.low_credit_bond_cents ?? 2000))),
        Math.max(0, Math.min(4, Math.round(Number(body?.min_driver_trust_level ?? 2)))),
        Math.max(0, Math.round(Number(body?.apply_deposit_cents ?? 500))),
        u.id,
        ts,
        ts,
      )
      .run()

    return c.json({ ok: true, id })
  })

  admin.patch('/carpool/products/:id', async (c) => {
    const id = c.req.param('id')
    const existing = await c.env.DB.prepare('SELECT * FROM carpool_products WHERE id = ?')
      .bind(id)
      .first<CarpoolProductRow>()
    if (!existing) return c.json({ error: 'not_found', message: '拼车产品不存在' }, 404)

    const body = await c.req
      .json<{
        name?: string
        description?: string
        category?: string
        driver_fee_cents?: number
        rider_fee_cents?: number
        standard_agreement?: string
        param_schema?: CarpoolParamField[]
        min_trust_pick?: number
        default_currency?: string
        platform_penalty_cents?: number
        low_credit_bond_cents?: number
        min_driver_trust_level?: number
        apply_deposit_cents?: number
        active?: boolean
      }>()
      .catch(() => null)

    const name = body?.name !== undefined ? body.name.trim() : existing.name
    if (!name || name.length > 50) return c.json({ error: 'invalid_name', message: '产品名称需在 1-50 字之间' }, 400)
    const description = body?.description !== undefined ? body.description.trim().slice(0, 300) : existing.description
    const category = body?.category !== undefined ? body.category.trim().slice(0, 30) || 'AI' : existing.category
    const driverFee =
      body?.driver_fee_cents !== undefined ? Math.max(0, Math.round(Number(body.driver_fee_cents))) : existing.driver_fee_cents
    const riderFee =
      body?.rider_fee_cents !== undefined ? Math.max(0, Math.round(Number(body.rider_fee_cents))) : existing.rider_fee_cents
    const minTrustPick =
      body?.min_trust_pick !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(body.min_trust_pick))))
        : existing.min_trust_pick
    const standardAgreement =
      body?.standard_agreement !== undefined ? body.standard_agreement.trim() || DEFAULT_STANDARD_AGREEMENT : existing.standard_agreement
    const paramSchemaJson =
      body?.param_schema !== undefined ? JSON.stringify(sanitizeParamSchema(body.param_schema)) : existing.param_schema
    const defaultCurrency =
      body?.default_currency !== undefined
        ? body.default_currency.trim().toUpperCase().slice(0, 12) || 'LDC'
        : existing.default_currency
    const active = body?.active !== undefined ? (body.active ? 1 : 0) : existing.active

    await c.env.DB.prepare(
      `UPDATE carpool_products
       SET name = ?, key = ?, description = ?, category = ?, driver_fee_cents = ?, rider_fee_cents = ?,
           standard_agreement = ?, param_schema = ?, min_trust_pick = ?, default_currency = ?, platform_penalty_cents = ?, low_credit_bond_cents = ?, min_driver_trust_level = ?, apply_deposit_cents = ?, active = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        name,
        normKey(name),
        description,
        category,
        driverFee,
        riderFee,
        standardAgreement,
        paramSchemaJson,
        minTrustPick,
        defaultCurrency,
        body?.platform_penalty_cents !== undefined ? Math.max(0, Math.round(Number(body.platform_penalty_cents))) : Number(existing.platform_penalty_cents ?? 500),
        body?.low_credit_bond_cents !== undefined ? Math.max(0, Math.round(Number(body.low_credit_bond_cents))) : Number(existing.low_credit_bond_cents ?? 2000),
        body?.min_driver_trust_level !== undefined ? Math.max(0, Math.min(4, Math.round(Number(body.min_driver_trust_level)))) : Number(existing.min_driver_trust_level ?? 2),
        body?.apply_deposit_cents !== undefined ? Math.max(0, Math.round(Number(body.apply_deposit_cents))) : Number(existing.apply_deposit_cents ?? 500),
        active,
        Date.now(),
        id,
      )
      .run()

    return c.json({ ok: true })
  })

  admin.post('/carpool/requests/:id/review', async (c) => {
    const u = c.get('user')!
    const id = c.req.param('id')
    const reqRow = await c.env.DB.prepare('SELECT * FROM carpool_product_requests WHERE id = ?')
      .bind(id)
      .first<{ id: string; name: string; key: string; description: string; status: string }>()
    if (!reqRow) return c.json({ error: 'not_found', message: '申请不存在' }, 404)
    if (reqRow.status !== 'pending') return c.json({ error: 'already_reviewed', message: '该申请已处理' }, 409)

    const body = await c.req
      .json<{
        action?: 'approve' | 'reject'
        admin_note?: string
        driver_fee_cents?: number
        rider_fee_cents?: number
        standard_agreement?: string
        param_schema?: CarpoolParamField[]
      }>()
      .catch(() => null)
    const action = body?.action === 'approve' ? 'approve' : 'reject'
    const ts = Date.now()

    if (action === 'approve') {
      const exists = await c.env.DB.prepare('SELECT id FROM carpool_products WHERE key = ?').bind(reqRow.key).first()
      if (!exists) {
        await c.env.DB.prepare(
          `INSERT INTO carpool_products
            (id, key, name, description, category, driver_fee_cents, rider_fee_cents, standard_agreement, param_schema, min_trust_pick, default_currency, active, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'AI', ?, ?, ?, ?, 60, 'LDC', 1, ?, ?, ?)`,
        )
          .bind(
            crypto.randomUUID(),
            reqRow.key,
            reqRow.name,
            reqRow.description,
            Math.max(0, Math.round(Number(body?.driver_fee_cents ?? 0))),
            Math.max(0, Math.round(Number(body?.rider_fee_cents ?? 0))),
            (body?.standard_agreement ?? '').trim() || DEFAULT_STANDARD_AGREEMENT,
            JSON.stringify(sanitizeParamSchema(body?.param_schema)),
            u.id,
            ts,
            ts,
          )
          .run()
      }
    }

    await c.env.DB.prepare(
      `UPDATE carpool_product_requests SET status = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`,
    )
      .bind(action === 'approve' ? 'approved' : 'rejected', (body?.admin_note ?? '').trim().slice(0, 200), u.id, ts, id)
      .run()

    return c.json({ ok: true })
  })
}
