// 管理后台「信用」：开关、用户信用列表和调整、信用押金、协管意见
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { UserLink } from '@/components/user-profile-dialog'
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

import { ApiError, ldc, timeAgo, timeUntil } from '@/lib/api'
import { LoadMore } from '@/components/load-more'
import { usePaged } from '@/lib/use-paged'
import {
  BREAKDOWN_LABELS,
  levelPerks,
  signed,
  STAKE_STATUS,
  trustApi,
  type AdminReview,
  type AdminStake,
  type AdminTrustUser,
  type Stake,
  type StakeStatus,
  type TrustLevelInfo,
  type TrustReport,
} from '@/lib/trust-api'

const errMsg = (e: unknown, d: string) => (e instanceof ApiError ? e.message : d)

function Who({ name, avatar }: { name: string; avatar: string | null }) {
  return <UserLink username={name} avatar={avatar} size="sm" />
}

function Empty({ text }: { text: string }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{text}</p>
}

function Pick<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([v, label]) => (
        <Button key={v} size="sm" variant={v === value ? 'default' : 'outline'} onClick={() => onChange(v)}>
          {label}
        </Button>
      ))}
    </div>
  )
}

export function TrustAdminPanel({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [enforce, setEnforce] = useState<boolean | null>(null)
  const [levels, setLevels] = useState<TrustLevelInfo[]>([])

  useEffect(() => {
    trustApi.admin
      .settings()
      .then((r) => {
        setEnforce(r.enforce)
        setLevels(r.levels)
      })
      .catch(() => setEnforce(null))
  }, [version])

  const toggle = async () => {
    try {
      const r = await trustApi.admin.setEnforce(!enforce)
      setEnforce(r.enforce)
      toast(r.enforce ? '信用等级已生效' : '信用等级已改成只展示')
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '没改成'))
    }
  }

  const recompute = async () => {
    try {
      const r = await trustApi.admin.recompute()
      toast(r.left ? `重新算了 ${r.recomputed} 人，还剩 ${r.left} 人，再点一次` : `重新算了 ${r.recomputed} 人`)
      onChanged()
    } catch (e) {
      toast.error(errMsg(e, '没算成'))
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Exchange Trust 信用</CardTitle>
          <CardDescription>
            信用分 = LinuxDO 社区等级 + 执行信用（分享和补码记录）+ 信用押金 + 你的手动调整。算法写在 worker/trust.ts 开头。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            {enforce === null ? (
              <Skeleton className="h-9 w-40" />
            ) : (
              <>
                <Badge variant={enforce ? 'default' : 'secondary'}>{enforce ? '等级生效中' : '只展示，不生效'}</Badge>
                <Button variant="outline" onClick={toggle}>
                  {enforce ? '改成只展示' : '让等级生效'}
                </Button>
              </>
            )}
            <Button variant="outline" onClick={recompute}>
              重新算所有人
            </Button>
          </div>
          {levels.length ? (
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
                  <TableRow key={l.level}>
                    <TableCell className="font-medium">{l.name}</TableCell>
                    <TableCell className="tabular-nums">
                      {l.min}–{l.max}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{levelPerks(l).join('，')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>

      <UsersCard version={version} levels={levels} />
      <StakesCard version={version} />
      <ReviewsCard version={version} />
    </div>
  )
}

function UsersCard({ version, levels }: { version: number; levels: TrustLevelInfo[] }) {
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'low' | 'high'>('low')
  const [open, setOpen] = useState<AdminTrustUser | null>(null)

  const list = usePaged<AdminTrustUser>(
    (page) => trustApi.admin.users(query, sort, page).then((r) => ({ items: r.users, has_more: r.has_more })),
    `${query}\n${sort}`,
    version,
  )
  const users = list.items

  const levelName = (l: number | null) => (l === null ? '—' : (levels[l]?.name ?? String(l)))

  return (
    <Card>
      <CardHeader>
        <CardTitle>用户信用</CardTitle>
        <CardDescription>点一行看分数构成，也可以手动加减分。列表里的分数是最近一次计算的结果。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(q.trim())
            }}
          >
            <Input placeholder="搜用户名" value={q} onChange={(e) => setQ(e.target.value)} className="w-48" />
            <Button type="submit" variant="outline">
              搜索
            </Button>
          </form>
          <Pick
            value={sort}
            options={[
              ['low', '分低的在前'],
              ['high', '分高的在前'],
            ]}
            onChange={setSort}
          />
        </div>
        {!users ? (
          <Skeleton className="h-32 w-full" />
        ) : users.length === 0 ? (
          <Empty text="没有找到用户" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户</TableHead>
                <TableHead>信用分</TableHead>
                <TableHead>等级</TableHead>
                <TableHead>LinuxDO 等级</TableHead>
                <TableHead>信用押金</TableHead>
                <TableHead>手动调整</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id} className="cursor-pointer" onClick={() => setOpen(u)}>
                  <TableCell>
                    <Who name={u.username} avatar={u.avatar_url} />
                  </TableCell>
                  <TableCell className="tabular-nums">{u.xt_score ?? '还没算'}</TableCell>
                  <TableCell>
                    <Badge variant={u.xt_level !== null && u.xt_level <= 1 ? 'destructive' : 'secondary'}>{levelName(u.xt_level)}</Badge>
                  </TableCell>
                  <TableCell>{u.trust_level}</TableCell>
                  <TableCell>{u.stake_cents ? `${ldc(u.stake_cents)} LDC` : '—'}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {u.xt_adjust ? signed(u.xt_adjust) : '—'}
                    {u.xt_note ? <div className="max-w-48 truncate text-xs">{u.xt_note}</div> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {users ? <LoadMore shown={users.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>
      {open ? (
        <UserDialog
          user={open}
          onClose={() => setOpen(null)}
          // 调分只影响这张表，原地刷新这张表就够了
          onSaved={list.reload}
        />
      ) : null}
    </Card>
  )
}

function UserDialog({ user, onClose, onSaved }: { user: AdminTrustUser; onClose: () => void; onSaved: () => void }) {
  const [trust, setTrust] = useState<TrustReport | null>(null)
  const [stakes, setStakes] = useState<Stake[]>([])
  const [adjust, setAdjust] = useState(String(user.xt_adjust ?? 0))
  const [note, setNote] = useState(user.xt_note ?? '')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    trustApi.admin
      .user(user.id)
      .then((r) => {
        setTrust(r.trust)
        setStakes(r.stakes)
      })
      .catch((e) => toast.error(errMsg(e, '没加载出来')))
  }, [user.id])

  const save = async () => {
    const n = Number(adjust)
    if (!Number.isInteger(n) || n < -100 || n > 100) return toast.error('调整分要是 -100 到 100 的整数')
    setBusy(true)
    try {
      const r = await trustApi.admin.adjust(user.id, n, note.trim())
      setTrust(r.trust)
      toast(`已保存，现在 ${r.trust.score} 分「${r.trust.name}」`)
      onSaved()
    } catch (e) {
      toast.error(errMsg(e, '没保存成功'))
    } finally {
      setBusy(false)
    }
  }

  const r = trust?.details.relays
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{user.username} 的信用</DialogTitle>
          <DialogDescription>
            {trust ? `${trust.score} 分，「${trust.name}」` : '正在重新计算…'}
            {trust?.details.capped ? '。有超时没补的接力码，等级最高到「普通」' : ''}
          </DialogDescription>
        </DialogHeader>
        {!trust ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <>
            <Table>
              <TableBody>
                {BREAKDOWN_LABELS.filter((b) => b.key !== 'cap' || trust.breakdown.cap !== 0).map((b) => (
                  <TableRow key={b.key}>
                    <TableCell>{b.label}</TableCell>
                    <TableCell className="text-right tabular-nums">{signed(trust.breakdown[b.key])}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-xs text-muted-foreground">
              LinuxDO 等级 {trust.details.trust_level}；被领走的码 {trust.details.good_shares} 个；确认假码{' '}
              {trust.details.admin_fakes} 个；被退还 {trust.details.self_returns} 次；接力补码：6 小时内 {r?.prompt}、24
              小时内 {r?.ok}、48 小时内 {r?.slow}、超时补 {r?.late}、没补 {r?.overdue}、补码期内 {r?.pending}。
            </p>
            {stakes.length ? (
              <p className="text-xs text-muted-foreground">
                信用押金：
                {stakes.map((s) => `${ldc(s.amount_cents)} LDC ${STAKE_STATUS[s.status]}`).join('，')}
              </p>
            ) : null}
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
          <div className="flex flex-col gap-2">
            <Label htmlFor="xt-adjust">手动调整</Label>
            <Input id="xt-adjust" inputMode="numeric" value={adjust} onChange={(e) => setAdjust(e.target.value)} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="xt-note">备注（用户能看到）</Label>
            <Input id="xt-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button disabled={busy} onClick={save}>
            保存调整
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function StakesCard({ version }: { version: number }) {
  const [status, setStatus] = useState<'all' | StakeStatus>('all')
  const [confirm, setConfirm] = useState<{ s: AdminStake; kind: 'refund' | 'forfeit' | 'close' } | null>(null)

  const list = usePaged<AdminStake>(
    (page) => trustApi.admin.stakes(status, page).then((r) => ({ items: r.stakes, has_more: r.has_more })),
    status,
    version,
  )
  const stakes = list.items
  const load = list.reload

  const run = async () => {
    try {
      const r = await trustApi.admin.run()
      toast(`到期退回 ${r.refunded} 笔，失败 ${r.failed} 笔，因超时没补码暂缓 ${r.held} 笔`)
      load()
    } catch (e) {
      toast.error(errMsg(e, '没跑成'))
    }
  }

  const act = async () => {
    if (!confirm) return
    try {
      if (confirm.kind === 'refund') await trustApi.admin.refundStake(confirm.s.id)
      else if (confirm.kind === 'close') await trustApi.admin.closeStake(confirm.s.id)
      else await trustApi.admin.forfeitStake(confirm.s.id)
      toast(confirm.kind === 'refund' ? '已退回' : confirm.kind === 'close' ? '已关闭此订单，系统不再尝试' : '已没收')
      setConfirm(null)
      load()
    } catch (e) {
      toast.error(errMsg(e, '没成功'))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>信用押金</CardTitle>
        <CardDescription>
          用户自愿交，5 天后定时任务自动原路退回；有超时没补的接力码时先暂缓。也可以在这里手动提前退回或没收。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Pick
            value={status}
            options={[
              ['all', '全部'],
              ['paid', '生效中'],
              ['refund_failed', '退回失败'],
              ['refunded', '已退回'],
              ['forfeited', '已没收'],
              ['pending', '待付款'],
            ]}
            onChange={setStatus}
          />
          <Button variant="outline" onClick={run}>
            现在处理到期押金
          </Button>
        </div>
        {!stakes ? (
          <Skeleton className="h-24 w-full" />
        ) : stakes.length === 0 ? (
          <Empty text="没有信用押金" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户</TableHead>
                <TableHead>金额</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>到期</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {stakes.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    <Who name={s.username} avatar={s.avatar_url} />
                  </TableCell>
                  <TableCell>{ldc(s.amount_cents)} LDC</TableCell>
                  <TableCell>
                    <Badge variant={s.closed_at ? 'secondary' : s.status === 'refund_failed' ? 'destructive' : 'secondary'}>
                      {s.closed_at ? '已关闭（不再尝试）' : STAKE_STATUS[s.status]}
                    </Badge>
                    {s.error ? <div className="mt-1 max-w-56 whitespace-normal text-xs text-muted-foreground">{s.error}</div> : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {s.status === 'refunded'
                      ? `退于 ${timeAgo(s.refunded_at)}`
                      : s.release_at
                        ? s.release_at > Date.now()
                          ? timeUntil(s.release_at)
                          : '已到期'
                        : '—'}
                  </TableCell>
                  <TableCell className="text-right">
                    {!s.closed_at && (s.status === 'paid' || s.status === 'refund_failed' || s.status === 'refunding') ? (
                      <div className="flex justify-end gap-2">
                        {s.status === 'paid' || s.status === 'refund_failed' ? (
                          <>
                            <Button size="sm" variant="outline" onClick={() => setConfirm({ s, kind: 'refund' })}>
                              退回
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setConfirm({ s, kind: 'forfeit' })}>
                              没收
                            </Button>
                          </>
                        ) : null}
                        {s.status === 'refund_failed' || s.status === 'refunding' ? (
                          <Button
                            size="sm"
                            variant={s.error && /(不存在|已完成)/.test(s.error) ? 'destructive' : 'ghost'}
                            onClick={() => setConfirm({ s, kind: 'close' })}
                          >
                            关闭此订单
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {stakes ? <LoadMore shown={stakes.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>
      <Dialog open={Boolean(confirm)} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm?.kind === 'refund' ? '退回' : confirm?.kind === 'close' ? '关闭此订单：' : '没收'} {confirm?.s.username} 的 {ldc(confirm?.s.amount_cents)} LDC？
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === 'refund'
                ? '会通过 LINUX DO Credit 原路退给用户，退了就收不回。'
                : confirm?.kind === 'close'
                  ? '关闭后系统将不再尝试向 LDC 发起退款或重试，适用于 LDC 已提示“订单不存在或者已完成”的场景。'
                  : '押金不再退给用户，信用押金加分也随之取消。这一步不能撤销。'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant={confirm?.kind === 'forfeit' || confirm?.kind === 'close' ? 'destructive' : 'default'} onClick={act}>
              {confirm?.kind === 'refund' ? '确认退回' : confirm?.kind === 'close' ? '确认关闭此订单' : '确认没收'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function ReviewsCard({ version }: { version: number }) {
  const list = usePaged<AdminReview>(
    (page) => trustApi.admin.reviews(page).then((r) => ({ items: r.reviews, has_more: r.has_more })),
    '',
    version,
  )
  const reviews = list.items

  return (
    <Card>
      <CardHeader>
        <CardTitle>协管意见</CardTitle>
        <CardDescription>信用「优秀」的用户对无效反馈给的意见，处理反馈时可以参考。</CardDescription>
      </CardHeader>
      <CardContent>
        {!reviews ? (
          <Skeleton className="h-24 w-full" />
        ) : reviews.length === 0 ? (
          <Empty text="还没有协管意见" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>协管</TableHead>
                <TableHead>反馈</TableHead>
                <TableHead>意见</TableHead>
                <TableHead>反馈状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reviews.map((r) => (
                <TableRow key={`${r.report_id}-${r.username}`}>
                  <TableCell>
                    <Who name={r.username} avatar={r.avatar_url} />
                    <div className="text-xs text-muted-foreground">{timeAgo(r.created_at)}</div>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal text-muted-foreground">
                    {r.product}：{r.reason ?? '没写原因'}
                  </TableCell>
                  <TableCell>
                    <Badge variant={r.opinion === 'fake' ? 'destructive' : 'secondary'}>{r.opinion === 'fake' ? '像假码' : '码没问题'}</Badge>
                    {r.note ? <div className="mt-1 max-w-56 whitespace-normal text-xs text-muted-foreground">{r.note}</div> : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {r.report_status === 'open' ? '待处理' : r.report_status === 'confirmed' ? '已确认无效' : '已驳回'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {reviews ? <LoadMore shown={reviews.length} hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} /> : null}
      </CardContent>
    </Card>
  )
}
