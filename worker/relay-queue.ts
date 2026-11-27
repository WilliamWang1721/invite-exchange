// 接力产品的「即时 : 排队」分配算法（纯函数，方便单独测）
//
// chains = 当前有效的接力链数（池子里能领的码 + 已被领走、还没放回且没判定断链的）。
//   0 或 1 条链：不开排队，全部即时抢
//   2 条链：固定 1 : 1
//   3 条以上：排队链数 = chains × 排队权重 / (即时权重 + 排队权重)，四舍五入（正好 .5 时偏向即时），
//            再保证至少 1 条排队、至少 1 条即时。比如设 2 : 1、实际 4 条链 → 3 条即时、1 条排队。
//   排队权重 = 0：这个产品不开排队。
export type Lanes = { chains: number; instant: number; queue: number }

export function relayLanes(chains: number, instantWeight: number, queueWeight: number): Lanes {
  const n = Math.max(0, Math.floor(chains))
  if (n <= 1 || queueWeight <= 0) return { chains: n, instant: n, queue: 0 }
  if (n === 2) return { chains: n, instant: 1, queue: 1 }
  const raw = (n * queueWeight) / (Math.max(1, instantWeight) + queueWeight)
  let q = Math.floor(raw)
  if (raw - q > 0.5) q++
  q = Math.min(n - 1, Math.max(1, q))
  return { chains: n, instant: n - q, queue: q }
}

// 发码轮次（存在 products.queue_slot 里，有人排队时才记）：
//   每发一个即时码 +queue 条数；每给排队的人留一个码 −instant 条数；
//   轮次 ≥ instant 条数时轮到排队。这样长期下来即时 : 排队 = instant : queue，
//   而且和原来一样先即时后排队（2 : 1 时是 即、即、排、即、即、排……）。
export function queueTurn(slot: number, lanes: Lanes) {
  return lanes.queue > 0 && slot >= lanes.instant
}
