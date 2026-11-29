import { useEffect, useState } from 'react'
import { Eye, Megaphone, Plus, Search, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { UserLink } from '@/components/user-profile-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, timeAgo } from '@/lib/api'
import { extrasApi, type ChangelogItem, type ChangelogViews } from '@/lib/extras-api'

/** 更新日志与全站公告管理面板 */
export function AdminChangelogPanel({ version }: { version: number }) {
  const [items, setItems] = useState<ChangelogItem[] | null>(null)
  const [builtin, setBuiltin] = useState<ChangelogItem[]>([])
  const [kind, setKind] = useState<'changelog' | 'announcement'>('changelog')
  const [ver, setVer] = useState('')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [forceShow, setForceShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [viewTarget, setViewTarget] = useState<ChangelogItem | null>(null)
  const [viewsData, setViewsData] = useState<ChangelogViews | null>(null)
  const [viewsLoading, setViewsLoading] = useState(false)
  const [viewTab, setViewTab] = useState<'viewed' | 'unviewed'>('viewed')
  const [viewQuery, setViewQuery] = useState('')

  const openViews = async (item: ChangelogItem) => {
    setViewTarget(item)
    setViewsData(null)
    setViewTab('viewed')
    setViewQuery('')
    setViewsLoading(true)
    try {
      const r = await extrasApi.admin.changelogViews(item.id)
      setViewsData(r)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载阅读情况失败')
    } finally {
      setViewsLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    extrasApi.admin
      .changelogs()
      .then((r) => {
        if (cancelled) return
        setItems(r.changelogs)
        setBuiltin(r.builtin)
      })
      .catch(() => {
        if (!cancelled) setItems([])
      })
    return () => {
      cancelled = true
    }
  }, [version, reload])

  const publish = async () => {
    if (!title.trim() || !content.trim()) return toast.error('请填写标题和内容')
    if (kind === 'changelog' && !ver.trim()) return toast.error('更新日志需要填写版本号')
    setBusy(true)
    try {
      await extrasApi.admin.createChangelog({
        version: ver.trim() || undefined,
        kind,
        title: title.trim(),
        content: content.trim(),
        force_show: kind === 'announcement' ? true : forceShow,
      })
      toast(kind === 'announcement' ? '已发布全站强制公告' : '已发布新版本更新日志')
      setVer('')
      setTitle('')
      setContent('')
      setForceShow(false)
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '发布失败')
    } finally {
      setBusy(false)
    }
  }

  const toggleActive = async (item: ChangelogItem) => {
    try {
      await extrasApi.admin.updateChangelog(item.id, { active: !item.active })
      toast(item.active ? '已停用' : '已启用')
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '操作失败')
    }
  }

  const remove = async (id: string) => {
    try {
      await extrasApi.admin.deleteChangelog(id)
      toast('已删除')
      setReload((n) => n + 1)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '删除失败')
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>发布更新日志 / 全站公告</CardTitle>
          <CardDescription>
            更新日志会在新版本上线后向每个用户弹窗展示一次（通过浏览器 Cookie 记录）；公告模式会在用户进入时强制弹窗展示。也可由 AI Agent 通过{' '}
            <code className="font-mono text-xs">POST /api/v1/admin/changelogs</code> 直接写入，或在提交代码时维护{' '}
            <code className="font-mono text-xs">worker/changelog-data.ts</code>。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label>类型</Label>
            <div className="grid max-w-sm grid-cols-2 gap-2">
              <Button
                type="button"
                variant={kind === 'changelog' ? 'default' : 'outline'}
                onClick={() => {
                  setKind('changelog')
                  setForceShow(false)
                }}
              >
                <Sparkles />
                版本更新日志
              </Button>
              <Button
                type="button"
                variant={kind === 'announcement' ? 'default' : 'outline'}
                onClick={() => {
                  setKind('announcement')
                  setForceShow(true)
                }}
              >
                <Megaphone />
                全站强制公告
              </Button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="cl-ver">{kind === 'changelog' ? '版本号（必填）' : '公告编号（可选）'}</Label>
              <Input
                id="cl-ver"
                maxLength={60}
                placeholder={kind === 'changelog' ? '例如 v1.5.0 或 2026.11.28' : '留空自动生成日期编号'}
                value={ver}
                onChange={(e) => setVer(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="cl-title">标题</Label>
              <Input
                id="cl-title"
                maxLength={120}
                placeholder={kind === 'announcement' ? '例如：系统维护通知' : '例如：新增补充式格式与问题处理中心'}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="cl-content">内容（支持换行分点）</Label>
            <Textarea
              id="cl-content"
              maxLength={4000}
              className="min-h-28"
              placeholder="- 第一项更新说明&#10;- 第二项更新说明"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>

          <div>
            <Button onClick={publish} disabled={busy}>
              <Plus />
              {busy ? '发布中…' : kind === 'announcement' ? '发布全站公告' : '发布更新日志'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>已发布的日志与公告</CardTitle>
          <CardDescription>动态发布的条目可随时启停或删除；代码内置条目随部署自动生效。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {items === null ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <>
              {items.map((item) => (
                <div key={item.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={item.kind === 'announcement' ? 'default' : 'outline'}>
                      {item.kind === 'announcement' ? '全站公告' : `版本 ${item.version}`}
                    </Badge>
                    {item.force_show ? <Badge variant="destructive">强制展示</Badge> : null}
                    {!item.active ? <Badge variant="secondary">已停用</Badge> : null}
                    <span className="font-medium">{item.title}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {new Date(item.created_at).toLocaleString('zh-CN', { hour12: false })}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">{item.content}</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button size="sm" variant="outline" onClick={() => openViews(item)}>
                      <Eye className="size-3.5" />
                      查看阅读情况
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => toggleActive(item)}>
                      {item.active ? '停用' : '启用'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove(item.id)}>
                      <Trash2 className="size-3.5" />
                      删除
                    </Button>
                  </div>
                </div>
              ))}
              {builtin.map((b) => (
                <div key={b.id} className="flex flex-col gap-1.5 rounded-lg border border-dashed bg-muted/30 p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">代码内置 · {b.version}</Badge>
                    <span className="font-medium">{b.title}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">{b.content}</p>
                </div>
              ))}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!viewTarget} onOpenChange={(o) => !o && setViewTarget(null)}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Eye className="size-4" />
              公告阅读情况：{viewTarget?.title}
            </DialogTitle>
            <DialogDescription>
              查看每个登录用户是否已阅读该条公告或更新日志（按最近阅读时间排序）。
            </DialogDescription>
          </DialogHeader>

          {viewsLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : viewsData ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
                <span>
                  已查看 <strong className="text-emerald-600">{viewsData.viewed_count}</strong> / {viewsData.total_users} 人
                </span>
                <Badge variant="outline">
                  阅读率 {viewsData.total_users > 0 ? Math.round((viewsData.viewed_count / viewsData.total_users) * 100) : 0}%
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant={viewTab === 'viewed' ? 'default' : 'outline'}
                  onClick={() => setViewTab('viewed')}
                >
                  已查看（{viewsData.viewed_count}）
                </Button>
                <Button
                  size="sm"
                  variant={viewTab === 'unviewed' ? 'default' : 'outline'}
                  onClick={() => setViewTab('unviewed')}
                >
                  未查看（{viewsData.unviewed_count}）
                </Button>
                <div className="relative ml-auto min-w-36 flex-1">
                  <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={viewQuery}
                    onChange={(e) => setViewQuery(e.target.value)}
                    placeholder="按用户名筛选…"
                    className="h-8 pl-7 text-xs"
                  />
                </div>
              </div>
              <div className="max-h-72 divide-y overflow-y-auto rounded-lg border">
                {viewTab === 'viewed' ? (
                  (() => {
                    const list = viewsData.viewed_users.filter(
                      (u) => !viewQuery.trim() || u.username.toLowerCase().includes(viewQuery.trim().toLowerCase()),
                    )
                    return list.length === 0 ? (
                      <p className="py-6 text-center text-xs text-muted-foreground">暂无匹配的已查看用户。</p>
                    ) : (
                      list.map((u) => (
                        <div key={u.id} className="flex items-center justify-between px-3 py-2 text-xs">
                          <UserLink username={u.username} avatar={u.avatar_url} size="xs" />
                          <span className="text-muted-foreground">查看于 {timeAgo(u.viewed_at)}</span>
                        </div>
                      ))
                    )
                  })()
                ) : (
                  (() => {
                    const list = viewsData.unviewed_users.filter(
                      (u) => !viewQuery.trim() || u.username.toLowerCase().includes(viewQuery.trim().toLowerCase()),
                    )
                    return list.length === 0 ? (
                      <p className="py-6 text-center text-xs text-muted-foreground">所有用户均已查看！</p>
                    ) : (
                      list.map((u) => (
                        <div key={u.id} className="flex items-center justify-between px-3 py-2 text-xs">
                          <UserLink username={u.username} avatar={u.avatar_url} size="xs" />
                          <Badge variant="secondary">未查看</Badge>
                        </div>
                      ))
                    )
                  })()
                )}
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setViewTarget(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
