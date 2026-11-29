import { useEffect, useState } from 'react'
import { Megaphone, Sparkles } from 'lucide-react'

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
import { extrasApi, type ChangelogItem } from '@/lib/extras-api'

const SEEN_VERSION_COOKIE = 'ie_seen_changelog'

function getCookie(name: string): string | null {
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith(`${name}=`))
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null
}

function setCookie(name: string, value: string, days = 365) {
  const maxAge = days * 24 * 60 * 60
  const sec = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax${sec}`
}

/**
 * 更新日志与全站公告弹窗：
 * 1. 强制展示的全站公告（announcement 且 force_show=true）在用户进入时强制展示；
 * 2. 新版本更新日志通过浏览器 Cookie 记录已读版本号，每个版本对每个用户仅自动弹窗展示一次；
 * 3. 也支持通过 manualOpen 手动随时打开查看历史更新日志。
 */
export function ChangelogDialog({
  manualOpen,
  suppressed = false,
  loggedIn = false,
  onManualClose,
}: {
  manualOpen: boolean
  suppressed?: boolean
  loggedIn?: boolean
  onManualClose: () => void
}) {
  const [changelogs, setChangelogs] = useState<ChangelogItem[]>([])
  const [announcements, setAnnouncements] = useState<ChangelogItem[]>([])
  const [latestVersion, setLatestVersion] = useState<string | null>(null)
  const [autoMode, setAutoMode] = useState<'announcement' | 'changelog' | null>(null)
  const [ackNoticeIdx, setAckNoticeIdx] = useState(0)

  useEffect(() => {
    let cancelled = false
    extrasApi
      .changelogs()
      .then((r) => {
        if (cancelled) return
        setChangelogs(r.changelogs)
        setAnnouncements(r.announcements)
        setLatestVersion(r.latest_version)

        const forcedNotices = r.announcements.filter((a) => Boolean(a.force_show))
        if (forcedNotices.length > 0) {
          setAutoMode('announcement')
          return
        }
        if (r.latest_version && getCookie(SEEN_VERSION_COOKIE) !== r.latest_version) {
          setAutoMode('changelog')
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const forcedNotices = announcements.filter((a) => Boolean(a.force_show))
  const currentNotice = forcedNotices[ackNoticeIdx] ?? null

  const closeAuto = () => {
    if (autoMode === 'announcement') {
      if (ackNoticeIdx + 1 < forcedNotices.length) {
        setAckNoticeIdx((i) => i + 1)
        return
      }
      // 公告确认完后，如果还有未看的新版本日志，接着展示一次
      if (latestVersion && getCookie(SEEN_VERSION_COOKIE) !== latestVersion) {
        setAutoMode('changelog')
      } else {
        setAutoMode(null)
      }
      return
    }
    if (autoMode === 'changelog') {
      if (latestVersion) setCookie(SEEN_VERSION_COOKIE, latestVersion)
      setAutoMode(null)
    }
  }

  const open = manualOpen || (!suppressed && autoMode !== null)
  const isNotice = !manualOpen && autoMode === 'announcement' && !!currentNotice
  const latestLog = changelogs[0] ?? null

  useEffect(() => {
    if (!loggedIn || !open) return
    const ids: string[] = []
    if (isNotice && currentNotice) {
      ids.push(currentNotice.id)
    } else if (!manualOpen && autoMode === 'changelog' && latestLog) {
      ids.push(latestLog.id)
    } else if (manualOpen) {
      for (const a of announcements) ids.push(a.id)
      if (latestLog) ids.push(latestLog.id)
    }
    let seen: string[] = []
    try {
      seen = JSON.parse(localStorage.getItem('ie_viewed_changelogs') || '[]') as string[]
    } catch {
      seen = []
    }
    const seenSet = new Set(Array.isArray(seen) ? seen : [])
    const fresh = ids.filter((id) => !seenSet.has(id))
    if (fresh.length === 0) return
    for (const id of fresh) {
      seenSet.add(id)
      void extrasApi.markChangelogViewed(id).catch(() => {})
    }
    try {
      localStorage.setItem('ie_viewed_changelogs', JSON.stringify([...seenSet].slice(-50)))
    } catch {
      /* ignore */
    }
  }, [loggedIn, open, isNotice, currentNotice?.id, manualOpen, autoMode, latestLog?.id, announcements.length])

  const handleOpenChange = (o: boolean) => {
    if (o) return
    if (manualOpen) {
      onManualClose()
    } else {
      closeAuto()
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-lg">
        {isNotice && currentNotice ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Megaphone className="size-4" />
                {currentNotice.title}
              </DialogTitle>
              <DialogDescription className="flex items-center gap-2">
                <Badge variant="default">全站公告</Badge>
                <span>{new Date(currentNotice.created_at).toLocaleDateString('zh-CN')}</span>
              </DialogDescription>
            </DialogHeader>
            <div className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 text-sm leading-relaxed text-foreground">
              {currentNotice.content}
            </div>
            <DialogFooter>
              <Button onClick={closeAuto}>
                {ackNoticeIdx + 1 < forcedNotices.length ? '下一条公告' : '我知道了'}
              </Button>
            </DialogFooter>
          </>
        ) : !manualOpen && autoMode === 'changelog' && latestLog ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Sparkles className="size-4" />
                {latestLog.title}
              </DialogTitle>
              <DialogDescription className="flex items-center gap-2">
                <Badge variant="secondary">版本 {latestLog.version}</Badge>
                <span>{new Date(latestLog.created_at).toLocaleDateString('zh-CN')}</span>
              </DialogDescription>
            </DialogHeader>
            <div className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 text-sm leading-relaxed text-foreground">
              {latestLog.content}
            </div>
            <DialogFooter>
              <Button onClick={closeAuto}>知道了</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Sparkles className="size-4" />
                更新日志与全站公告
              </DialogTitle>
              <DialogDescription>查看最新功能更新记录和管理员发布的站点公告。</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              {announcements.map((a) => (
                <div key={a.id} className="flex flex-col gap-1.5 rounded-lg border border-primary/30 bg-primary/5 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>全站公告</Badge>
                    <span className="font-medium text-sm">{a.title}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {new Date(a.created_at).toLocaleDateString('zh-CN')}
                    </span>
                  </div>
                  <div className="whitespace-pre-wrap text-sm text-foreground">{a.content}</div>
                </div>
              ))}
              {changelogs.length === 0 ? (
                <p className="text-sm text-muted-foreground">暂无更新日志。</p>
              ) : (
                changelogs.map((log) => (
                  <div key={log.id} className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{log.version}</Badge>
                      <span className="font-medium text-sm">{log.title}</span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        {new Date(log.created_at).toLocaleDateString('zh-CN')}
                      </span>
                    </div>
                    <div className="whitespace-pre-wrap text-sm text-muted-foreground">{log.content}</div>
                  </div>
                ))
              )}
            </div>
            <DialogFooter>
              <Button onClick={onManualClose}>关闭</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
