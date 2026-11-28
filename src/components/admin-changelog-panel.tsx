import { useEffect, useState } from 'react'
import { Megaphone, Plus, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { extrasApi, type ChangelogItem } from '@/lib/extras-api'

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
                  <div className="flex justify-end gap-2">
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
    </div>
  )
}
