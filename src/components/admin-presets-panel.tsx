import { useEffect, useState } from 'react'
import { MessageSquareQuote, Plus, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError } from '@/lib/api'
import { extrasApi } from '@/lib/extras-api'

/** 管理员快捷回复预设词语/套话设置面板（自动保存，供处理无效反馈与发消息时一键选用） */
export function AdminPresetsPanel({ version }: { version: number }) {
  const [presets, setPresets] = useState<string[] | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    extrasApi.admin
      .replyPresets()
      .then((r) => {
        if (!cancelled) setPresets(r.presets)
      })
      .catch(() => {
        if (!cancelled) setPresets([])
      })
    return () => {
      cancelled = true
    }
  }, [version])

  const persist = async (next: string[], tip: string) => {
    setBusy(true)
    try {
      const r = await extrasApi.admin.saveReplyPresets(next)
      setPresets(r.presets)
      toast(tip)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    const text = draft.trim()
    if (!text || !presets) return
    if (presets.includes(text)) return toast('这条预设套话已经存在')
    setDraft('')
    await persist([...presets, text], '已自动保存新预设套话')
  }

  const remove = async (idx: number) => {
    if (!presets) return
    await persist(
      presets.filter((_, i) => i !== idx),
      '已删除并自动保存',
    )
  }

  const updateItem = (idx: number, val: string) => {
    if (!presets) return
    setPresets(presets.map((item, i) => (i === idx ? val : item)))
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquareQuote className="size-4" />
          快捷回复预设词语 / 套话
        </CardTitle>
        <CardDescription>
          在这里维护常用的回复词语或固定句式套话（最多 30 条，自动存储到数据库）；在「问题处理」中处理无效反馈或给用户发消息时可一键选中填入。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex gap-2">
          <Input
            maxLength={300}
            placeholder="输入新的预设词语或完整回复套话，回车或点击添加自动保存…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void add()
              }
            }}
          />
          <Button onClick={add} disabled={busy || !draft.trim()}>
            <Plus className="size-4" />
            添加并保存
          </Button>
        </div>

        {presets === null ? (
          <Skeleton className="h-28 w-full" />
        ) : presets.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">暂无预设套话，上方添加后将自动保存。</p>
        ) : (
          <div className="flex flex-col gap-2">
            {presets.map((p, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <Input
                  maxLength={300}
                  value={p}
                  onChange={(e) => updateItem(idx, e.target.value)}
                  className="text-sm"
                />
                <Button size="icon" variant="ghost" title="删除" disabled={busy} onClick={() => remove(idx)}>
                  <Trash2 className="size-4 text-muted-foreground" />
                </Button>
              </div>
            ))}
            <div className="pt-1">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => persist(presets, '已保存全部预设套话')}>
                <Save className="size-3.5" />
                保存修改
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
