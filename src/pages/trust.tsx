import { useCallback, useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'

import { ApiError, ldc, loginUrl, parseLdc, timeAgo, timeUntil, type User } from '@/lib/api'
import {
  BREAKDOWN_LABELS,
  levelPerks,
  signed,
  STAKE_STATUS,
  trustApi,
  type MyTrust,
  type ReviewReport,
} from '@/lib/trust-api'
import { goPay, MAPP } from '@/lib/mapp'

const errMsg = (e: unknown, d: string) => (e instanceof ApiError ? e.message : d)

export function TrustPage({ user, version }: { user: User | null; version: number }) {
  const [data, setData] = useState<MyTrust | null>(null)
  const [stakeOpen, setStakeOpen] = useState(false)
  const [amount, setAmount] = useState('50')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    trustApi
      .me()
      .then(setData)
      .catch((e) => toast.error(errMsg(e, '信用信息没加载出来')))
  }, [])

  useEffect(() => {
    if (user) load()
  }, [user, load, version])

  if (!user) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Exchange Trust 信用</CardTitle>
          <CardDescription>登录后能看到自己的信用等级和构成。</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <a href={loginUrl}>用 LINUX DO 登录</a>
          </Button>
        </CardContent>
      </Card>
    )
  }
  if (!data) return <Skeleton className="h-64 w-full" />

  const { trust, effects, levels } = data
  const next = levels.find((l) => l.level === trust.level + 1)
  const r = trust.details.relays

  const stake = async () => {
    const cents = parseLdc(amount)
    if (!cents || cents < 100) return toast.error('信用押金至少 1 LDC，最多两位小数')
    setBusy(true)
    try {
      const res = await trustApi.stake(cents)
      await goPay(res)
      if (MAPP || res.simulated) setBusy(false)
      if (res.simulated) { setStakeOpen(false); load() }
    } catch (e) {
      toast.error(errMsg(e, '没能生成付款链接'))
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Exchange Trust 信用</h1>
        <p className="text-sm text-muted-foreground">
          信用由 LinuxDO 社区等级和你在本站的执行记录算出来：分享的码靠不靠谱、领了接力码有没有及时补上。
        </p>
      </div>

      {!data.enforced ? (
        <Alert>
          <AlertTitle>信用等级暂时只做展示</AlertTitle>
          <AlertDescription>管理员关掉了信用等级的限制和优待，现在所有人都按「普通」对待。</AlertDescription>
        </Alert>
      ) : null}
      {r.overdue > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>有 {r.overdue} 个接力码领了 48 小时还没补</AlertTitle>
          <AlertDescription>
            每个扣 8 分；补上之前信用等级最高只到「普通」，信用押金也先不退。去「分享邀请码」放回你自己的码就好。
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-1">
          <CardHeader>
            <CardDescription>我的信用</CardDescription>
            <CardTitle className="flex items-center gap-3 text-4xl">
              {trust.score}
              <Badge variant={trust.level <= 1 ? 'destructive' : trust.level >= 3 ? 'default' : 'secondary'}>
                <ShieldCheck />
                {trust.name}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            <div className="flex flex-wrap gap-1">
              {levelPerks(effects).map((p) => (
                <Badge key={p} variant="outline">
                  {p}
                </Badge>
              ))}
            </div>
            {next ? (
              <p className="text-muted-foreground">
                再加 {Math.max(0, next.min - trust.score)} 分升到「{next.name}」
                {trust.details.capped ? '（先把超时的接力码补上）' : ''}
              </p>
            ) : (
              <p className="text-muted-foreground">已经是最高等级</p>
            )}
            <p className="text-xs text-muted-foreground">算于 {timeAgo(trust.computed_at)}</p>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>分数构成</CardTitle>
            <CardDescription>几项加起来就是信用分（最低 0，最高 100）。</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableBody>
                {BREAKDOWN_LABELS.filter((b) => b.key !== 'cap' || trust.breakdown.cap !== 0).map((b) => (
                  <TableRow key={b.key}>
                    <TableCell>{b.label}</TableCell>
                    <TableCell className="text-muted-foreground">{detailFor(b.key, data)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{signed(trust.breakdown[b.key])}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>信用押金</CardTitle>
          <CardDescription>
            自愿交，不交也能算信用，不会因此降级。交了按金额加分，{data.stake_period_days} 天后自动原路退回，退回后加分也就没了。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {data.stake_tiers.map((s) => (
              <Badge key={s.cents} variant="outline">
                ≥{ldc(s.cents)} LDC 加 {s.points} 分
              </Badge>
            ))}
          </div>
          <div>
            <Button onClick={() => setStakeOpen(true)} disabled={!data.ldc_configured}>
              交信用押金
            </Button>
            {!data.ldc_configured ? (
              <p className="mt-2 text-sm text-muted-foreground">站点还没接上 LINUX DO Credit，暂时交不了。</p>
            ) : null}
          </div>
          {data.stakes.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>金额</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>退回时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.stakes.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>{ldc(s.amount_cents)} LDC{s.simulated ? '（模拟）' : ''}</TableCell>
                    <TableCell>
                      <Badge variant={s.status === 'refund_failed' || s.status === 'forfeited' ? 'destructive' : 'secondary'}>
                        {STAKE_STATUS[s.status]}
                      </Badge>
                      {s.error ? <div className="mt-1 text-xs text-muted-foreground">{s.error}</div> : null}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {s.status === 'refunded'
                        ? `已退回 ${timeAgo(s.refunded_at)}`
                        : s.status === 'paid' && s.release_at
                          ? s.release_at > Date.now()
                            ? timeUntil(s.release_at)
                            : '等待退回'
                          : '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>各等级的权益和限制</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>等级</TableHead>
                <TableHead>分数</TableHead>
                <TableHead>权益和限制</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {levels.map((l) => (
                <TableRow key={l.level} className={l.level === trust.level ? 'bg-muted/50' : undefined}>
                  <TableCell className="font-medium">
                    {l.name}
                    {l.level === trust.level ? <span className="ml-2 text-xs text-muted-foreground">（你）</span> : null}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {l.min}–{l.max}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{levelPerks(l).join('，')}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="mt-3 text-xs text-muted-foreground">
            怎么加分：分享的码被正常领走每个 +1（最多 +12）；接力码 6 小时内补上 +3、24 小时内 +2、48 小时内 +1（最多 +13）。
            怎么扣分：码被管理员确认是假码每个 -15；码被领取人自己退还每次 -3（最多 -12，只算 90 天内）；接力码超过 48 小时才补 -3，
            48 小时还没补 -8。
          </p>
        </CardContent>
      </Card>

      {effects.can_moderate ? <ModerationCard /> : null}

      <Dialog open={stakeOpen} onOpenChange={setStakeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>交信用押金</DialogTitle>
            <DialogDescription>
              {user.linuxdo_id < 0 ? '测试账号模拟支付，不扣真实 LDC，' : '押金通过 LINUX DO Credit 支付，'}{data.stake_period_days} 天后自动原路退回。期间如果有领了 48
              小时还没补的接力码，要补上后才退。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="stake-amount">金额（LDC）</Label>
            <Input id="stake-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <DialogFooter>
            <Button disabled={busy} onClick={stake}>
              {user.linuxdo_id < 0 ? '模拟付款' : '去付款'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function detailFor(key: string, d: MyTrust) {
  const t = d.trust.details
  switch (key) {
    case 'community':
      return `LinuxDO 信任等级 ${t.trust_level}`
    case 'shares':
      return `${t.good_shares} 个码被领走`
    case 'relays': {
      const r = t.relays
      const parts = [
        r.prompt && `6 小时内 ${r.prompt}`,
        r.ok && `24 小时内 ${r.ok}`,
        r.slow && `48 小时内 ${r.slow}`,
        r.late && `超时补 ${r.late}`,
        r.overdue && `没补 ${r.overdue}`,
        r.pending && `还在补码期 ${r.pending}`,
      ].filter(Boolean)
      return parts.length ? parts.join('，') : '还没领过接力码'
    }
    case 'fakes':
      return t.admin_fakes || t.self_returns ? `确认假码 ${t.admin_fakes}，被退还 ${t.self_returns}` : '没有'
    case 'stake':
      return t.stake_cents ? `生效中 ${ldc(t.stake_cents)} LDC` : '没交'
    case 'adjust':
      return t.adjust_note ?? (d.trust.breakdown.adjust ? '' : '没有')
    default:
      return ''
  }
}

// 协管：信用「优秀」的用户对待处理的无效反馈给意见，最后由管理员决定
function ModerationCard() {
  const [reports, setReports] = useState<ReviewReport[] | null>(null)
  const [voting, setVoting] = useState<{ r: ReviewReport; opinion: 'fake' | 'ok' } | null>(null)
  const [note, setNote] = useState('')

  const load = useCallback(() => {
    trustApi
      .reviews()
      .then((r) => setReports(r.reports))
      .catch(() => setReports([]))
  }, [])
  useEffect(load, [load])

  const submit = async () => {
    if (!voting) return
    try {
      await trustApi.review(voting.r.id, voting.opinion, note)
      toast('已提交意见')
      setVoting(null)
      setNote('')
      load()
    } catch (e) {
      toast.error(errMsg(e, '没提交成功'))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>参与协管</CardTitle>
        <CardDescription>
          你的信用是「优秀」，可以对待处理的无效反馈给意见。码本身和双方的名字不显示；最后由管理员决定。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!reports ? (
          <Skeleton className="h-24 w-full" />
        ) : reports.length === 0 ? (
          <p className="text-sm text-muted-foreground">现在没有需要你看的反馈。</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>产品</TableHead>
                <TableHead>反馈</TableHead>
                <TableHead>意见</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {reports.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    {r.product}
                    <div className="text-xs text-muted-foreground">
                      {timeAgo(r.created_at)}，这个码被领 {r.used} 次、反馈 {r.reports_on_code} 次
                    </div>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal text-muted-foreground">
                    {r.self_return ? '领取人自己退还。' : ''}
                    {r.reason ?? '没写原因'}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    像假码 {r.fake_votes} / 没问题 {r.ok_votes}
                    {r.my_opinion ? <div className="text-xs">我：{r.my_opinion === 'fake' ? '像假码' : '没问题'}</div> : null}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setVoting({ r, opinion: 'fake' })}>
                        像假码
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setVoting({ r, opinion: 'ok' })}>
                        码没问题
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <Dialog open={Boolean(voting)} onOpenChange={(o) => !o && setVoting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{voting?.opinion === 'fake' ? '这个码像假码' : '这个码没问题'}</DialogTitle>
            <DialogDescription>可以写一句理由给管理员参考（选填）。</DialogDescription>
          </DialogHeader>
          <Textarea value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          <DialogFooter>
            <Button onClick={submit}>提交意见</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
