// 在 Linux 服务器上用 Node 跑网站：同一份 worker/index.ts，数据库换成本地 SQLite 文件，静态页面从 dist/client 发。
//   node server.mjs            启动网站（启动时自动跑没跑过的迁移）
//   node server.mjs migrate    只跑迁移
//   node server.mjs import 导出.sql   把 wrangler d1 export 导出的数据灌进空库
//   node server.mjs cron       手动跑一次定时任务
// 配置全部来自环境变量（可以用 node --env-file=.env server.mjs）
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import worker, { type Env } from '../worker/index'
import { SqliteD1 } from './d1'
import { applyMigrations, importDump } from './migrate'
import { enqueueDeferredJob } from '../worker/defer-queue'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.APP_ROOT ?? here
const DB_FILE = process.env.DB_FILE ?? path.join(ROOT, 'data', 'invite-exchange.sqlite')
const MIGRATIONS = process.env.MIGRATIONS_DIR ?? path.join(ROOT, 'migrations')
const CLIENT = process.env.CLIENT_DIR ?? path.join(ROOT, 'client')
const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.HOST ?? '127.0.0.1'
// 网站对外的地址，比如 https://exchange.fshark.cloud。反向代理后面拿到的是 http，要用它改回真实地址，
// 否则登录回调地址、安全 cookie 和同源检查都会出错。
const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN?.replace(/\/+$/, '')

mkdirSync(path.dirname(DB_FILE), { recursive: true })
const d1 = new SqliteD1(DB_FILE)

const ENV_KEYS = [
  'LINUXDO_CLIENT_ID', 'LINUXDO_CLIENT_SECRET', 'LINUXDO_BASE', 'MIN_TRUST_LEVEL', 'MAX_CLAIMS_PER_DAY',
  'MAX_SHARES_PER_DAY', 'DEV_LOGIN', 'ADMIN_USERNAMES', 'LDC_CLIENT_ID', 'LDC_CLIENT_SECRET', 'LDC_BASE', 'TEST_LOGIN_SECRET',
  'PASSKEY_RP_ID', 'MAPP_APP_ID', 'MAPP_FORUM_BASE', 'MAPP_AUDIENCE', 'MAPP_JWKS_URL', 'MAPP_JWKS', 'MAPP_ALLOW_SANDBOX', 'LINUXDO_DM_API_KEY', 'LINUXDO_DM_USERNAME',
] as const
const DEFAULTS: Record<string, string> = {
  MIN_TRUST_LEVEL: '1',
  MAX_CLAIMS_PER_DAY: '5',
  MAX_SHARES_PER_DAY: '30',
  LINUXDO_BASE: 'https://connect.linux.do',
  LDC_BASE: 'https://credit.linux.do',
}

const env = { DB: d1 } as unknown as Env
for (const k of ENV_KEYS) {
  const v = process.env[k] ?? DEFAULTS[k]
  if (v !== undefined && v !== '') (env as unknown as Record<string, string>)[k] = v
}

// 后台任务：Workers 里的 waitUntil，这里直接让它在后台跑完，出错只记日志
const pending = new Set<Promise<unknown>>()
const ctx = {
  waitUntil(p: Promise<unknown>) {
    const q = p.catch((e) => console.error('后台任务出错', e)).finally(() => pending.delete(q))
    pending.add(q)
  },
  passThroughOnException() {},
  props: {},
}

async function runCron(cron: string) {
  try {
    await worker.scheduled!({ cron, scheduledTime: Date.now(), type: 'scheduled', noRetry() {} } as unknown as ScheduledController, env, ctx as unknown as ExecutionContext)
  } catch (e) {
    console.error(`定时任务 ${cron} 出错`, e)
  }
}

