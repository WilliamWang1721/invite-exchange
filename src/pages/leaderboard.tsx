import { useCallback, useEffect, useState } from 'react'
import { Eye, EyeOff, Trophy } from 'lucide-react'
import { toast } from 'sonner'

import { UserAvatar } from '@/components/user-avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { ApiError, loginUrl, type User } from '@/lib/api'
import { communityApi, type Board, type BoardRange } from '@/lib/community-api'

// 贡献排行榜：按分享的码被别人领走的次数排名，只展示自己同意展示的用户。
export function LeaderboardPage({
  user,
  version,
  onPrefsChanged,
}: {
  user: User | null
  version: number
  onPrefsChanged: (show: boolean) => void
}) {
  const [range, setRange] = useState<BoardRange>('all')
  const [board, setBoard] = useState<Board | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    () =>
      communityApi
        .leaderboard(range)
        .then(setBoard)
        .catch(() => toast.error('排行榜没加载出来')),
    [range],
  )

  useEffect(() => {
    load()
  }, [load, version, user?.id])

  const setShow = async (show: boolean) => {
    setBusy(true)
    try {
      await communityApi.setPrefs({ show_on_leaderboard: show })
      onPrefsChanged(show)
      toast(show ? '已在排行榜展示你的用户名和头像' : '已不在排行榜展示你')
      await load()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '没改成功')
    } finally {
      setBusy(false)
    }
  }

  const me = board?.me

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Trophy className="size-6" />
            贡献排行榜
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            按分享的码被别人领走的次数排名。只展示自己同意展示的用户，作废的领取不算。
          </p>
        </div>
        <Tabs value={range} onValueChange={(v) => setRange(v as BoardRange)}>
          <TabsList>
            <TabsTrigger value="all">全部</TabsTrigger>
            <TabsTrigger value="30d">近 30 天</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>我的贡献</CardTitle>
          <CardDescription>
            {!user
              ? '登录后可以看到自己的贡献，并选择是否上榜。'
              : !me
                ? '加载中…'
                : me.show_on_leaderboard
                  ? me.rank
                    ? `你的码被领走 ${me.contributions} 次，排第 ${me.rank} 名。`
                    : `你的码被领走 ${me.contributions} 次${me.contributions ? '，还没进前 50 名' : '，分享的码被领走后就会上榜'}。`
                  : `你的码被领走 ${me.contributions} 次。你选择了不展示，别人在榜上看不到你。`}
          </CardDescription>
          <CardAction>
            {!user ? (
              <Button asChild size="sm">
                <a href={loginUrl}>登录</a>
              </Button>
            ) : me ? (
              me.show_on_leaderboard ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setShow(false)}>
                  <EyeOff />
                  不再展示我
                </Button>
              ) : (
                <Button size="sm" disabled={busy} onClick={() => setShow(true)}>
                  <Eye />
                  展示我的用户名和头像
                </Button>
              )
            ) : null}
          </CardAction>
        </CardHeader>
      </Card>

      <Card>
        <CardContent>
          {!board ? (
            <div className="flex flex-col gap-2">
              {[0, 1, 2].map((n) => (
                <Skeleton key={n} className="h-10 w-full" />
              ))}
            </div>
          ) : board.entries.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {range === '30d' ? '近 30 天' : '目前'}还没有人上榜。分享的码被领走、并选择展示后就会出现在这里。
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">名次</TableHead>
                  <TableHead>用户</TableHead>
                  <TableHead className="text-right">被领走次数</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">码的个数</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {board.entries.map((e) => (
                  <TableRow key={e.username} data-state={user?.username === e.username ? 'selected' : undefined}>
                    <TableCell className="tabular-nums">
                      {e.rank <= 3 ? <Badge variant={e.rank === 1 ? 'default' : 'secondary'}>{e.rank}</Badge> : e.rank}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <UserAvatar
                          username={e.username}
                          avatarUrl={e.avatar_url}
                          isAdmin={Boolean(user?.is_admin)}
                          className="size-7"
                          fallbackClassName=""
                        />
                        <span>{e.username}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{e.contributions}</TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">{e.codes}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
