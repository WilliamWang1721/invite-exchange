import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, loginUrl } from '@/lib/api'
import { feedbackApi, type FeedbackKind } from '@/lib/feedback-api'
import { MAPP } from '@/lib/mapp'

export function FeedbackDialog({ loggedIn, onClose }: { loggedIn: boolean; onClose: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true)
    try {
      await feedbackApi.submit({ kind, title: title.trim(), content: content.trim() })
      toast.success('反馈已提交，谢谢你的帮助！')
      onClose()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '反馈提交失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>问题反馈</DialogTitle>
          <DialogDescription>提交网站错误或功能建议，管理员会在后台查看。请勿填写密码、令牌或邀请码。</DialogDescription>
        </DialogHeader>
        {!loggedIn ? <p className="text-sm text-muted-foreground">{MAPP ? '请登录 LINUX DO 论坛后再提交反馈。' : '请先登录后再提交反馈。'}</p> : (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
            <fieldset disabled={busy} className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">反馈类型</legend>
              <div className="flex gap-4 text-sm">
                <Label><input type="radio" name="feedback-kind" value="bug" checked={kind === 'bug'} onChange={() => setKind('bug')} />错误报告</Label>
                <Label><input type="radio" name="feedback-kind" value="suggestion" checked={kind === 'suggestion'} onChange={() => setKind('suggestion')} />问题建议</Label>
              </div>
            </fieldset>
            <div className="flex flex-col gap-2">
              <Label htmlFor="feedback-title">标题</Label>
              <Input id="feedback-title" required maxLength={100} disabled={busy} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="用一句话描述问题或建议" />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="feedback-content">详细说明</Label>
              <Textarea id="feedback-content" required minLength={10} maxLength={2000} rows={6} disabled={busy} value={content} onChange={(e) => setContent(e.target.value)}
                placeholder={kind === 'bug' ? '在哪个页面、做了什么操作、期望的结果和实际发生的情况（至少 10 个字）' : '你想解决什么问题，希望网站如何改进（至少 10 个字）'} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
              <Button type="submit" disabled={busy || !title.trim() || content.trim().length < 10}>{busy ? '提交中…' : '提交反馈'}</Button>
            </DialogFooter>
          </form>
        )}
        {!loggedIn && !MAPP ? <Button asChild><a href={loginUrl}>用 LINUX DO 登录</a></Button> : null}
      </DialogContent>
    </Dialog>
  )
}
