// LINUX DO 微应用模式（npm run build:mapp 打的包）。网页版里 MAPP 是 false，这里的函数都不会走到。
//
// 微应用跑在论坛的容器里：不能直接 fetch、不带 Cookie、打不开任意链接。
// 所以：接口统一走平台 SDK 的 http.request('api')（manifest 里声明的 /api/mapp/rpc，带平台 JWT）；
// 付款打开网页版固定地址；复制走 SDK 剪贴板；排到时的提醒走论坛私信。
import { toast } from 'sonner'

export const MAPP = import.meta.env.VITE_MAPP === '1'
/** 网页版地址（manifest 的 links 里必须有一模一样的 `${SITE}/api/mapp/pay`） */
export const MAPP_SITE = (import.meta.env.VITE_MAPP_SITE as string | undefined) ?? 'https://exchange.fshark.cloud'
export const MAPP_PAY_URL = `${MAPP_SITE}/api/mapp/pay`

// 只写用到的那部分 SDK 类型（完整类型见 linux-do/mapp-developer-guide 的 sdk/index.d.ts）
type MiniAppSDK = {
  ready: Promise<void>
  lifecycle: { ready(): Promise<void> }
  user: { getCurrent(): Promise<{ id: number; username: string; name: string } | null> }
  theme: {
    get(): Promise<{ mode: 'light' | 'dark' }>
    onChange(l: (t: { mode: 'light' | 'dark' }) => void): () => void
  }
  launch: { getParameters(): Promise<{ query: Record<string, string[]>; hash: string }> }
  localStorage: {
    exportData(): Promise<{ format: 1; entries: [string, string][] }>
    setItem(k: string, v: string): Promise<null>
    removeItem(k: string): Promise<null>
  }
  clipboard: { writeText(text: string): Promise<null> }
  links: { open(url: string): Promise<null> }
  http: {
    request(
      endpoint: string,
      options: { json?: unknown; timeoutMs?: number },
    ): Promise<{ status: number; headers: Record<string, string>; body: unknown }>
  }
  notifications: {
    request(
      templateId: string,
      req: { mode: 'backend'; reason: string; params?: Record<string, string>; query?: Record<string, string> },
    ): Promise<{ mode: 'backend'; token: string; expiresAt: number; deliveryUrl: string } | { mode: 'frontend' }>
  }
}

export function sdk(): MiniAppSDK {
  const s = (globalThis as { miniApp?: MiniAppSDK }).miniApp
  if (!s) throw new Error('只能在 LINUX DO 微应用里运行')
  return s
}

const errorText = (e: unknown) => {
  const code = (e as { code?: string })?.code
  if (code === 'USER_CANCELLED') return null
  if (code === 'NOTIFICATIONS_DISABLED') return '你关掉了这个应用的通知，可以在应用信息里重新打开'
  if (code === 'PERMISSION_DENIED') return '这个功能还没获得平台批准'
  return e instanceof Error && e.message ? e.message : '操作没成功，稍后再试'
}

// ---------- 接口 ----------

let profile: Promise<{ username: string } | null> | null = null

