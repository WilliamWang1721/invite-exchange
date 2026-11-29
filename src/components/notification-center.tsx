import { useEffect, useState } from 'react'
import { Bell, CheckCheck, MailOpen } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { timeAgo, type User } from '@/lib/api'
import { extrasApi, type DirectMessage } from '@/lib/extras-api'

/** 右上角通知中心：实时显示未读处理通知与管理员消息，支持单条已读与一键全部已读 */
export function NotificationCenter({
  user,
  unreadCount,
  version,
  onRead,
  onOpenInbox,
}: {
  user: User | null
  unreadCount: number
  version: number
  onRead: (clearAll?: boolean) => void
  onOpenInbox: () => void
}) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<DirectMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user || !open) return
    let cancelled = false
    setLoading(true)
    extrasApi
      .myMessages(false)
      .then((r) => {
        if (!cancelled) setItems(r.messages.slice(0, 12))
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [user?.id, open, version])

  if (!user) return null

  const markOne = async (msg: DirectMessage) => {
    if (msg.read_at) return
    try {
      await extrasApi.markMessageRead(msg.id)
      setItems((prev) => prev.map((m) => (m.id === msg.id ? { ...m, read_at: Date.now() } : m)))
      onRead()
    } catch {
      /* 忽略偶发失败 */
    }
  }

  const markAll = async () => {
    if (!unreadCount) return
    setBusy(true)
    try {
      await extrasApi.markAllMessagesRead()
      setItems((prev) => prev.map((m) => (m.read_at ? m : { ...m, read_at: Date.now() })))
      onRead(true)
      toast('已将全部通知标为已读')
    } catch {
      toast.error('操作失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" title="通知中心" aria-label="通知中心" className="relative">
          <Bell className="size-4" />
          {unreadCount > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-0 sm:w-96">
        <DropdownMenuLabel className="flex items-center justify-between px-3 py-2.5">
          <span className="flex items-center gap-1.5 text-sm font-semibold">
            通知中心
            {unreadCount > 0 ? <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">{unreadCount} 未读</Badge> : null}
          </span>
          {unreadCount > 0 ? (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={markAll} disabled={busy}>
              <CheckCheck className="size-3.5" />
              全部已读
            </Button>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="m-0" />
        <div className="max-h-80 overflow-y-auto">
          {loading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">正在加载通知…</p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-8 text-xs text-muted-foreground">
              <MailOpen className="size-5 opacity-60" />
              <span>暂无通知消息</span>
            </div>
          ) : (
            <div className="divide-y">
              {items.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    void markOne(m)
                  }}
                  className={`flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors hover:bg-muted/60 ${
                    !m.read_at ? 'bg-primary/5' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium">
                      {!m.read_at ? <span className="size-2 rounded-full bg-destructive" /> : null}
                      <span>{m.sender_username}</span>
                    </span>
                    <span className="text-[11px] text-muted-foreground">{timeAgo(m.created_at)}</span>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap text-xs text-foreground/90">{m.content}</p>
                </button>
              ))}
            </div>
          )}
        </div>
        <DropdownMenuSeparator className="m-0" />
        <div className="p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-center text-xs"
            onClick={() => {
              setOpen(false)
              onOpenInbox()
            }}
          >
            前往「我的 → 消息与通知」查看全部与回复
          </Button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
