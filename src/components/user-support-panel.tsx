import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { api, ApiError, type AdminUser, type Page } from '@/lib/api'
import { BREAKDOWN_LABELS, levelPerks, signed } from '@/lib/trust-api'
import { RECORD_KINDS, RECORD_LABELS, recordValue, userSupportApi, type RecordKind, type SupportRecord, type UserOverview } from '@/lib/user-support-api'
import { usePaged } from '@/lib/use-paged'
import { LoadMore } from '@/components/load-more'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

const message = (e: unknown) => e instanceof ApiError ? e.message : '查询失败，请重试'

export function UserSupportPanel({ version, onGo }: { version: number; onGo: (tab: string) => void }) {
  const [input, setInput] = useState('')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [selected, setSelected] = useState<AdminUser | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const query = input.trim()
    if (!query) return
    let active = true
    const timer = setTimeout(() => {
      setLoading(true)
      setError('')
      api.admin.users(query, { limit: 50, offset: 0 }).then((r) => {
        if (!active) return
        setUsers(r.users)
        const exact = r.users.filter((u) => u.username.toLowerCase() === query.toLowerCase())
        setSelected(exact.length === 1 ? exact[0] : null)
      }).catch((e) => { if (active) setError(message(e)) }).finally(() => { if (active) setLoading(false) })
    }, 300)
    return () => { active = false; clearTimeout(timer) }
  }, [input, retry, version])

  const select = (u: AdminUser) => setSelected(u)
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>用户问题处理</CardTitle>
          <CardDescription>输入用户名自动查询。完整用户名匹配后展开资料；多个匹配时请选择账号。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Label htmlFor="support-username">用户名</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input id="support-username" value={input} autoComplete="off" placeholder="输入用户名，自动查询" className="pl-9"
              onChange={(e) => { setInput(e.target.value); setSelected(null); setUsers([]); setError(''); setLoading(Boolean(e.target.value.trim())) }} />
          </div>
          <div role="status" aria-live="polite" className="text-sm text-muted-foreground">
            {error || (loading ? '正在查询…' : !input.trim() ? '等待输入用户名。' : users.length ? `找到 ${users.length} 个匹配账号。` : '没有找到这个用户。')}
          </div>
          {error ? <Button variant="outline" className="self-start" onClick={() => setRetry((n) => n + 1)}>重试查询</Button> : null}
          {!loading && users.length && !selected ? <div className="flex flex-wrap gap-2" aria-label="匹配用户">
            {users.map((u) => <Button key={u.id} variant="outline" className="h-auto max-w-full whitespace-normal text-left" onClick={() => select(u)}>
              {u.username}{u.name ? `（${u.name}）` : ''} · #{u.id}
            </Button>)}
            {users.length === 50 ? <p className="text-xs text-muted-foreground">匹配较多，请输入更完整的用户名。</p> : null}
          </div> : null}
        </CardContent>
      </Card>
      {selected ? <UserDetails key={selected.id} id={selected.id} version={version} onGo={onGo} /> : null}
    </div>
  )
}