/** 走平台 SDK 调接口，返回值和 fetch 版一样是 { status, body } */
export async function mappRequest(path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  // 第一次请求带上论坛用户名，服务器会到论坛公开资料核对编号（只在建账号时用）
  profile ??= sdk()
    .user.getCurrent()
    .then((u) => (u ? { username: u.username } : null))
    .catch(() => null)
  const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined
  let res: Awaited<ReturnType<MiniAppSDK['http']['request']>>
  // 平台的登录凭证 15 分钟过期；手机上应用切到后台再回来，可能带着过期凭证发请求。
  // 服务器在验凭证这一步就拒了（请求根本没执行），平台说下次调用会重新取凭证，所以原样再发一次是安全的。
  for (let attempt = 0; ; attempt++) {
    try {
      // 平台只收纯 JSON 值：值为 undefined 的键会被当成参数错误（INVALID_ARGUMENTS），所以没有的字段直接不放
      const user = await profile
      const json: Record<string, unknown> = { method: (init?.method ?? 'GET').toUpperCase(), path }
      if (body !== undefined) json.body = body
      if (user) json.profile = user
      res = await sdk().http.request('api', {
        json: JSON.parse(JSON.stringify(json)),
        timeoutMs: 30_000,
      })
    } catch (e) {
      // 请求根本没到（跨域被拦、网络断、平台拒绝）：把平台给的错误码带出来，方便排查
      const code = (e as { code?: string })?.code
      const detail = code || (e instanceof Error ? e.message : '')
      throw new Error(`连不上服务器${detail ? `（${detail}）` : ''}`)
    }
    const authFailed = res.status === 401 && (res.body as { error?: unknown } | null)?.error === 'mapp_auth'
    if (authFailed && attempt === 0) continue
    return { status: res.status, body: res.body }
  }
}

// ---------- 付款：跳出微应用到网页版付，付完回来自动刷新 ----------

type PayResult = { url?: string | null; pay_on_site?: string; id: string; direct?: boolean; simulated?: boolean }

/** 接口回来的付款结果：网页版直接跳 LDC；微应用里打开网页版固定地址，然后等到账 */
export async function goPay(r: PayResult) {
  if (r.simulated) {
    toast.success('模拟付款成功，未发生真实 LDC 转账')
    return
  }
  if (!MAPP) {
    if (r.url) window.location.href = r.url
    return
  }
  try {
    await sdk().links.open(MAPP_PAY_URL)
  } catch (e) {
    const t = errorText(e)
    if (t) toast.error(t)
    return
  }
  if (r.direct) {
    toast('请在新打开的 LDC 页面向贡献者打赏，本站不确认这笔付款', { duration: 10000 })
    return
  }
  toast('在新打开的网页里完成付款，付好回到这里会自动刷新', { duration: 10000 })
  watchPayment(r.id)
}

let watching: { id: string; stop: () => void } | null = null

function watchPayment(id: string) {
  watching?.stop()
  const started = Date.now()
  let timer: ReturnType<typeof setInterval> | undefined
  const check = async () => {
    if (Date.now() - started > 20 * 60 * 1000) return stop()
    const r = await mappRequest(`/mapp/pay-status?id=${encodeURIComponent(id)}`).catch(() => null)
    const b = r?.body as { paid?: boolean } | undefined
    if (r?.status === 404) return stop()
    if (b?.paid) {
      stop()
      toast.success('付款已到账')
      window.dispatchEvent(new Event('mapp:refresh'))
    }
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') void check()
  }
  const stop = () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('focus', onVisible)
    if (watching?.id === id) watching = null
  }
  timer = setInterval(check, 5000)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onVisible)
  watching = { id, stop }
}

// ---------- 复制 ----------

export async function copyText(text: string) {
  if (MAPP) await sdk().clipboard.writeText(text)
  else await navigator.clipboard.writeText(text)
}

// ---------- 排到时论坛私信提醒 ----------

export async function queueNoticeStatus() {
  const r = await mappRequest('/mapp/notify')
  return r.body as { armed: boolean; permits: number; until: number | null; notice: number; notice_until: number | null }
}

/** 必须在按钮点击里调用：向平台申请一次提醒许可，交给服务器，排到时由服务器让论坛发私信 */
export async function armQueueNotice() {
  try {
    const permit = await sdk().notifications.request('queueTurn', {
      mode: 'backend',
      reason: '排队轮到你时用论坛私信提醒你去领码',
      query: { view: 'mine' },
    })
    if (permit.mode !== 'backend') return false
    const r = await mappRequest('/mapp/notify', {
      method: 'POST',
      body: JSON.stringify({ token: permit.token, deliveryUrl: permit.deliveryUrl, expiresAt: permit.expiresAt }),
    })
    if (r.status !== 200) {
      toast.error((r.body as { message?: string })?.message ?? '提醒没开成，稍后再试')
      return false
    }
    toast.success('好了，排到你时会发论坛私信提醒（一次）')
    return true
  } catch (e) {
    const t = errorText(e)
    if (t) toast.error(t)
    return false
  }
}

