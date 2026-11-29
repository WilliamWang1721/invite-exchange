import { useEffect, useState } from 'react'
import { Mail, Send } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { UserLink } from '@/components/user-profile-dialog'
import { ApiError, timeAgo, type User } from '@/lib/api'
import { extrasApi, type DirectMessage } from '@/lib/extras-api'
import { sendBrowserNotify } from '@/lib/web-notify'

/** 用户登录网站后，若有管理员发来的未读站内私信，自动弹窗展示并支持直接回复反馈给管理员 */
export function DirectMessageDialog({ user, onRead }: { user: User | null; version?: number; onRead?: () => void }) {
  const [queue, setQueue] = useState<DirectMessage[]>([])
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user) {
      setQueue([])
      return
    }
    let cancelled = false
    extrasApi
      .myMessages(true)
      .then((r) => {
        if (!cancelled) {
          setQueue(r.messages)
          if (r.messages.length > 0) {
            const first = r.messages[0]
            sendBrowserNotify('DO Exchange · 新站内消息', first.content.slice(0, 100), `ie-dm-${first.id}`)
          }
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [user?.id])

  const current = queue[0] ?? null

  const dismiss = async () => {
    if (!current) return
    setBusy(true)
    try {
      await extrasApi.markMessageRead(current.id)
      setQueue((q) => q.slice(1))
      setReply('')
      onRead?.()
    } catch {
      setQueue((q) => q.slice(1))
    } finally {
      setBusy(false)
    }
  }

  const sendReply = async () => {
    if (!current || !reply.trim()) return
    setBusy(true)
    try {
      await extrasApi.replyMessage(current.id, reply.trim())
      toast('已将你的反馈回复发给管理员')
      setQueue((q) => q.slice(1))
      setReply('')
      onRead?.()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '回复发送失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!current} onOpenChange={(o) => !o && !busy && dismiss()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="size-4" />
            {current?.msg_type === 'order_event' ? '付费直付订单动态（用户消息）' : current?.msg_type === 'system_notice' ? '系统处理通知' : '收到管理员私信'}
            {queue.length > 1 ? (
              <span className="text-xs font-normal text-muted-foreground">（还有 {queue.length - 1} 条）</span>
            ) : null}
          </DialogTitle>
          {current ? (
            <DialogDescription className="flex items-center gap-2 pt-1">
              <span>来自</span>
              <UserLink username={current.sender_username} avatar={current.sender_avatar} size="xs" />
              <span>· {timeAgo(current.created_at)}</span>
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {current ? (
          <div className="flex flex-col gap-4">
            <div className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 text-sm text-foreground">
              {current.content}
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-xs text-muted-foreground">如需回复或说明情况，可以直接在这里发回给管理员：</span>
              <Textarea
                maxLength={1000}
                placeholder="输入你要反馈给管理员的内容（可选）"
                value={reply}
                onChange={(e) => setReply(e.target.value)}
              />
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={dismiss} disabled={busy}>
            我知道了
          </Button>
          <Button onClick={sendReply} disabled={busy || !reply.trim()}>
            <Send />
            {busy ? '发送中…' : '发回反馈给管理员'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
