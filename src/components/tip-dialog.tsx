import { useEffect, useState } from 'react'
import { Coins } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { ApiError } from '@/lib/api'
import { communityApi, TIP_MAX, TIP_MIN, type TipTarget } from '@/lib/community-api'
import { goPay, MAPP } from '@/lib/mapp'

const QUICK = ['1', '5', '10', '50']

export type TipClaim = { id: string; product: string; sharer_username: string }

// 感谢打赏：领到码以后可以打赏给分享者（贡献者）或服务商（站长）；主页底部只打赏服务商。
// 贡献者使用自己的 LDC 收款链接；服务商使用本站商户。
export function TipDialog({
  open,
  claim,
  loggedIn,
  testAccount = false,
  onClose,
}: {
  open: boolean
  /** 从领到的码打开时传入：可以选打赏给这个码的分享者 */
  claim?: TipClaim | null
  loggedIn: boolean
  testAccount?: boolean
  onClose: () => void
}) {
  const [target, setTarget] = useState<TipTarget>('platform')
  const [amount, setAmount] = useState('5')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setTarget(claim ? 'sharer' : 'platform')
      setAmount('5')
    }
  }, [open, claim])

  const value = Number(amount)
  const invalid =
    !/^\d+(\.\d{1,2})?$/.test(amount.trim())
      ? '金额要是数字，最多两位小数'
      : value < TIP_MIN
        ? `不能少于 ${TIP_MIN} LDC`
        : value > TIP_MAX
          ? `单次最多 ${TIP_MAX} LDC`
          : null

  const submit = async () => {
    if (target === 'platform' && invalid) return
    setBusy(true)
    try {
      const r = await communityApi.tip({
        target,
        claim_id: target === 'sharer' ? claim?.id : undefined,
        amount: target === 'platform' ? amount.trim() : undefined,
      })
      await goPay(r)
      if (MAPP || r.simulated) {
        setBusy(false)
        onClose()
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '没能发起打赏，稍后再试')
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>感谢打赏</DialogTitle>
          <DialogDescription>
            {testAccount ? '测试账号使用模拟打赏，不会向任何人转出真实 LDC。' : target === 'sharer'
              ? `直接打赏给贡献者 ${claim?.sharer_username}，付款在 LINUX DO Credit 完成。`
              : `打赏全凭心意，金额自己填，最少 ${TIP_MIN} LDC。付款在 LINUX DO Credit 完成，付完会回到这里。`}
          </DialogDescription>
        </DialogHeader>

        {!loggedIn ? (
          <p className="text-sm text-muted-foreground">登录后才能打赏。</p>
        ) : (
          <div className="flex flex-col gap-4">
            {claim ? (
              <div className="flex flex-col gap-2">
                <Label>打赏给谁</Label>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={target === 'sharer' ? 'default' : 'outline'}
                    onClick={() => setTarget('sharer')}
                    className="h-auto flex-col items-start gap-0.5 py-2 text-left whitespace-normal"
                  >
                    <span>贡献者 {claim.sharer_username}</span>
                    <span className="text-xs font-normal opacity-70">分享了这个 {claim.product} 邀请码</span>
                  </Button>
                  <Button
                    type="button"
                    variant={target === 'platform' ? 'default' : 'outline'}
                    onClick={() => setTarget('platform')}
                    className="h-auto flex-col items-start gap-0.5 py-2 text-left whitespace-normal"
                  >
                    <span>服务商</span>
                    <span className="text-xs font-normal opacity-70">支持本站的运营和开发</span>
                  </Button>
                </div>
              </div>
            ) : null}

            {target === 'platform' ? <div className="flex flex-col gap-2">
              <Label htmlFor="tip-amount">金额（LDC）</Label>
              <Input
                id="tip-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={Boolean(invalid)}
              />
              <div className="flex flex-wrap gap-2">
                {QUICK.map((q) => (
                  <Button
                    key={q}
                    type="button"
                    size="sm"
                    variant={amount === q ? 'secondary' : 'outline'}
                    onClick={() => setAmount(q)}
                  >
                    {q} LDC
                  </Button>
                ))}
              </div>
              {invalid ? <p className="text-sm text-destructive">{invalid}</p> : null}
            </div> : null}

            <p className="text-xs text-muted-foreground">
              {testAccount ? '仅体验打赏流程，不创建真实收款单，也不会向贡献者转账。' : target === 'sharer'
                ? `积分直接进入 ${claim?.sharer_username} 的 LDC 收款账户，不经过本站。金额以对方收款页为准，本站无法确认付款状态。`
                : '这笔 LDC 直接付给本站作者，用来维持服务器和继续开发。'}
            </p>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            算了
          </Button>
          {loggedIn ? (
            <Button onClick={submit} disabled={busy || (target === 'platform' && Boolean(invalid))}>
              <Coins />
              {busy ? '正在处理…' : testAccount ? '模拟打赏' : target === 'sharer' ? '去 LDC 打赏贡献者' : `去付 ${invalid ? '' : `${amount.trim()} `}LDC`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
