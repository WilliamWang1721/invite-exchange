import { useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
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
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { extrasApi } from '@/lib/extras-api'

const CATEGORIES = [
  { v: 'bug', label: '问题反馈' },
  { v: 'suggestion', label: '功能建议' },
  { v: 'general', label: '其他反馈' },
]

/** 网站反馈弹窗：提交后进入管理员「问题处理」中心 */
export function SiteFeedbackDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [category, setCategory] = useState('bug')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!content.trim()) return
    setBusy(true)
    try {
      await extrasApi.submitFeedback({ category, content: content.trim() })
      toast('已提交网站反馈，管理员会在问题处理中查看')
      setContent('')
      onClose()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '提交失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquarePlus className="size-4" />
            网站反馈
          </DialogTitle>
          <DialogDescription>遇到使用问题或有改进建议？提交后会直接进入管理员的问题处理队列。</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label>反馈类型</Label>
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <Button
                  key={c.v}
                  type="button"
                  size="sm"
                  variant={category === c.v ? 'default' : 'outline'}
                  onClick={() => setCategory(c.v)}
                >
                  {c.label}
                </Button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="site-feedback-content">具体内容</Label>
            <Textarea
              id="site-feedback-content"
              maxLength={1000}
              placeholder="请描述你遇到的问题、页面或建议…"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={submit} disabled={busy || !content.trim()}>
            {busy ? '提交中…' : '提交反馈'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