function withPublicOrigin(req: Request) {
  const u = new URL(req.url)
  let base = PUBLIC_ORIGIN
  if (!base) {
    const proto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
    const host = (req.headers.get('x-forwarded-host') || req.headers.get('host'))?.split(',')[0]?.trim()
    if (proto && host && `${proto}://${host}` !== u.origin) base = `${proto}://${host}`
  }
  if (!base) return req
  const target = new URL(u.pathname + u.search, base)
  if (target.href === u.href) return req
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  return new Request(target, {
    method: req.method,
    headers: req.headers,
    body: hasBody ? req.body : undefined,
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit)
}

const cmd = process.argv[2] ?? 'serve'

if (cmd === 'import') {
  const file = process.argv[3]
  if (!file) throw new Error('用法：node server.mjs import 导出.sql')
  importDump(d1, file)
  console.log(`已导入 ${file}`)
  applyMigrations(d1, MIGRATIONS)
  d1.close()
} else if (cmd === 'migrate') {
  const done = applyMigrations(d1, MIGRATIONS)
  if (!done.length) console.log('没有要跑的迁移')
  d1.close()
} else if (cmd === 'cron') {
  await runCron(process.argv[3] ?? '*/10 * * * *')
  await Promise.all(pending)
  d1.close()
} else if (cmd === 'serve') {
  applyMigrations(d1, MIGRATIONS)

  const app = new Hono()
  // 实体服务器软件资源与压力监控 + 后时分载（高负载时延后非关键定时任务并动态限流保护）
  let activeConns = 0
  let deferredCount = 0
  // 60 秒固定环形桶统计 RPM（O(1) 内存，避免高并发下时间戳数组膨胀）
  const rpmBuckets = new Int32Array(60)
  const rpmBucketSec = new Int32Array(60)
  const recordReq = (nowMs: number) => {
    const sec = Math.floor(nowMs / 1000)
    const slot = sec % 60
    if (rpmBucketSec[slot] !== sec) {
      rpmBucketSec[slot] = sec
      rpmBuckets[slot] = 1
    } else {
      rpmBuckets[slot]++
    }
  }
  const getRpm = (nowMs: number) => {
    const curSec = Math.floor(nowMs / 1000)
    let sum = 0
    for (let i = 0; i < 60; i++) {
      if (curSec - rpmBucketSec[i] < 60) sum += rpmBuckets[i]
    }
    return sum
  }

  let remoteLimits = { max_cpu_pct: 80, max_mem_mb: 512, max_pressure_rpm: 600, defer_mode: 'auto' as 'auto' | 'always' | 'off' }
  let lastCpuUsage = process.cpuUsage()
  let lastCpuAt = Date.now()
  let cachedCpuPct = 0

  const sampleProcessMetrics = () => {
    const nowMs = Date.now()
    // 至少间隔 5 秒才重采 CPU 窗口，防止 cron 与心跳定时器互相重置造成毛刺
    if (nowMs - lastCpuAt >= 5000) {
      const elapsedUs = Math.max(1000, (nowMs - lastCpuAt) * 1000)
      const diff = process.cpuUsage(lastCpuUsage)
      lastCpuUsage = process.cpuUsage()
      lastCpuAt = nowMs
      const cores = os.cpus().length || 1
      cachedCpuPct = Math.min(100, Math.round(((diff.user + diff.system) / (elapsedUs * cores)) * 1000) / 10)
    }
    const procCpuPct = cachedCpuPct
    const procMemMb = Math.round(process.memoryUsage().rss / (1024 * 1024))
    const reqPerMin = getRpm(nowMs)
    const overloaded =
      remoteLimits.defer_mode === 'always' ||
      (remoteLimits.defer_mode === 'auto' &&
        (procCpuPct >= remoteLimits.max_cpu_pct ||
          procMemMb >= remoteLimits.max_mem_mb ||
          reqPerMin >= remoteLimits.max_pressure_rpm))
    return { procCpuPct, procMemMb, reqPerMin, overloaded }
  }

  const edgeSecret = process.env.EDGE_SECRET?.trim()
  app.all('/api/*', async (c) => {
    if (edgeSecret && c.req.path !== '/api/health' && c.req.header('x-edge-secret') !== edgeSecret) {
      return c.json({ error: 'forbidden', message: '请通过站点主域名访问' }, 403)
    }
    recordReq(Date.now())
    activeConns++
    try {
      return (await worker.fetch!(withPublicOrigin(c.req.raw) as never, env, ctx as unknown as ExecutionContext)) as Response
    } finally {
      activeConns = Math.max(0, activeConns - 1)
    }
  })
  if (existsSync(CLIENT)) {
    const indexHtml = readFileSync(path.join(CLIENT, 'index.html'), 'utf8')
    app.use(
      '/assets/*',
      serveStatic({
        root: path.relative(process.cwd(), CLIENT),
        onFound: (_p, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable'),
      }),
    )
    app.use('*', serveStatic({ root: path.relative(process.cwd(), CLIENT) }))
    // 单页应用：其他路径都回 index.html
    app.get('*', (c) => c.html(indexHtml, 200, { 'Cache-Control': 'no-cache' }))
  } else {
    console.warn(`没找到前端文件目录 ${CLIENT}，只提供 /api`)
  }

  const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
    console.log(`网站已启动：http://${info.address}:${info.port}  数据库：${DB_FILE}${PUBLIC_ORIGIN ? `  对外地址：${PUBLIC_ORIGIN}` : ''}`)
  })

  // 定时任务：和 Workers 一样，每 10 分钟一次（整 10 分），每天 UTC 19:00 清理过期会话
  let lastTick = ''
  const timer = setInterval(() => {
    const d = new Date()
    const m = d.getUTCMinutes()
    if (m % 10 !== 0) return
    const tick = d.toISOString().slice(0, 16)
    if (tick === lastTick) return
    lastTick = tick
    const mtr = sampleProcessMetrics()
    const isDaily = d.getUTCHours() === 19 && m === 0
    if (mtr.overloaded) {
      // 后时分载：系统处于高压状态时将后台定时任务持久化入队，待低峰期自动补跑，既削峰又不丢任务
      deferredCount++
      void enqueueDeferredJob(d1 as unknown as D1Database, {
        kind: 'cron_housekeeping',
        payload: { cron: isDaily ? '0 19 * * *' : '*/10 * * * *' },
        dedupeKey: isDaily ? `cron-daily-${tick.slice(0, 10)}` : `cron-10m-${tick.slice(0, 13)}`,
        priority: isDaily ? 5 : 1,
        delayMs: 5 * 60_000,
      }).catch(() => {})
      console.warn(`压力触发后时分载（CPU ${mtr.procCpuPct}% / 内存 ${mtr.procMemMb}MB / RPM ${mtr.reqPerMin}），已入队延迟补跑`)
      return
    }
    void runCron(d.getUTCHours() === 19 && m === 0 ? '0 19 * * *' : '*/10 * * * *')
  }, 15_000)

  // 分布式节点自上报心跳：配置 CLUSTER_JOIN_URL 与 CLUSTER_NODE_TOKEN 后，自动汇报本机硬件性能、负载和有效期
  const joinUrl = process.env.CLUSTER_JOIN_URL?.replace(/\/+$/, '')
  const nodeToken = process.env.CLUSTER_NODE_TOKEN?.trim()
  let hbTimer: ReturnType<typeof setInterval> | null = null
  if (joinUrl && nodeToken) {
    const sendHeartbeat = async () => {
      try {
        const cores = os.cpus().length || 1
        const totalMb = Math.round(os.totalmem() / (1024 * 1024))
        const freeMb = Math.round(os.freemem() / (1024 * 1024))
        const memUsedPct = totalMb > 0 ? Math.round(((totalMb - freeMb) / totalMb) * 1000) / 10 : 0
        const load1m = os.loadavg()[0] ?? 0
        const cpuLoad = Math.min(100, Math.round((load1m / cores) * 1000) / 10)
        const expRaw = process.env.CLUSTER_NODE_EXPIRES_AT?.trim()
        const expiresAt = expRaw ? (Number.isFinite(Number(expRaw)) ? Number(expRaw) : Date.parse(expRaw)) : undefined
        const pm = sampleProcessMetrics()
        const res = await fetch(`${joinUrl}/api/cluster/heartbeat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${nodeToken}` },
          body: JSON.stringify({
            cpu_cores: cores,
            memory_mb: totalMb,
            cpu_load: cpuLoad,
            mem_used_pct: memUsedPct,
            proc_cpu_pct: pm.procCpuPct,
            proc_mem_mb: pm.procMemMb,
            req_per_min: pm.reqPerMin,
            active_conns: activeConns,
            deferred_count: deferredCount,
            endpoint_url: PUBLIC_ORIGIN || undefined,
            region: process.env.CLUSTER_NODE_REGION?.trim() || undefined,
            expires_at: Number.isFinite(expiresAt) ? expiresAt : undefined,
          }),
          signal: AbortSignal.timeout(5000),
        })
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as { limits?: typeof remoteLimits } | null
          if (data?.limits) remoteLimits = data.limits
        }
      } catch (e) {
        console.warn('分布式节点心跳上报失败：', e instanceof Error ? e.message : e)
      }
    }
    void sendHeartbeat()
    hbTimer = setInterval(() => void sendHeartbeat(), 60_000)
    console.log(`分布式节点心跳已开启，上报目标：${joinUrl}`)
  }

  const stop = async () => {
    clearInterval(timer)
    if (hbTimer) clearInterval(hbTimer)
    server.close()
    await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, 5000))])
    d1.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
} else {
  console.error(`不认识的命令 ${cmd}`)
  process.exit(1)
}
