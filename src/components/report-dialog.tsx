import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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

import { api, ApiError, type ReportCategory } from '@/lib/api'

const CATEGORIES: { v: ReportCategory; label: string; hint: string }[] = [
  { v: 'code_invalid', label: '1. 码不可用', hint: '反馈给管理员，由管理员核实并决定此码最终去向。' },
  { v: 'wrong_product', label: '2. 想购买其他的码，但点错了', hint: '提交给管理员记录并核查处理。' },
  { v: 'unwanted', label: '3. 不想要这个码了', hint: '将扣除你的信用分（-5 分）、进入该产品 12 小时冷静期（其他产品不受影响），把码重新放回号池并匿名通知分享者。' },
  { v: 'personal_reason', label: '4. 因个人原因无法兑换', hint: '提交给管理员说明情况，由管理员决策处理。' },
  { v: 'other', label: '5. 其他', hint: '在下方补充具体情况，提交给管理员查看。' },
]

// 领取人报告邀请码问题（5 个分类）
export function ReportDialog({
  claimId,
  product,
  returnable = false,
  onlyReturn = false,
  onClose,
  onDone,
}: {
  claimId: string | null
  product?: string
  /** 还能自己退还（领到 24 小时内，仅在码不可用时可用） */
  returnable?: boolean
  /** 已经报告过了，只剩退还可选 */
  onlyReturn?: boolean
  onClose: () => void
  onDone: () => void
}) {
  const [category, setCategory] = useState<ReportCategory>('code_invalid')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (claimId) {
      setCategory('code_invalid')
      setReason('')
    }
  }, [claimId])

  const selected = CATEGORIES.find((c) => c.v === category) ?? CATEGORIES[0]

  const doReturn = async () => {
    if (!claimId) return
    setBusy(true)
    try {
      const r = await api.returnClaim(claimId, reason)
      toast(r.invalidated ? '已退还，这个码作废了，你可以去广场再领一个' : '已退还，你可以去广场再领一个')
      setReason('')
      onDone()
      onClose()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '没退还成功')
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    if (!claimId) return
    setBusy(true)
    try {
      const r = await api.report(claimId, reason, category)
      if (r.returned_to_pool) {
        toast(`已将码放回号池并匿名通知分享者，扣除 ${r.credit_deducted ?? 5} 信用分，该产品进入 12 小时冷静期`)
      } else {
        toast('已提交问题报告，管理员会在问题处理中核实并决定后续处理')
      }
      setReason('')
      onDone()
      onClose()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '没提交成功')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!claimId} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>报告问题{product ? `：${product}` : ''}</DialogTitle>
          <DialogDescription>
            {onlyReturn
              ? '你已经提交过问题报告；若码确实无法使用，可在 24 小时内直接退还。'
              : '请选择具体问题分类，系统会按分类交由管理员决策或立即处理。'}
          </DialogDescription>
        </DialogHeader>

        {!onlyReturn ? (
          <div className="flex flex-col gap-2">
            <Label>问题分类</Label>
            <div className="flex flex-col gap-1.5">
              {CATEGORIES.map((c) => (
                <Button
                  key={c.v}
                  type="button"
                  size="sm"
                  variant={category === c.v ? 'default' : 'outline'}
                  className="h-auto justify-start px-3 py-2 text-left whitespace-normal"
                  onClick={() => setCategory(c.v)}
                >
                  {c.label}
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{selected.hint}</p>
          </div>
        ) : null}

        {!onlyReturn && category === 'unwanted' ? (
          <Alert variant="destructive">
            <AlertTriangle className="size-4" />
            <AlertTitle>注意：将扣除信用分并把码重新放回号池</AlertTitle>
            <AlertDescription>
              选择「不想要这个码了」会扣除你 5 点信用分，进入该产品 12 小时冷静期（12 小时内无法再领此产品，其他产品不受限制），并将该邀请码重新放回号池、匿名通知分享者。
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-2">
          <Label htmlFor="report-reason">补充说明（可选）</Label>
          <Textarea
            id="report-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              category === 'code_invalid'
                ? '比如：注册时提示邀请码不存在 / 已被用完'
                : '可补充具体原因，方便管理员了解情况'
            }
            maxLength={200}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          {onlyReturn ? (
            <Button onClick={doReturn} disabled={busy}>
              {busy ? '退还中…' : '退还这个码'}
            </Button>
          ) : category === 'unwanted' ? (
            <Button variant="destructive" onClick={submit} disabled={busy}>
              {busy ? '处理中…' : '确认放回号池并扣 5 信用分'}
            </Button>
          ) : (
            <>
              {returnable && category === 'code_invalid' ? (
                <Button variant="outline" onClick={doReturn} disabled={busy}>
                  {busy ? '退还中…' : '直接退还'}
                </Button>
              ) : null}
              <Button onClick={submit} disabled={busy}>
                {busy ? '提交中…' : '提交问题报告'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
