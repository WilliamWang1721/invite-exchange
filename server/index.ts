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
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import worker, { type Env } from '../worker/index'
import { SqliteD1 } from './d1'
import { applyMigrations, importDump } from './migrate'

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
  'PASSKEY_RP_ID', 'MAPP_APP_ID', 'MAPP_FORUM_BASE', 'MAPP_AUDIENCE', 'MAPP_JWKS_URL', 'MAPP_JWKS', 'MAPP_ALLOW_SANDBOX',
  'PUBLIC_ORIGIN', 'FORUM_BASE', 'FORUM_PM_API_KEY', 'FORUM_PM_CLIENT_ID',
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
  if (!PUBLIC_ORIGIN) return req
  const u = new URL(req.url)
  const target = new URL(u.pathname + u.search, PUBLIC_ORIGIN)
  if (target.href === u.href) return req
  return new Request(target, req)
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
  app.all('/api/*', (c) => worker.fetch!(withPublicOrigin(c.req.raw) as never, env, ctx as unknown as ExecutionContext) as Promise<Response>)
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
    void runCron(d.getUTCHours() === 19 && m === 0 ? '0 19 * * *' : '*/10 * * * *')
  }, 15_000)

  const stop = async () => {
    clearInterval(timer)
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
