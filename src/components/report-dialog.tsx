import { useEffect, useState } from 'react'
import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, HelpCircle } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

import { api, ApiError, type ReportCategory } from '@/lib/api'
import { faqApi, type FaqItem } from '@/lib/faq-api'

const CATEGORIES: { v: ReportCategory; label: string; hint: string }[] = [
  { v: 'code_invalid', label: '1. 码不可用', hint: '反馈给管理员，由管理员核实并决定此码最终去向。' },
  { v: 'wrong_product', label: '2. 想购买其他的码，但点错了', hint: '提交给管理员记录并核查处理。' },
  { v: 'unwanted', label: '3. 不想要这个码了', hint: '将扣除你的信用分（-5 分）、进入该产品 12 小时冷静期（其他产品不受影响），把码重新放回号池并匿名通知分享者。' },
  { v: 'personal_reason', label: '4. 因个人原因无法兑换', hint: '提交给管理员说明情况，由管理员决策处理。' },
  { v: 'other', label: '5. 其他', hint: '在下方补充具体情况，提交给管理员查看。' },
]

// 领取人报告邀请码问题（5 个分类 + 本产品与全站疑难解答 QA）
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
  const [view, setView] = useState<'report' | 'faq'>('report')
  const [faqTab, setFaqTab] = useState<'product' | 'site'>('product')
  const [productFaqs, setProductFaqs] = useState<FaqItem[]>([])
  const [siteFaqs, setSiteFaqs] = useState<FaqItem[]>([])
  const [faqLoading, setFaqLoading] = useState(false)
  const [openFaqId, setOpenFaqId] = useState<string | null>(null)

  const [category, setCategory] = useState<ReportCategory>('code_invalid')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (claimId) {
      setView('report')
      setCategory('code_invalid')
      setReason('')
      setFaqLoading(true)
      faqApi
        .list(product)
        .then((r) => {
          setProductFaqs(r.product_faqs)
          setSiteFaqs(r.site_faqs)
          setFaqTab(r.product_faqs.length > 0 ? 'product' : 'site')
          setOpenFaqId(r.product_faqs[0]?.id ?? r.site_faqs[0]?.id ?? null)
        })
        .catch(() => {
          setProductFaqs([])
          setSiteFaqs([])
        })
        .finally(() => setFaqLoading(false))
    }
  }, [claimId, product])

  const selected = CATEGORIES.find((c) => c.v === category) ?? CATEGORIES[0]
  const totalFaqs = productFaqs.length + siteFaqs.length
  const activeFaqs = faqTab === 'product' ? productFaqs : siteFaqs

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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>报告问题{product ? `：${product}` : ''}</DialogTitle>
          <DialogDescription>
            {onlyReturn
              ? '你已经提交过问题报告；若码确实无法使用，可在 24 小时内直接退还。'
              : '提交问题前，可先查看「疑难解答」排查常见兑换问题；若仍无法解决再提交报告。'}
          </DialogDescription>
        </DialogHeader>

        {/* 顶部双模式切换：提交报告 / 疑难解答 QA */}
        <div className="flex items-center gap-2 border-b pb-2.5">
          <Button
            type="button"
            size="sm"
            variant={view === 'report' ? 'default' : 'outline'}
            onClick={() => setView('report')}
          >
            提交问题报告
          </Button>
          <Button
            type="button"
            size="sm"
            variant={view === 'faq' ? 'default' : 'outline'}
            onClick={() => setView('faq')}
            className="gap-1.5"
          >
            <HelpCircle className="size-3.5" />
            疑难解答（QA）
            {totalFaqs > 0 ? (
              <Badge variant={view === 'faq' ? 'secondary' : 'outline'} className="h-4 px-1.5 text-[10px]">
                {totalFaqs}
              </Badge>
            ) : null}
          </Button>
        </div>

        {view === 'faq' ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={faqTab === 'product' ? 'secondary' : 'ghost'}
                onClick={() => setFaqTab('product')}
              >
                <BookOpen className="mr-1 size-3.5" />
                {product ? `${product} 疑难解答` : '本产品疑难解答'}（{productFaqs.length}）
              </Button>
              <Button
                type="button"
                size="sm"
                variant={faqTab === 'site' ? 'secondary' : 'ghost'}
                onClick={() => setFaqTab('site')}
              >
                全站通用 QA（{siteFaqs.length}）
              </Button>
            </div>

            {faqLoading ? (
              <p className="py-4 text-center text-xs text-muted-foreground">正在加载疑难解答…</p>
            ) : activeFaqs.length === 0 ? (
              <div className="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">
                {faqTab === 'product'
                  ? `管理员暂未录入「${product || '本产品'}」的专属 QA，可切换查看全站通用 QA 或直接提交问题报告。`
                  : '管理员暂未录入全站通用 QA。'}
              </div>
            ) : (
              <div className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
                {activeFaqs.map((item) => {
                  const isOpen = openFaqId === item.id
                  return (
                    <div key={item.id} className="rounded-lg border bg-muted/20">
                      <button
                        type="button"
                        onClick={() => setOpenFaqId(isOpen ? null : item.id)}
                        className="flex w-full items-start justify-between gap-2 px-3 py-2.5 text-left text-sm font-medium hover:bg-muted/40"
                      >
                        <span>Q：{item.question}</span>
                        {isOpen ? (
                          <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                      {isOpen ? (
                        <div className="border-t bg-background px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                          A：{item.answer}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}

            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                关闭
              </Button>
              <Button onClick={() => setView('report')}>仍未解决，去提交问题报告</Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            {totalFaqs > 0 ? (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                <span className="text-muted-foreground">
                  已为你匹配到 {productFaqs.length} 条本产品 QA 与 {siteFaqs.length} 条全站通用 QA
                </span>
                <Button type="button" size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => setView('faq')}>
                  查看疑难解答
                </Button>
              </div>
            ) : null}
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
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
