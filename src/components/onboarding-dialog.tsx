import { useEffect, useState, type ReactNode } from 'react'
import { Check, Coins, Gift, Heart, Repeat, ShieldCheck, Share2, Ticket, Trophy, UserRound } from 'lucide-react'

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

type Step = { icon: ReactNode; title: string; intro: string; points: { icon: ReactNode; text: string }[] }

// 讲到押金、排队、信用这些规则时写得通用：具体数额和细节以各产品卡片和管理员设置为准。
const STEPS: Step[] = [
  {
    icon: <Ticket />,
    title: '欢迎来到 DO Exchange',
    intro: '这里把大家手里多余的产品邀请码集中起来，送给需要的人。用 LINUX DO 账号登录就能用。',
    points: [
      { icon: <Gift />, text: '有多余的码，放进来分享给别人。' },
      { icon: <Ticket />, text: '缺哪个产品的码，到广场领一个。' },
      { icon: <ShieldCheck />, text: '码池里的码对所有人隐藏，只有领到的人和分享者本人能看到。' },
    ],
  },
  {
    icon: <Ticket />,
    title: '广场：领码',
    intro: '广场列出所有产品和还剩多少码。看中哪个点「领取」，码会马上显示给你。',
    points: [
      { icon: <Check />, text: '每人每个产品只能领一个，24 小时内领取的总数也有上限。' },
      { icon: <ShieldCheck />, text: '有的产品要求 LinuxDO 信任等级达到一定级别才能领，卡片上会写明。' },
      { icon: <UserRound />, text: '领到的码随时可以在「我的 → 我领到的」里找回。码用不了可以在那里反馈，短时间内还能自己退还。' },
    ],
  },
  {
    icon: <Share2 />,
    title: '分享：放码',
    intro: '在「分享邀请码」里选产品，把码贴进去就行，一次可以放多个。',
    points: [
      { icon: <Check />, text: '码的格式会按产品要求检查，重复的码、领过的码不能再放。' },
    { icon: <Heart />, text: '你能看到谁领了你的码，对方可以点感谢；你在「我的」开启接受打赏并填写 LDC 收款链接后，也能直接打赏你。' },
      { icon: <Coins />, text: '站点开启 LDC 奖励时，你分享的码被领走、过了观察期没人反馈无效，会收到 LDC。' },
    ],
  },
  {
    icon: <Repeat />,
    title: '接力、押金和排队',
    intro: '有些产品的码领一个、自己注册后又能生成新码，这类产品会标成「接力」：领了要把自己的码放回来，让链条传下去。',
    points: [
      { icon: <Coins />, text: '接力产品可能要先付一笔 LDC 押金，按要求放回自己的码并被别人领走后，押金原路退回。' },
      { icon: <Repeat />, text: '码暂时被领完时，可以排队等下一个放回的码；排到了网页会提醒你，记得及时领取、兑换。' },
      { icon: <Check />, text: '每个产品的押金、排队方式和兑换时限可能不同，以产品卡片上的说明为准。' },
    ],
  },
  {
    icon: <ShieldCheck />,
    title: '守信用',
    intro: '这个站靠大家互相信任运转。你的分享和接力表现会被记录下来，用来衡量信用。',
    points: [
      { icon: <Check />, text: '只分享能用的真码，领到接力码后按时把自己的码放回来。' },
      { icon: <ShieldCheck />, text: '信用好的用户能享受更多便利；分享假码、领了不放回会被限制分享和领取。' },
      { icon: <Heart />, text: '领到好用的码，顺手点个感谢，分享者会看到。' },
    ],
  },
  {
    icon: <ShieldCheck />,
    title: '拼车信用与双向评价',
    intro: 'DO Exchange 支持独立拼车池、协议区块链存证以及车主与成员双向互评。',
    points: [
      { icon: <ShieldCheck />, text: '发车与上车前均须同意产品标准协议，车主修改的条款会以 Diff 高亮提示并受防篡改重签锁保护。' },
      { icon: <Heart />, text: '拼车结束后车主与成员可互相评价，评分与评语会直接体现在个人主页信息与信用等级中。' },
      { icon: <Coins />, text: '请理性上车，发车前退车需支付平台违约金及车主协商违约金；低信用车主需缴纳 LDC 履约保证金。' },
    ],
  },
  {
    icon: <Trophy />,
    title: '感谢打赏和贡献排行榜',
    intro: '最后两个小功能，都是自愿的。',
    points: [
      { icon: <Coins />, text: '贡献者开启接受打赏后，领到码的人可以去 TA 的 LDC 收款页直接打赏。打赏服务商的金额自己填，最少 1 LDC，页面底部也有入口。' },
      { icon: <Trophy />, text: '排行榜按分享的码被领走的次数排名。只有你同意了，才会展示你的用户名和头像。' },
    ],
  },
]

/**
 * 首次登录的引导。看完（或关掉）后记下来不再自动弹出，右上角的「?」可以随时重看。
 * 最后一页让登录用户选择是否在贡献排行榜展示自己。
 */
export function OnboardingDialog({
  open,
  loggedIn,
  showOnBoard,
  onFinish,
  onClose,
}: {
  open: boolean
  loggedIn: boolean
  /** 当前是否在排行榜展示 */
  showOnBoard: boolean
  /** 走完最后一页：show 是用户在最后一页的选择（没登录时是 null） */
  onFinish: (show: boolean | null) => void
  /** 中途关掉 */
  onClose: () => void
}) {
  const [i, setI] = useState(0)
  const [show, setShow] = useState(showOnBoard)

  useEffect(() => {
    if (open) {
      setI(0)
      setShow(showOnBoard)
    }
  }, [open, showOnBoard])

  const step = STEPS[i]
  const last = i === STEPS.length - 1

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2 text-muted-foreground [&_svg]:size-5">
            {step.icon}
            <Badge variant="outline">
              {i + 1} / {STEPS.length}
            </Badge>
          </div>
          <DialogTitle>{step.title}</DialogTitle>
          <DialogDescription>{step.intro}</DialogDescription>
        </DialogHeader>

        <ul className="flex flex-col gap-3">
          {step.points.map((p) => (
            <li key={p.text} className="flex gap-3 text-sm">
              <span className="mt-0.5 text-muted-foreground [&_svg]:size-4">{p.icon}</span>
              <span>{p.text}</span>
            </li>
          ))}
        </ul>

        {last && loggedIn ? (
          <div className="flex flex-col gap-2 rounded-md border p-3">
            <p className="text-sm font-medium">在贡献排行榜展示我的用户名和头像吗？</p>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={show ? 'default' : 'outline'} onClick={() => setShow(true)}>
                {show ? <Check /> : null}
                展示我
              </Button>
              <Button type="button" variant={!show ? 'default' : 'outline'} onClick={() => setShow(false)}>
                {!show ? <Check /> : null}
                不展示
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">随时可以在「排行榜」页改。不展示时，别人看不到你上榜。</p>
          </div>
        ) : null}

        <div className="flex justify-center gap-1.5" aria-hidden>
          {STEPS.map((s, n) => (
            <span key={s.title} className={`h-1.5 w-6 rounded-full ${n === i ? 'bg-foreground' : 'bg-muted'}`} />
          ))}
        </div>

        <DialogFooter>
          {i > 0 ? (
            <Button variant="ghost" onClick={() => setI(i - 1)}>
              上一步
            </Button>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              跳过
            </Button>
          )}
          {last ? (
            <Button onClick={() => onFinish(loggedIn ? show : null)}>开始使用</Button>
          ) : (
            <Button onClick={() => setI(i + 1)}>下一步</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
