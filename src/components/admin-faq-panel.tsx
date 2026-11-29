import { useCallback, useEffect, useState } from 'react'
import { HelpCircle, Pencil, Plus, Trash2 } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { faqApi, type FaqItem } from '@/lib/faq-api'

export function AdminFaqPanel({ version }: { version: number }) {
  const [faqs, setFaqs] = useState<FaqItem[]>([])
  const [products, setProducts] = useState<{ key: string; name: string }[]>([])
  const [filterScope, setFilterScope] = useState<string>('all')
  const [editing, setEditing] = useState<FaqItem | 'new' | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await faqApi.admin.list()
      setFaqs(r.faqs)
      setProducts(r.products)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '加载疑难解答列表失败')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load, version])

  const remove = async (id: string) => {
    setBusy(true)
    try {
      await faqApi.admin.remove(id)
      toast.success('已删除该条疑难解答')
      await load()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  const visibleFaqs = faqs.filter((f) => {
    if (filterScope === 'all') return true
    if (filterScope === 'site') return !f.product_key
    return f.product_key === filterScope
  })

  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <HelpCircle className="size-4" />
            邀请码疑难解答（Q&A）管理
          </CardTitle>
          <CardDescription>
            在邀请码「报告问题」界面向用户展示本产品专属 Q&A 以及全站通用 Q&A，帮助用户自助排查常见兑换问题。
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus className="size-4" />
          新增 Q&A
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs text-muted-foreground">按范围筛选：</Label>
          <select
            className="h-8 rounded-md border bg-background px-2.5 text-xs"
            value={filterScope}
            onChange={(e) => setFilterScope(e.target.value)}
          >
            <option value="all">全部（{faqs.length}）</option>
            <option value="site">全站通用 QA（{faqs.filter((f) => !f.product_key).length}）</option>
            {products.map((p) => (
              <option key={p.key} value={p.key}>
                产品：{p.name}
              </option>
            ))}
          </select>
        </div>

        {visibleFaqs.length === 0 ? (
          <p className="text-sm text-muted-foreground">当前筛选下还没有录入疑难解答，点击右上角「新增 Q&A」添加。</p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {visibleFaqs.map((item) => (
              <div key={item.id} className="flex flex-col gap-1.5 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={item.product_key ? 'secondary' : 'default'}>
                      {item.product_key ? `产品：${item.product_name || item.product_key}` : '全站通用 QA'}
                    </Badge>
                    {!item.active ? <Badge variant="outline">已停用</Badge> : null}
                    <span className="text-xs text-muted-foreground">排序 {item.sort_order}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
                      <Pencil className="size-3.5" />
                      编辑
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove(item.id)} disabled={busy}>
                      <Trash2 className="size-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>
                <div className="text-sm font-medium">Q：{item.question}</div>
                <div className="text-xs whitespace-pre-wrap text-muted-foreground">A：{item.answer}</div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <FaqEditorDialog
        target={editing}
        products={products}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          load()
        }}
      />
    </Card>
  )
}

function FaqEditorDialog({
  target,
  products,
  onClose,
  onSaved,
}: {
  target: FaqItem | 'new' | null
  products: { key: string; name: string }[]
  onClose: () => void
  onSaved: () => void
}) {
  const [productKey, setProductKey] = useState('')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [sortOrder, setSortOrder] = useState('0')
  const [active, setActive] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!target) return
    if (target === 'new') {
      setProductKey('')
      setQuestion('')
      setAnswer('')
      setSortOrder('0')
      setActive(true)
    } else {
      setProductKey(target.product_key ?? '')
      setQuestion(target.question)
      setAnswer(target.answer)
      setSortOrder(String(target.sort_order ?? 0))
      setActive(Boolean(target.active))
    }
  }, [target])

  const save = async () => {
    if (!question.trim() || !answer.trim()) return toast.error('问题和解答都不能为空')
    setBusy(true)
    try {
      const matched = products.find((p) => p.key === productKey)
      const payload = {
        product_key: productKey || null,
        product_name: matched?.name ?? (productKey || null),
        question: question.trim(),
        answer: answer.trim(),
        sort_order: Number(sortOrder) || 0,
        active,
      }
      if (target === 'new') {
        await faqApi.admin.create(payload)
        toast.success('已新增疑难解答')
      } else if (target) {
        await faqApi.admin.update(target.id, payload)
        toast.success('已保存疑难解答')
      }
      onSaved()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{target === 'new' ? '新增疑难解答 Q&A' : '编辑疑难解答 Q&A'}</DialogTitle>
          <DialogDescription>可设置为全站通用 QA，或绑定到某个具体邀请码产品。</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label>适用范围</Label>
              <select
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={productKey}
                onChange={(e) => setProductKey(e.target.value)}
              >
                <option value="">全站通用 QA（所有报告问题界面可见）</option>
                {products.map((p) => (
                  <option key={p.key} value={p.key}>
                    专属产品：{p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>排序权重</Label>
              <Input type="number" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>问题（Q）</Label>
            <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="例如：提示邀请码地区不支持怎么办？" />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>解答（A）</Label>
            <Textarea
              rows={5}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="填写详细的排查与解决步骤"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="size-4" />
            <span>启用展示</span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