function UserDetails({ id, version, onGo }: { id: number; version: number; onGo: (tab: string) => void }) {
  const [data, setData] = useState<UserOverview | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [kind, setKind] = useState<RecordKind>('claims')
  const [chain, setChain] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    setData(null)
    setError('')
    userSupportApi.overview(id).then((r) => { if (active) setData(r) }).catch((e) => { if (active) setError(message(e)) })
    return () => { active = false }
  }, [id, version, revision])
  const refresh = () => setRevision((n) => n + 1)
  if (error) return <Card><CardContent className="flex flex-col gap-3"><p role="alert">{error}</p><Button variant="outline" onClick={refresh}>重试资料</Button></CardContent></Card>
  if (!data) return <Skeleton className="h-48" aria-label="加载用户资料" />
  const { user, trust, effects, summary } = data
  const relays = trust.details.relays
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="break-all">{user.username} 的站内资料</CardTitle>
          <CardDescription>注册于 {recordValue('created_at', user.created_at)} · 最近登录 {recordValue('last_login_at', user.last_login_at)}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">本站 #{user.id}</Badge><Badge variant="outline">LinuxDO #{user.linuxdo_id}</Badge>
            <Badge variant="outline">LinuxDO 等级 {user.trust_level}</Badge>
            {user.linuxdo_id < 0 ? <Badge variant="secondary">测试账号</Badge> : null}
            {user.name ? <span className="text-sm">昵称：{user.name}</span> : null}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['领取次数', summary.claims], ['送出次数', summary.given], ['待放回接力', summary.awaiting_relay], ['待处理无效反馈', summary.open_reports]].map(([label, value]) => (
              <div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold tabular-nums">{value}</p></div>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">Passkey {user.passkeys} 个 · 有效 API 令牌 {user.api_tokens} 个 · 排行榜{user.show_on_leaderboard ? '展示中' : '未展示'} · 接受打赏{user.accept_tips ? '已开启' : '未开启'}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={refresh}>刷新用户资料</Button>
            {Object.entries({ reports: '处理无效反馈', relay: '处理接力押金', trust: '信用管理', feedback: '处理网站反馈' }).map(([tab, label]) => <Button key={tab} variant="outline" size="sm" onClick={() => onGo(tab)}>{label}</Button>)}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>信用：{trust.score} 分 · {trust.name}</CardTitle><CardDescription>{data.enforced ? '信用等级生效中' : '信用仅展示，当前按普通用户执行'} · 计算于 {recordValue('computed_at', trust.computed_at)}</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">{levelPerks(effects).map((perk) => <Badge key={perk} variant="outline">{perk}</Badge>)}</div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">{BREAKDOWN_LABELS.map(({ key, label }) => <div key={key} className="flex justify-between gap-3"><dt>{label}</dt><dd>{signed(trust.breakdown[key])}</dd></div>)}</dl>
          <p className="text-sm text-muted-foreground">接力补码：6 小时内 {relays.prompt}、24 小时内 {relays.ok}、48 小时内 {relays.slow}、超时补 {relays.late}、超时未补 {relays.overdue}、补码期内 {relays.pending}。确认假码 {trust.details.admin_fakes} 个，被退还 {trust.details.self_returns} 次。</p>
          {trust.details.capped ? <p className="text-sm text-destructive">有超时未补的接力码，信用等级最高到「普通」。</p> : null}
          {user.xt_note ? <p className="text-sm whitespace-pre-wrap">管理员备注：{user.xt_note}（{user.adjusted_by ?? '—'} · {recordValue('xt_adjusted_at', user.xt_adjusted_at)}）</p> : null}
        </CardContent>
      </Card>
      <Tabs value={kind} onValueChange={(v) => setKind(v as RecordKind)} className="gap-4">
        <TabsList className="h-auto! max-w-full flex-wrap">{Object.entries(RECORD_KINDS).map(([key, label]) => <TabsTrigger key={key} value={key}>{label} {summary[key as RecordKind]}</TabsTrigger>)}</TabsList>
        <TabsContent value={kind}>
          <Card><CardHeader><CardTitle>{RECORD_KINDS[kind]}</CardTitle><CardDescription>按时间倒序，保留已结束和已作废的记录。点「查看接力链」追溯实际关联的上下游。</CardDescription></CardHeader>
            <CardContent><Records key={kind} version={version + revision} fetchPage={(page) => userSupportApi.records(id, kind, page)}
              onChain={kind === 'claims' || kind === 'given' ? (r) => setChain(r.id) : kind === 'deposits' ? (r) => setChain(String(r.claim_id)) : undefined} /></CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <Dialog open={chain !== null} onOpenChange={(o) => !o && setChain(null)}>
        <DialogContent className="sm:max-w-3xl"><DialogHeader><DialogTitle>接力链历史</DialogTitle><DialogDescription>按领取时间从早到晚排列；领取编号连接上下游，包含分支和作废记录。仅显示本站仍保留的实际关联。</DialogDescription></DialogHeader>
          {chain ? <Records key={chain} version={version + revision} fetchPage={(page) => userSupportApi.chain(id, chain, page)} chain /> : null}
        </DialogContent>
      </Dialog>
    </>
  )
}

function Records({ fetchPage, version, onChain, chain = false }: {
  fetchPage: (page: Page) => Promise<{ records: SupportRecord[]; has_more: boolean }>
  version: number; onChain?: (record: SupportRecord) => void; chain?: boolean
}) {
  const [error, setError] = useState('')
  const list = usePaged<SupportRecord>(async (page) => {
    setError('')
    try { const r = await fetchPage(page); return { items: r.records, has_more: r.has_more } }
    catch (e) { setError(message(e)); throw e }
  }, '', version)
  return <div className="flex flex-col gap-3">
    {error ? <div role="alert" className="flex flex-wrap items-center gap-2"><span>{error}</span><Button variant="outline" size="sm" onClick={list.reload}>重试记录</Button></div>
      : list.items === null ? <Skeleton className="h-32" /> : !list.items.length ? <p className="py-6 text-center text-sm text-muted-foreground">暂无这类记录。</p> : null}
    {list.items?.map((r) => <article key={r.id} className="min-w-0 rounded-lg border p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{r.product ?? r.title ?? '记录'}{chain ? ` · ${r.sharer} → ${r.recipient}` : ''}</h3>
        <time className="text-xs text-muted-foreground">{recordValue('created_at', r.at)}</time>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{Object.entries(r).filter(([key]) => key !== 'at').map(([key, value]) => <div key={key} className="min-w-0"><dt className="text-xs text-muted-foreground">{RECORD_LABELS[key] ?? key}</dt><dd className="whitespace-pre-wrap break-all">{recordValue(key, value)}</dd></div>)}</dl>
      {onChain && r.claim_id !== null ? <Button variant="outline" size="sm" className="mt-3" onClick={() => onChain(r)}>查看接力链</Button> : null}
    </article>)}
    {list.items ? <LoadMore shown={list.items.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
  </div>
}
