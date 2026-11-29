import { useEffect, useState } from 'react'
import { ExternalLink, Mail, Send } from 'lucide-react'
import { toast } from 'sonner'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, timeAgo } from '@/lib/api'
import { extrasApi, type PublicUserProfile } from '@/lib/extras-api'

const EVENT_NAME = 'ie:open-user-profile'

/** 在应用任意位置触发打开某个用户的详情弹窗 */
export function openUserProfile(username: string) {
  if (!username) return
  window.dispatchEvent(new CustomEvent<string>(EVENT_NAME, { detail: username }))
}

/** 全局通用的可点击头像+用户名组件，单击打开用户详情 */
export function UserLink({
  username,
  avatar,
  size = 'sm',
  showName = true,
  className = '',
}: {
  username: string
  avatar?: string | null
  size?: 'xs' | 'sm' | 'md'
  showName?: boolean
  className?: string
}) {
  const sz = size === 'xs' ? 'size-5' : size === 'md' ? 'size-8' : 'size-6'
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        openUserProfile(username)
      }}
      title={`查看 ${username} 的用户详情`}
      className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
    >
      <Avatar className={sz}>
        {avatar ? <AvatarImage src={avatar} alt={username} /> : null}
        <AvatarFallback className="text-[10px]">{username.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      {showName ? <span className="truncate text-sm">{username}</span> : null}
    </button>
  )
}

/** 全局用户详情弹窗：展示统计信息、在 LinuxDO 打开主页/私信、管理员发送站内私信 */
export function UserProfileDialog({ isAdmin }: { isAdmin: boolean }) {
  const [username, setUsername] = useState<string | null>(null)
  const [profile, setProfile] = useState<PublicUserProfile | null>(null)
  const [loading, setLoading] = useState(false)
  const [dmOpen, setDmOpen] = useState(false)
  const [dmText, setDmText] = useState('')
  const [sendForumDm, setSendForumDm] = useState(true)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    const handler = (e: Event) => {
      const name = (e as CustomEvent<string>).detail
      if (!name) return
      setUsername(name)
      setDmOpen(false)
      setDmText('')
    }
    window.addEventListener(EVENT_NAME, handler)
    return () => window.removeEventListener(EVENT_NAME, handler)
  }, [])

  useEffect(() => {
    if (!username) {
      setProfile(null)
      return
    }
    let cancelled = false
    setLoading(true)
    extrasApi
      .userProfile(username)
      .then((r) => {
        if (!cancelled) setProfile(r.user)
      })
      .catch((e) => {
        if (!cancelled) {
          toast.error(e instanceof ApiError ? e.message : '没查到这个用户')
          setUsername(null)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [username])

  const sendDm = async () => {
    if (!profile || !dmText.trim()) return
    setSending(true)
    try {
      const r = await extrasApi.admin.sendMessage(profile.username, dmText.trim(), sendForumDm)
      if (r.linuxdo_dm?.sent) {
        toast(`已双重发送给 ${profile.username}（站内私信 + LinuxDO 论坛私信）`)
      } else if (sendForumDm && r.linuxdo_dm?.reason) {
        toast(`已发送站内私信给 ${profile.username}（论坛私信未发：${r.linuxdo_dm.reason}）`)
      } else {
        toast(`已向 ${profile.username} 发送站内私信，对方登录后会弹窗看到`)
      }
      setDmText('')
      setDmOpen(false)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '私信发送失败')
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open={!!username} onOpenChange={(o) => !o && !sending && setUsername(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>用户详情</DialogTitle>
          <DialogDescription>查看用户社区资料，或前往 LinuxDO 主页 / 发送站内私信。</DialogDescription>
        </DialogHeader>
        {loading || !profile ? (
          <div className="flex flex-col gap-3 py-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <Avatar className="size-12">
                {profile.avatar_url ? <AvatarImage src={profile.avatar_url} alt={profile.username} /> : null}
                <AvatarFallback>{profile.username.slice(0, 1).toUpperCase()}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-semibold">{profile.username}</span>
                  <Badge variant="outline">信任等级 {profile.trust_level}</Badge>
                </div>
                {profile.name && profile.name !== profile.username ? (
                  <p className="truncate text-sm text-muted-foreground">{profile.name}</p>
                ) : null}
                <p className="text-xs text-muted-foreground">加入于 {timeAgo(profile.created_at)}</p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/40 p-3 text-center">
              <div>
                <div className="text-lg font-semibold tabular-nums">{profile.shared_count}</div>
                <div className="text-xs text-muted-foreground">分享码</div>
              </div>
              <div>
                <div className="text-lg font-semibold tabular-nums">{profile.claimed_count}</div>
                <div className="text-xs text-muted-foreground">已领取</div>
              </div>
              <div>
                <div className="text-lg font-semibold tabular-nums">{profile.thanks_count}</div>
                <div className="text-xs text-muted-foreground">收到感谢</div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className="flex-1">
                <a href={profile.linuxdo_url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  在 LinuxDO 打开主页
                </a>
              </Button>
              {isAdmin ? (
                <Button
                  type="button"
                  variant={dmOpen ? 'secondary' : 'default'}
                  className="flex-1"
                  onClick={() => setDmOpen((v) => !v)}
                >
                  <Mail />
                  {dmOpen ? '收起私信框' : '发送站内私信'}
                </Button>
              ) : null}
            </div>

            {isAdmin && dmOpen ? (
              <div className="flex flex-col gap-2 rounded-md border p-3">
                <Textarea
                  maxLength={1000}
                  placeholder={`写给 ${profile.username} 的站内私信，对方登录后将收到弹窗提示并可直接回复…`}
                  value={dmText}
                  onChange={(e) => setDmText(e.target.value)}
                />
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                  <input
                    type="checkbox"
                    className="size-4 rounded border"
                    checked={sendForumDm}
                    onChange={(e) => setSendForumDm(e.target.checked)}
                  />
                  <span>同时通过绑定的 LinuxDO 账号发送论坛私信（双重发放）</span>
                </label>
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setDmOpen(false)} disabled={sending}>
                    取消
                  </Button>
                  <Button type="button" size="sm" onClick={sendDm} disabled={sending || !dmText.trim()}>
                    <Send />
                    {sending ? '发送中…' : '发送私信'}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setUsername(null)} disabled={sending}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
