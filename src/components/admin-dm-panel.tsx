import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, timeUntil } from '@/lib/api'
import { dmApi, type DmAdminStatus } from '@/lib/dm-api'

const err = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/** 后台「论坛私信」：连上发私信的论坛账号、看发送情况、给用户发消息 */
export function AdminDmPanel({ version }: { version: number }) {
  const [st, setSt] = useState<DmAdminStatus | null>(null)
  const [authUrl, setAuthUrl] = useState<string | null>(null)
  const [payload, setPayload] = useState('')
  const [to, setTo] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(() => {
    dmApi.admin.status().then(setSt).catch((e) => toast.error(err(e, '加载失败')))
  }, [])
  useEffect(load, [load, version])

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
      load()
    }
  }

  const start = () =>
    run('connect', async () => {
      try {
        const r = await dmApi.admin.connect()
        setAuthUrl(r.url)
        window.open(r.url, '_blank', 'noopener')
      } catch (e) {
        toast.error(err(e, '生成授权链接失败'))
      }
    })

  const finish = () =>
    run('finish', async () => {
      try {
        const r = await dmApi.admin.finish(payload)
        setPayload('')
        setAuthUrl(null)
        if (r.bot) toast.success(`已连上论坛账号 ${r.bot}，私信通知开始发送`)
        else toast.warning(`密钥已保存，但检查没通过：${r.check ?? '原因不明'}`)
      } catch (e) {
        toast.error(err(e, '授权没完成'))
      }
    })

  const disconnect = () =>
    run('disconnect', async () => {
      if (!window.confirm('断开后所有人都收不到论坛私信通知，确定吗？')) return
      try {
        await dmApi.admin.disconnect()
        toast('已断开')
      } catch (e) {
        toast.error(err(e, '断开失败'))
      }
    })

  const check = () =>
    run('check', async () => {
      try {
        const r = await dmApi.admin.check()
        if (r.ok) toast.success(`密钥可用，发信账号 ${r.username}`)
        else toast.error(`密钥不能用：${r.error}`)
      } catch (e) {
        toast.error(err(e, '检查失败'))
      }
    })

  const send = () =>
    run('send', async () => {
      try {
        const r = await dmApi.admin.message(text.trim(), to.trim() || undefined)
        if (r.ok) {
          toast.success(`已发给 ${r.to}`)
          setText('')
        } else toast.warning(`还没发出去，会自动重试${r.error ? `：${r.error}` : ''}`)
      } catch (e) {
        toast.error(err(e, '发送失败'))
      }
    })

  const flush = () =>
    run('run', async () => {
      try {
        const r = await dmApi.admin.run()
        toast(`发出 ${r.sent} 条${r.waiting ? `，${r.waiting} 人还在等合并或频率限制` : ''}${r.reason ? `（${r.reason}）` : ''}`)
      } catch (e) {
        toast.error(err(e, '发送失败'))
      }
    })

  if (!st) return null

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            论坛私信通知
            {st.connected ? <Badge>已连上 {st.bot ?? ''}</Badge> : <Badge variant="secondary">没连上</Badge>}
          </CardTitle>
          <CardDescription>
            两条渠道：一个专门的论坛通知号给用户发 LINUX DO 私信（主要渠道），以及用户在微应用里存的「微应用通知」次数（兜底，或用户选了优先用它）。通知包括排到了、押金、码被领、奖励、打赏、举报结果、反馈处理等。
            每个用户一个私信会话，第一次新建、之后都回复在里面；同一时间的几件事合成一条。用户默认全收，可以在「我的 → 私信通知」里关。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          {st.connected ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="24 小时发出" value={st.sent_24h} />
                <Stat label="待发事件" value={st.pending} />
                <Stat label={`24 小时新建会话（上限 ${st.limits.new_threads_daily ?? '-'}）`} value={st.new_threads_24h} />
                <Stat label="24 小时没收下" value={st.failed_24h} />
              </div>
              {st.backoff_until && st.backoff_until > Date.now() ? (
                <p className="text-amber-600">暂停中，{timeUntil(st.backoff_until)}后继续。</p>
              ) : null}
              {st.last_error ? <p className="text-destructive">最近的问题：{st.last_error}</p> : null}
              <p className="text-xs text-muted-foreground">
                微应用通知：{st.mapp_users} 人存了次数，24 小时用它发出 {st.mapp_sent_24h} 条。关了总开关的用户 {st.opted_out} 人。私信里的链接用 {st.site || '（还不知道网站地址，设 PUBLIC_ORIGIN）'}。
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={!!busy} onClick={check}>检查密钥</Button>
                <Button size="sm" variant="outline" disabled={!!busy} onClick={flush}>立即发送待发的</Button>
                <Button size="sm" variant="outline" disabled={!!busy} onClick={start}>换一个论坛账号</Button>
                <Button size="sm" variant="destructive" disabled={!!busy} onClick={disconnect}>断开</Button>
              </div>
            </>
          ) : null}
          {!st.connected || authUrl ? (
            <ol className="flex list-decimal flex-col gap-3 pl-5">
              <li>
                在浏览器里用<strong>要发私信的论坛账号</strong>登录 {st.forum}（建议信任等级 2 以上，等级低的账号论坛不让发私信或限得很严）。
              </li>
              <li>
                <Button size="sm" disabled={!!busy} onClick={start}>生成授权链接</Button>
                {authUrl ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    已在新窗口打开，没弹出来就
                    <a className="underline" href={authUrl} target="_blank" rel="noreferrer">点这里</a>
                    。30 分钟内有效。
                  </span>
                ) : null}
              </li>
              <li>在论坛页面点「授权」，页面会显示一段很长的文字，全部复制下来贴到这里：</li>
              <li className="list-none">
                <Textarea rows={4} value={payload} onChange={(e) => setPayload(e.target.value)} placeholder="论坛授权后显示的那段文字" />
                <Button className="mt-2" size="sm" disabled={!!busy || !payload.trim()} onClick={finish}>完成连接</Button>
              </li>
            </ol>
          ) : null}
        </CardContent>
      </Card>

      {st.connected || st.mapp_users > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>发一条管理员私信</CardTitle>
            <CardDescription>马上发：有通知号就发到对方的通知会话里，没有就用对方的微应用通知次数。不填用户名就发给你自己，用来测试。</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="dm-to">论坛用户名（要在本站登录过）</Label>
              <Input id="dm-to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="不填 = 发给自己" />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="dm-text">内容</Label>
              <Textarea id="dm-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} />
            </div>
            <Button className="self-start" size="sm" disabled={!!busy || text.trim().length < 2} onClick={send}>
              {busy === 'send' ? '发送中…' : '发送'}
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  )
}
