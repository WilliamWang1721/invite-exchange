// 即时 / 排队分配算法：node --experimental-strip-types test/relay-lanes.test.mjs
import assert from 'node:assert/strict'
import { relayLanes, queueTurn } from '../worker/relay-queue.ts'

const L = (n, i, q) => {
  const r = relayLanes(n, i, q)
  return [r.instant, r.queue]
}
assert.deepEqual(L(0, 2, 1), [0, 0])
assert.deepEqual(L(1, 2, 1), [1, 0]) // 1 条链不开排队
assert.deepEqual(L(2, 2, 1), [1, 1]) // 2 条链固定 1 : 1
assert.deepEqual(L(2, 5, 1), [1, 1])
assert.deepEqual(L(3, 2, 1), [2, 1])
assert.deepEqual(L(4, 2, 1), [3, 1]) // 设 2 : 1、实际 4 条 → 3 : 1
assert.deepEqual(L(5, 1, 1), [3, 2]) // 正好 .5 偏向即时
assert.deepEqual(L(6, 2, 1), [4, 2])
assert.deepEqual(L(10, 1, 9), [1, 9]) // 至少留 1 条即时
assert.deepEqual(L(10, 9, 1), [9, 1])
assert.deepEqual(L(20, 19, 1), [19, 1]) // 至少 1 条排队
assert.deepEqual(L(5, 2, 0), [5, 0]) // 排队权重 0 = 不开排队

// 轮次：2 : 1 时 即、即、排、即、即、排……；1 : 2 时 即、排、排、即、排、排……
const seq = (lanes, n) => {
  let slot = 0
  const out = []
  for (let k = 0; k < n; k++) {
    if (queueTurn(slot, lanes)) {
      out.push('排')
      slot = Math.max(0, slot - lanes.instant)
    } else {
      out.push('即')
      slot += lanes.queue
    }
  }
  return out.join('')
}
assert.equal(seq({ chains: 3, instant: 2, queue: 1 }, 9), '即即排即即排即即排')
assert.equal(seq({ chains: 3, instant: 1, queue: 2 }, 6), '即排排即排排')
assert.equal(seq({ chains: 2, instant: 1, queue: 1 }, 6), '即排即排即排')
assert.equal(seq({ chains: 1, instant: 1, queue: 0 }, 4), '即即即即')
console.log('即时 / 排队分配算法：全部通过')
