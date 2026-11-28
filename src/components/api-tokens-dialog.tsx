import { useCallback, useEffect, useState } from 'react'
import { Bot, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton } from '@/components/copy-button'

import { timeAgo, timeUntil } from '@/lib/api'
import { apiTokensApi, type ApiToken, type ApiTokenLog } from '@/lib/api-tokens'

const EXPIRY = [
  { days: 0, label: '不过期' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
]

// 「API 令牌」：给自己的脚本或 AI 用的令牌，权限和自己登录时一样
export function ApiTokensDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [list, setList] = useState<ApiToken[] | null>(null)
  const [max, setMax] = useState(10)
  const [rate, setRate] = useState(120)
  const [logs, setLogs] = useState<ApiTokenLog[] | null>(null)
  const [name, setName] = useState('')
  const [scope, setScope] = useState<'read' | 'write'>('write')
  const [days, setDays] = useState(0)
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<number | null>(null)
  const [showLogs, setShowLogs] = useState(false)
  const [logsMore, setLogsMore] = useState<number | null>(null)
  const [logsBusy, setLogsBusy] = useState(false)

  const load = useCallback(() => {
    apiTokensApi
      .list()
      .then((r) => {
        setList(r.tokens)
        setMax(r.max)
        setRate(r.rate_per_minute)
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : '读取令牌失败'))
  }, [])

  useEffect(() => {
    if (!open) return
    setFresh(null)
    setConfirmId(null)
    setShowLogs(false)
    setLogs(null)
    setName('')
    load()
  }, [open, load])

  useEffect(() => {
    if (!open || !showLogs) return
    apiTokensApi
      .logs()
      .then((r) => {
        setLogs(r.logs)
        setLogsMore(r.has_more ? r.next_offset : null)
      })
      .catch(() => setLogs([]))
  }, [open, showLogs])

  const moreLogs = async () => {
    if (logsMore === null) return
    setLogsBusy(true)
    try {
      const r = await apiTokensApi.logs(logsMore)
      setLogs((cur) => [...(cur ?? []), ...r.logs])
      setLogsMore(r.has_more ? r.next_offset : null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '读取记录失败')
    } finally {
      setLogsBusy(false)
    }
  }

  const create = async () => {
    setBusy(true)
    try {
      const r = await apiTokensApi.create({ name: name.trim(), scope, expires_days: days })
      setFresh(r.token)
      setName('')
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '生成失败')
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id: number) => {
    setBusy(true)
    try {
      await apiTokensApi.revoke(id)
      setConfirmId(null)
      toast('已撤销，这个令牌马上失效')
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '撤销失败')
    } finally {
      setBusy(false)
    }
  }

  const full = list !== null && list.length >= max
  const docs = `${location.origin}/api/v1/docs`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="size-5" />
            API 令牌
          </DialogTitle>
          <DialogDescription>
            给你自己的脚本或 AI 用。带上令牌调用 <code>/api/v1</code>，能做的事和你在网页上一样。付押金、打赏只会拿到付款链接，钱还要你自己去付。
            <a className="ml-1 underline" href={docs} target="_blank" rel="noreferrer">
              查看接口文档
            </a>
          </DialogDescription>
        </DialogHeader>

        {fresh ? (
          <Alert>
            <AlertTitle>新令牌只显示这一次，现在复制保存好</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs">{fresh}</code>
                <CopyButton value={fresh} />
              </div>
              <span>用法：请求头加上 Authorization: Bearer 令牌。不要发给不信任的人或网站。</span>
            </AlertDescription>
          </Alert>
        ) : null}

        {full ? (
          <Alert>
            <AlertTitle>已经有 {max} 个令牌</AlertTitle>
            <AlertDescription>先撤销不用的，再生成新的。</AlertDescription>
          </Alert>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && name.trim()) create()
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor="token-name">名字（比如「Claude」「我的脚本」）</Label>
              <Input id="token-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Claude" />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">权限</span>
              <Button type="button" size="sm" variant={scope === 'write' ? 'default' : 'outline'} onClick={() => setScope('write')}>
                和我一样
              </Button>
              <Button type="button" size="sm" variant={scope === 'read' ? 'default' : 'outline'} onClick={() => setScope('read')}>
                只读
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">有效期</span>
              {EXPIRY.map((x) => (
                <Button key={x.days} type="button" size="sm" variant={days === x.days ? 'default' : 'outline'} onClick={() => setDays(x.days)}>
                  {x.label}
                </Button>
              ))}
            </div>
            <Button type="submit" disabled={busy || !name.trim() || list === null}>
              <Plus />
              生成令牌
            </Button>
          </form>
        )}

        <Separator />

        <div className="flex flex-col gap-3">
          <div className="text-sm font-medium">我的令牌</div>
          {list === null ? (
            <Skeleton className="h-14 w-full" />
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有令牌。</p>
          ) : (
            list.map((t) => (
              <div key={t.id} className="flex items-start gap-2 rounded-md border p-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{t.name}</span>
                    <Badge variant={t.scope === 'read' ? 'secondary' : 'outline'}>{t.scope === 'read' ? '只读' : '和我一样'}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <code>{t.prefix}…</code> · 生成于 {timeAgo(t.created_at)} ·{' '}
                    {t.last_used_at ? `上次使用 ${timeAgo(t.last_used_at)}` : '还没用过'}
                    {t.expires_at ? ` · ${t.expires_at > Date.now() ? `${timeUntil(t.expires_at)}过期` : '已过期'}` : ''}
                  </div>
                </div>
                {confirmId === t.id ? (
                  <div className="flex gap-1">
                    <Button size="sm" variant="destructive" disabled={busy} onClick={() => revoke(t.id)}>
                      撤销
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmId(null)}>
                      取消
                    </Button>
                  </div>
                ) : (
                  <Button size="icon" variant="ghost" aria-label="撤销" onClick={() => setConfirmId(t.id)}>
                    <Trash2 />
                  </Button>
                )}
              </div>
            ))
          )}
          <p className="text-xs text-muted-foreground">每个令牌每分钟最多 {rate} 次请求。令牌做的修改和被拒的请求都会记下来。</p>
        </div>

        <div className="flex flex-col gap-2">
          <Button variant="ghost" size="sm" className="self-start" onClick={() => setShowLogs((v) => !v)}>
            {showLogs ? '收起调用记录' : '查看调用记录'}
          </Button>
          {showLogs ? (
            logs === null ? (
              <Skeleton className="h-10 w-full" />
            ) : logs.length === 0 ? (
              <p className="text-sm text-muted-foreground">还没有记录。</p>
            ) : (
              <ul className="flex flex-col gap-1 text-xs">
                {logs.map((l) => (
                  <li key={l.id} className="flex gap-2">
                    <span className="shrink-0 text-muted-foreground">{timeAgo(l.at)}</span>
                    <span className="shrink-0">{l.token_name}</span>
                    <code className="min-w-0 flex-1 truncate">
                      {l.method} {l.path}
                    </code>
                    <span className={l.status < 400 ? 'text-muted-foreground' : 'text-destructive'}>{l.status}</span>
                  </li>
                ))}
              </ul>
            )
          ) : null}
          {showLogs && logsMore !== null ? (
            <Button variant="outline" size="sm" className="self-start" disabled={logsBusy} onClick={moreLogs}>
              加载更早的记录
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
