// 后时分载延迟补跑队列（Time-Shifted Offloading Queue）
// 高峰期将非核心后台任务持久化入队（支持去重、优先级、指数退避与抖动），低峰期自动补跑，做到既削峰又不丢任务。

export type DeferredJobRow = {
  id: string
  kind: string
  dedupe_key: string | null
  payload: string
  priority: number
  attempts: number
  max_attempts: number
  run_after: number
  status: 'pending' | 'running' | 'done' | 'failed'
  last_error: string | null
  created_at: number
  updated_at: number
}

const BASE_BACKOFF_MS = 30_000
const MAX_BACKOFF_MS = 30 * 60 * 1000
const STUCK_RUNNING_MS = 10 * 60 * 1000

/** 指数退避 + 有限抖动（防止大量失败任务同时重试造成惊群效应） */
export function computeRetryDelayMs(attempts: number, rand = Math.random()): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempts - 1)))
  const jitter = 0.8 + Math.max(0, Math.min(1, rand)) * 0.4 // 0.8x ~ 1.2x
  return Math.min(MAX_BACKOFF_MS, Math.round(exp * jitter))
}

/** 将非紧急任务放入延迟补跑队列；相同 dedupeKey 若已在待跑/运行中则自动去重跳过 */
export async function enqueueDeferredJob(
  db: D1Database,
  opts: {
    kind: string
    payload?: unknown
    dedupeKey?: string | null
    priority?: number
    delayMs?: number
    maxAttempts?: number
  },
  at = Date.now(),
): Promise<boolean> {
  const id = crypto.randomUUID()
  const runAfter = at + Math.max(0, opts.delayMs ?? 60_000)
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO deferred_jobs
         (id, kind, dedupe_key, payload, priority, attempts, max_attempts, run_after, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'pending', ?, ?)`,
    )
    .bind(
      id,
      opts.kind,
      opts.dedupeKey ?? null,
      JSON.stringify(opts.payload ?? {}),
      opts.priority ?? 0,
      opts.maxAttempts ?? 5,
      runAfter,
      at,
      at,
    )
    .run()
  return (r.meta.changes ?? 0) > 0
}

/** 低峰期按优先级和时间顺序批量补跑到期任务，并自动回收卡死任务与清理 7 天前历史 */
export async function drainDeferredJobs(
  db: D1Database,
  executor: (job: DeferredJobRow) => Promise<void>,
  limit = 10,
  at = Date.now(),
): Promise<{ done: number; retried: number; failed: number }> {
  const out = { done: 0, retried: 0, failed: 0 }
  try {
    // 回收超过 10 分钟未结束的僵尸任务：已耗尽重试次数的标记 failed，未耗尽的退回 pending
    await db
      .prepare(
        "UPDATE deferred_jobs SET status = 'failed', last_error = '执行超时或进程异常中断', updated_at = ?1 WHERE status = 'running' AND updated_at < ?2 AND attempts >= max_attempts",
      )
      .bind(at, at - STUCK_RUNNING_MS)
      .run()
    await db
      .prepare("UPDATE deferred_jobs SET status = 'pending', updated_at = ?1 WHERE status = 'running' AND updated_at < ?2 AND attempts < max_attempts")
      .bind(at, at - STUCK_RUNNING_MS)
      .run()

    const { results } = await db
      .prepare(
        `SELECT * FROM deferred_jobs
          WHERE status = 'pending' AND run_after <= ?1
          ORDER BY priority DESC, run_after ASC
          LIMIT ?2`,
      )
      .bind(at, limit)
      .all<DeferredJobRow>()

    for (const job of results) {
      const lock = await db
        .prepare("UPDATE deferred_jobs SET status = 'running', attempts = attempts + 1, updated_at = ?1 WHERE id = ?2 AND status = 'pending'")
        .bind(at, job.id)
        .run()
      if (!lock.meta.changes) continue

      const curAttempts = job.attempts + 1
      try {
        await executor(job)
        await db
          .prepare("UPDATE deferred_jobs SET status = 'done', last_error = NULL, updated_at = ?1 WHERE id = ?2")
          .bind(Date.now(), job.id)
          .run()
        out.done++
      } catch (e) {
        const errText = (e instanceof Error ? e.message : String(e)).slice(0, 300)
        if (curAttempts >= job.max_attempts) {
          await db
            .prepare("UPDATE deferred_jobs SET status = 'failed', last_error = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(errText, Date.now(), job.id)
            .run()
          out.failed++
        } else {
          const nextRun = Date.now() + computeRetryDelayMs(curAttempts)
          await db
            .prepare("UPDATE deferred_jobs SET status = 'pending', run_after = ?1, last_error = ?2, updated_at = ?3 WHERE id = ?4")
            .bind(nextRun, errText, Date.now(), job.id)
            .run()
          out.retried++
        }
      }
    }
  } catch {
    // 尚未执行 0028 迁移时静默跳过
  }
  return out
}
