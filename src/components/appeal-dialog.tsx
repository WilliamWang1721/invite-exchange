import { useEffect, useRef, useState } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { api, ApiError, DEPOSIT_STATUS, ldc, loginUrl, timeAgo, type Deposit } from '@/lib/api'
import {
  APPEAL_KIND_LABEL,
  APPEAL_STATUS_LABEL,
  appealsApi,
  compressImage,
  type AppealKind,
  type MyAppeal,
} from '@/lib/appeals-api'
import { MAPP } from '@/lib/mapp'

const MAX_IMAGES = 3

/** 申诉：说明情况 + 1–3 张截图，管理员处理后在下面「我的申诉」里看结果。depositId 是从押金列表点进来时预选的押金 */
export function AppealDialog({ loggedIn, depositId, onClose }: { loggedIn: boolean; depositId?: string; onClose: () => void }) {
  const [kind, setKind] = useState<AppealKind>('relay')
  const [deposit, setDeposit] = useState(depositId ?? '')
  const [deposits, setDeposits] = useState<Deposit[]>([])
  const [content, setContent] = useState('')
  const [images, setImages] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [compressing, setCompressing] = useState(false)
  const [mine, setMine] = useState<MyAppeal[] | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const loadMine = () =>
    appealsApi
      .mine()
      .then((r) => setMine(r.appeals))
      .catch(() => setMine([]))

  useEffect(() => {
    if (!loggedIn) return
    void loadMine()
    api
      .myDeposits()
      .then((r) => setDeposits(r.deposits))
      .catch(() => {})
  }, [loggedIn])

  const pick = async (files: FileList | null) => {
    if (!files?.length) return
    const room = MAX_IMAGES - images.length
    if (files.length > room) toast(`最多 ${MAX_IMAGES} 张，多出来的没加上`)
    setCompressing(true)
    try {
      const out: string[] = []
      for (const f of Array.from(files).slice(0, room)) {
        try {
          out.push(await compressImage(f))
        } catch (e) {
          toast.error(e instanceof Error ? e.message : '这张图处理不了')
        }
      }
      setImages((prev) => [...prev, ...out].slice(0, MAX_IMAGES))
    } finally {
      setCompressing(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const submit = async () => {
    setBusy(true)
    try {
      await appealsApi.submit({ kind, ...(deposit ? { deposit_id: deposit } : {}), content: content.trim(), images })
      toast.success('申诉已提交，管理员处理后会在这里和私信里告诉你结果')
      setContent('')
      setImages([])
      setDeposit('')
      await loadMine()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '申诉提交失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  const canSubmit = !busy && !compressing && content.trim().length >= 10 && images.length > 0

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>申诉</DialogTitle>
          <DialogDescription>
            接力接不上、找不到放回邀请码的地方、押金没退等问题，可以附截图申诉。管理员核实后会退回押金或说明原因。截图只用于核实，处理完就删除。
          </DialogDescription>
        </DialogHeader>
        {!loggedIn ? (
          <>
            <p className="text-sm text-muted-foreground">{MAPP ? '请登录 LINUX DO 论坛后再申诉。' : '请先登录后再申诉。'}</p>
            {!MAPP ? (
              <Button asChild>
                <a href={loginUrl}>用 LINUX DO 登录</a>
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                void submit()
              }}
            >
              <div className="flex flex-col gap-2">
                <Label htmlFor="appeal-kind">遇到的问题</Label>
                <select
                  id="appeal-kind"
                  className="h-9 rounded-md border bg-transparent px-3 text-sm"
                  disabled={busy}
                  value={kind}
                  onChange={(e) => setKind(e.target.value as AppealKind)}
                >
                  {(Object.keys(APPEAL_KIND_LABEL) as AppealKind[]).map((k) => (
                    <option key={k} value={k}>
                      {APPEAL_KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="appeal-deposit">相关押金（选填）</Label>
                <select
                  id="appeal-deposit"
                  className="h-9 rounded-md border bg-transparent px-3 text-sm"
                  disabled={busy}
                  value={deposit}
                  onChange={(e) => setDeposit(e.target.value)}
                >
                  <option value="">不关联押金</option>
                  {deposits.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.product} · {ldc(d.amount_cents)} LDC · {DEPOSIT_STATUS[d.status]} · {timeAgo(d.created_at)}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">关联了押金，管理员核实后可以直接原路退回。</p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="appeal-content">情况说明</Label>
                <Textarea
                  id="appeal-content"
                  required
                  minLength={10}
                  maxLength={1000}
                  rows={5}
                  disabled={busy}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="哪个产品、在哪一步出了问题、你做了什么（至少 10 个字）。请勿填写密码或邀请码。"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label>截图（1–{MAX_IMAGES} 张，必填）</Label>
                <div className="flex flex-wrap gap-2">
                  {images.map((src, i) => (
                    <div key={i} className="relative size-20 overflow-hidden rounded-md border">
                      <img src={src} alt={`截图 ${i + 1}`} className="size-full object-cover" />
                      <button
                        type="button"
                        aria-label="去掉这张截图"
                        className="absolute right-0.5 top-0.5 rounded-full bg-background/80 p-0.5"
                        disabled={busy}
                        onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ))}
                  {images.length < MAX_IMAGES ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="size-20 flex-col gap-1 text-xs"
                      disabled={busy || compressing}
                      onClick={() => fileRef.current?.click()}
                    >
                      <ImagePlus />
                      {compressing ? '处理中…' : '添加截图'}
                    </Button>
                  ) : null}
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => void pick(e.target.files)}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                  关闭
                </Button>
                <Button type="submit" disabled={!canSubmit}>
                  {busy ? '提交中…' : '提交申诉'}
                </Button>
              </DialogFooter>
            </form>

            <div className="flex flex-col gap-2 border-t pt-4">
              <h3 className="text-sm font-medium">我的申诉</h3>
              {mine === null ? (
                <p className="text-sm text-muted-foreground">加载中…</p>
              ) : !mine.length ? (
                <p className="text-sm text-muted-foreground">还没有申诉。</p>
              ) : (
                mine.map((a) => (
                  <article key={a.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={a.status === 'open' ? 'secondary' : a.status === 'approved' ? 'outline' : 'destructive'}>
                        {APPEAL_STATUS_LABEL[a.status]}
                      </Badge>
                      <span className="text-muted-foreground">
                        {APPEAL_KIND_LABEL[a.kind]}
                        {a.product ? ` · ${a.product}` : ''} · {timeAgo(a.created_at)}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words">{a.content}</p>
                    {a.status !== 'open' ? (
                      <p className="text-muted-foreground">
                        {a.refunded && a.amount_cents ? `押金 ${ldc(a.amount_cents)} LDC 已原路退回。` : ''}
                        {a.resolution ? `管理员：${a.resolution}` : ''}
                      </p>
                    ) : null}
                  </article>
                ))
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