/** 必须在按钮点击里调用：要一次通用的微应用通知许可（什么通知都能用，发一条用掉一次，30 天内有效） */
export async function armNotice() {
  try {
    const permit = await sdk().notifications.request('notice', {
      mode: 'backend',
      reason: '网站有你的通知（排队、押金、码被领、奖励等）时，用论坛私信告诉你一次',
      query: { view: 'mine' },
    })
    if (permit.mode !== 'backend') return null
    const r = await mappRequest('/mapp/notify', {
      method: 'POST',
      body: JSON.stringify({ template: 'notice', token: permit.token, deliveryUrl: permit.deliveryUrl, expiresAt: permit.expiresAt }),
    })
    if (r.status !== 200) {
      toast.error((r.body as { message?: string })?.message ?? '没加上，稍后再试')
      return null
    }
    return (r.body as { permits: number }).permits
  } catch (e) {
    const t = errorText(e)
    if (t) toast.error(t)
    return null
  }
}

// ---------- 启动 ----------

/** 容器里可能拿不到浏览器 localStorage：换成内存版，内容同步到平台的应用存档 */
async function installStorage() {
  try {
    window.localStorage.getItem('x')
    return
  } catch {
    // 用下面的替身
  }
  const data = new Map<string, string>()
  try {
    const snap = await sdk().localStorage.exportData()
    for (const [k, v] of snap.entries) data.set(k, v)
  } catch {
    // 没有存档权限就只在内存里
  }
  const save = (k: string, v: string | null) => {
    const p = v === null ? sdk().localStorage.removeItem(k) : sdk().localStorage.setItem(k, v)
    p.catch(() => {})
  }
  const shim: Storage = {
    get length() {
      return data.size
    },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(String(k)) ?? null,
    setItem: (k, v) => {
      data.set(String(k), String(v))
      save(String(k), String(v))
    },
    removeItem: (k) => {
      data.delete(String(k))
      save(String(k), null)
    },
    clear: () => {
      for (const k of data.keys()) save(k, null)
      data.clear()
    },
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, value: shim })
}

function applyTheme(mode: 'light' | 'dark') {
  document.documentElement.classList.toggle('dark', mode === 'dark')
}

/** 容器里点链接：站内登录链接提示去论坛登录；外部链接改成复制（微应用只能打开审核过的固定地址） */
function interceptLinks() {
  document.addEventListener(
    'click',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a) return
      const href = a.getAttribute('href') ?? ''
      if (href.startsWith('#')) return
      e.preventDefault()
      if (href.startsWith('/api/auth/')) {
        toast('请先登录 LINUX DO 论坛，再打开这个应用')
        return
      }
      if (/^https?:\/\//i.test(href)) {
        copyText(href)
          .then(() => toast('链接已复制，到浏览器里打开'))
          .catch(() => toast.error('没能复制链接'))
      }
    },
    true,
  )
}

/** 微应用入口在渲染前调用 */
export async function startMapp() {
  const s = sdk()
  await s.ready
  await installStorage()
  try {
    applyTheme((await s.theme.get()).mode)
    s.theme.onChange((t) => applyTheme(t.mode))
  } catch {
    // 没有主题权限就用默认浅色
  }
  try {
    // 私信里的「打开应用」会带 ?view=mine
    const view = (await s.launch.getParameters()).query.view?.[0]
    if (view && /^[a-z]+$/.test(view)) {
      try {
        window.history.replaceState(null, '', `#${view}`)
      } catch {
        window.location.hash = view
      }
    }
  } catch {
    // 没有启动参数权限
  }
  interceptLinks()
}
