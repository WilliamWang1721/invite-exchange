import { useEffect, useState } from 'react'
import { CarFront, Coins, FileDiff, ShieldAlert, Shuffle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

const GUIDE_KEY = 'do_exchange_carpool_guide_v1'

const STEPS = [
  {
    icon: <Shuffle className="size-5 text-primary" />,
    title: '第 1 步：选车与隐私保护',
    intro: '在拼车广场挑好产品（比如 Gemini Ultra），有两种上车方式：',
    bullets: [
      '随机匹配：点一下「随机匹配车次」，系统优先帮你挑信用高的好车。',
      '高信用自选：信用分达到产品要求后，可以直接在列表里自己挑车。',
      '隐私保护：正式上车前只看车主头像和信用等级；上车后自动对接车主的 LinuxDO 账号，看不到其他成员，禁止站外联系方式。',
    ],
  },
  {
    icon: <FileDiff className="size-5 text-primary" />,
    title: '第 2 步：协议与区块链存证',
    intro: '发车和上车前都必须同意协议，防止事后扯皮：',
    bullets: [
      '车主如果改了平台标准协议，新增内容会标绿、删减内容会标红，一眼看清差异。',
      '已有人上车后如果车主改协议，必须全车重新点同意才能发车，防偷梁换柱。',
      '发车后协议和周期自动写入区块链存证（详情页默认折叠，随时可点开验链）。',
    ],
  },
  {
    icon: <Coins className="size-5 text-primary" />,
    title: '第 3 步：LDC 付款与人民币口令红包',
    intro: '广场里把「LINUX DO LDC 专区」和「人民币专区」严格分开：',
    bullets: [
      '统一收款：在「我的」里填一次统一 LDC 收款信息，邀请码和拼车都能直接用，支持按周分批付款并由系统自动核验。',
      '支付宝口令红包（人民币）：完全脱离平台监管，请务必反复核对！此类车次强制先经车主审查同意，口令全程加密保存，车主确认收到后自动销毁密文。',
    ],
  },
  {
    icon: <ShieldAlert className="size-5 text-primary" />,
    title: '第 4 步：履约验收、互评与一键纠纷 PDF',
    intro: '发车后的整个周期都有保障机制：',
    bullets: [
      '验收与互评：收到权益后点「确认可用」，车主和成员可以互相打星评价，直接体现到个人主页和信用等级里。',
      '到期提醒：订阅到期前 3 天，系统会自动发站内消息提醒续车或下车。',
      '发现纠纷：遇到翻车或违约，点底部「发现纠纷」立刻上报管理员，同时自动下载含区块链校验结果的完整 PDF 证据，方便交给社区管理员 NEO 审查。',
    ],
  },
] as const

export function CarpoolOnboardingDialog({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [step, setStep] = useState(0)

  useEffect(() => {
    if (open) setStep(0)
  }, [open])

  const cur = STEPS[step]
  const isLast = step === STEPS.length - 1

  const finish = () => {
    try {
      localStorage.setItem(GUIDE_KEY, '1')
    } catch {}
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && finish()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center justify-between pr-6">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
              <CarFront className="size-4" />
              DO Exchange 拼车玩法引导
            </span>
            <span className="text-xs text-muted-foreground">
              {step + 1} / {STEPS.length}
            </span>
          </div>
          <DialogTitle className="flex items-center gap-2 pt-1 text-lg">
            {cur.icon}
            {cur.title}
          </DialogTitle>
          <DialogDescription>{cur.intro}</DialogDescription>
        </DialogHeader>

        <ul className="flex flex-col gap-2.5 rounded-lg border bg-muted/25 p-3.5 text-sm leading-relaxed">
          {cur.bullets.map((b, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
              <span>{b}</span>
            </li>
          ))}
        </ul>

        <div className="flex justify-center gap-1.5">
          {STEPS.map((s, idx) => (
            <button
              key={s.title}
              type="button"
              aria-label={`跳到第 ${idx + 1} 步`}
              onClick={() => setStep(idx)}
              className={`h-1.5 rounded-full transition-all ${idx === step ? 'w-6 bg-primary' : 'w-2 bg-muted-foreground/30'}`}
            />
          ))}
        </div>

        <DialogFooter className="flex flex-row items-center justify-between gap-2 sm:justify-between">
          <Button variant="ghost" size="sm" onClick={finish}>
            跳过引导
          </Button>
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <Button variant="outline" size="sm" onClick={() => setStep((s) => s - 1)}>
                上一步
              </Button>
            ) : null}
            {isLast ? (
              <Button size="sm" onClick={finish}>
                我知道了，开始拼车
              </Button>
            ) : (
              <Button size="sm" onClick={() => setStep((s) => s + 1)}>
                下一步
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function shouldAutoOpenCarpoolGuide(): boolean {
  try {
    return !localStorage.getItem(GUIDE_KEY)
  } catch {
    return false
  }
}
