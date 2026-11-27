// LINUX DO Credit 商户分发（/lpay/distribute），奖励发放和打赏转交共用。
//
// 分发是按 out_trade_no 去重的：同一个单号 LDC 只会建一笔，再发会被拒绝（「订单号重复」之类）。
// 如果上一次 LDC 其实已经到账、只是回应丢了（超时、断线、进程重启），重发就会一直被拒，
// 钱到了这边却记成失败。所以分发没成功时，先用易支付的查单接口（GET /epay/api.php?act=order）
// 按单号查一下：查到这笔、已成功、金额对得上，就当作发成功了。
import type { Env } from './index'

export type DistributeOrder = {
  user_id: number
  username: string
  amount_cents: number
  out_trade_no: string
  remark: string
}

/** 成功：tradeNo 是 LDC 的单号，reconciled 表示是查单补认的；失败：error 是给管理员看的原因 */
export type DistributeResult = { tradeNo: string; reconciled: boolean; error?: undefined } | { tradeNo: null; error: string }

const ldcBase = (env: Env) => (env.LDC_BASE || 'https://credit.linux.do').replace(/\/+$/, '')
const yuan = (n: number) => (n / 100).toFixed(2)

export async function ldcDistribute(env: Env, order: DistributeOrder): Promise<DistributeResult> {
  let error: string
  try {
    const res = await fetch(new URL('/lpay/distribute', env.LDC_BASE || 'https://credit.linux.do'), {
      method: 'POST',
      headers: {
        authorization: 'Basic ' + btoa(`${env.LDC_CLIENT_ID}:${env.LDC_CLIENT_SECRET}`),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        user_id: order.user_id,
        username: order.username,
        amount: Number(yuan(order.amount_cents)),
        out_trade_no: order.out_trade_no,
        remark: order.remark.slice(0, 100),
      }),
    })
    const data = (await res.json().catch(() => null)) as
      | { error_msg?: string; data?: { trade_no?: string | number } }
      | null
    if (res.ok && data?.data?.trade_no !== undefined && !data.error_msg) {
      return { tradeNo: String(data.data.trade_no), reconciled: false }
    }
    error = (data?.error_msg || `LDC 返回 ${res.status}`).slice(0, 300)
  } catch (e) {
    error = `连不上 LDC：${String(e).slice(0, 200)}`
  }
  // 没成功：可能是这个单号上次其实已经到账了（重复单），查一下再定
  const found = await ldcPaidOrder(env, order.out_trade_no, order.amount_cents)
  if (found) return { tradeNo: found, reconciled: true }
  return { tradeNo: null, error }
}

/** 按商户单号查 LDC：这笔存在、已成功、金额一致时返回 LDC 单号，否则（查不到、没成功、查询出错）返回 null */
export async function ldcPaidOrder(env: Env, outTradeNo: string, amountCents: number): Promise<string | null> {
  try {
    const q = new URLSearchParams({
      act: 'order',
      pid: env.LDC_CLIENT_ID ?? '',
      key: env.LDC_CLIENT_SECRET ?? '',
      out_trade_no: outTradeNo,
    })
    const res = await fetch(`${ldcBase(env)}/epay/api.php?${q}`, { headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const d = (await res.json().catch(() => null)) as
      | { code?: number | string; status?: number | string; trade_no?: string | number; out_trade_no?: string; money?: string | number }
      | null
    if (!d || Number(d.code) !== 1 || Number(d.status) !== 1) return null
    if (d.out_trade_no !== undefined && String(d.out_trade_no) !== outTradeNo) return null
    if (Math.round(Number(d.money) * 100) !== amountCents) return null
    if (d.trade_no === undefined || d.trade_no === null || d.trade_no === '') return null
    return String(d.trade_no)
  } catch {
    return null
  }
}

/**
 * 按商户单号查 LDC 付款单：已付成功时返回 LDC 单号和实际到账金额（分）；没付或查不到返回 null；
 * 查询本身出错（连不上、HTTP 出错、回的不是 JSON）返回 'error'，让调用方能发现「查单一直失败」。
 * 用来补认付了钱、但回调没被认下的押金单（见 index.ts 的 reconcilePendingPayments）。
 */
export async function ldcOrderPaid(env: Env, outTradeNo: string): Promise<{ tradeNo: string; cents: number } | null | 'error'> {
  try {
    const q = new URLSearchParams({
      act: 'order',
      pid: env.LDC_CLIENT_ID ?? '',
      key: env.LDC_CLIENT_SECRET ?? '',
      out_trade_no: outTradeNo,
    })
    const res = await fetch(`${ldcBase(env)}/epay/api.php?${q}`, { headers: { accept: 'application/json' } })
    // 查不到的单 LDC 可能回 404 加 JSON，这算「没付」；只有连不上、回的不是 JSON 才算查询出错
    const d = (await res.json().catch(() => null)) as
      | { code?: number | string; status?: number | string; trade_no?: string | number; out_trade_no?: string; money?: string | number }
      | null
    if (!d) return 'error'
    if (Number(d.code) !== 1 || Number(d.status) !== 1) return null
    if (d.out_trade_no !== undefined && String(d.out_trade_no) !== outTradeNo) return null
    const cents = moneyCents(d.money)
    if (cents === null) return null
    if (d.trade_no === undefined || d.trade_no === null || d.trade_no === '') return null
    return { tradeNo: String(d.trade_no), cents }
  } catch {
    return 'error'
  }
}

/** LDC 给的金额（"2.5"、"2.50"、2.5 都行）→ 分；不是正数返回 null */
export function moneyCents(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.round(n * 100)
}
