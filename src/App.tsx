import { useCallback, useEffect, useState } from 'react'
import { Bot, CircleHelp, Coins, FlaskConical, KeyRound, LogIn, LogOut, MessageSquare, MessageSquarePlus, Search, Sparkles, Ticket } from 'lucide-react'
import { toast } from 'sonner'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Toaster } from '@/components/ui/sonner'

import { api, ApiError, loginUrl, type Limits, type User } from '@/lib/api'
import { SquarePage } from '@/pages/square'
import { SharePage } from '@/pages/share'
import { MinePage } from '@/pages/mine'
import { AdminPage } from '@/pages/admin'
import { TrustPage } from '@/pages/trust'
import { QueueWatcher } from '@/components/queue-watcher'
import { PasskeyDialog } from '@/components/passkey-dialog'
import { ApiTokensDialog } from '@/components/api-tokens-dialog'
import { loginWithPasskey, passkeyApi, passkeySupported } from '@/lib/passkey'
import { LeaderboardPage } from '@/pages/leaderboard'
import { SearchPage } from '@/pages/search'
import { OnboardingDialog } from '@/components/onboarding-dialog'
import { TipDialog } from '@/components/tip-dialog'
import { ChangelogDialog } from '@/components/changelog-dialog'
import { DirectMessageDialog } from '@/components/direct-message-dialog'
import { SiteFeedbackDialog } from '@/components/site-feedback-dialog'
import { openUserProfile, UserProfileDialog } from '@/components/user-profile-dialog'
import { communityApi, type Prefs } from '@/lib/community-api'
import { MAPP, sdk } from '@/lib/mapp'
import { MappQueueNotice } from '@/components/mapp-queue-notice'
import { FeedbackDialog } from '@/components/feedback-dialog'

type Tab = 'square' | 'share' | 'mine' | 'rank' | 'trust' | 'admin' | 'search'
const TABS: Tab[] = ['square', 'share', 'mine', 'rank', 'trust', 'admin', 'search']

const LOGIN_ERRORS: Record<string, string> = {
  state: '登录超时或被打断，请再试一次',
  token: 'LinuxDO 授权失败，请再试一次',
  user: '没拿到 LinuxDO 账号信息，请再试一次',
  blocked: '这个 LinuxDO 账号已被禁言或未激活，不能登录',
}

// LDC 的付款回调可能比浏览器跳回来晚几秒，没付好就再查几次
async function showTipResult(id: string) {
  for (let i = 0; i < 4; i++) {
    const r = await communityApi.tipStatus(id).catch(() => null)
    if (!r) return
    const { tip } = r
    if (tip.status !== 'pending') {
      toast.success(
        tip.target === 'sharer'
          ? `谢谢你的打赏！${ldcText(tip.amount_cents)} LDC 会转给 ${tip.to_username ?? '分享者'}`
          : `谢谢你对本站的支持！收到 ${ldcText(tip.amount_cents)} LDC`,
      )
      return
    }
    await new Promise((res) => setTimeout(res, 2000))
  }
  toast('还没收到这笔打赏的付款确认。如果已经付了，稍后会自动到账')
}

const ldcText = (cents: number) => String(Number((cents / 100).toFixed(2)))

function tabFromHash(): Tab {
  const h = window.location.hash.replace('#', '') as Tab
  return TABS.includes(h) ? h : 'square'
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [limits, setLimits] = useState<Limits | null>(null)
  const [ready, setReady] = useState(false)
  const [tab, setTab] = useState<Tab>(tabFromHash)
  const [version, setVersion] = useState(0)
  const [testLogin, setTestLogin] = useState(false)
  const [testOpen, setTestOpen] = useState(false)
  const [testPassword, setTestPassword] = useState('')
  const [testBusy, setTestBusy] = useState(false)
  const [passkeyOpen, setPasskeyOpen] = useState(false)
  const [tokensOpen, setTokensOpen] = useState(false)
  const [passkeyBusy, setPasskeyBusy] = useState(false)
  const refresh = useCallback(() => setVersion((v) => v + 1), [])
  // 新手引导、排行榜展示设置、打赏
  const [prefs, setPrefs] = useState<Prefs | null>(null)
  const [guideOpen, setGuideOpen] = useState(false)
  const [tipOpen, setTipOpen] = useState(false)
  const [changelogOpen, setChangelogOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  // 从搜索结果点开产品：回广场并把产品名填进广场的筛选框
  const [squareQuery, setSquareQuery] = useState<{ text: string } | null>(null)

  const loadMe = useCallback(
    () =>
      api.me().then((r) => {
        setUser(r.user)
        setLimits(r.limits)
        setTestLogin(r.test_login)
        return r.user
      }),
    [],
  )

  // 登录后读偏好：还没看过引导就弹出来
  const uid = user?.id
  useEffect(() => {
    if (!uid) {
      setPrefs(null)
      return
    }
    communityApi
      .prefs()
      .then((p) => {
        setPrefs(p)
        if (!p.onboarded) setGuideOpen(true)
      })
      .catch(() => {})
  }, [uid])

  const savePrefs = (body: { onboarded?: true; show_on_leaderboard?: boolean }) =>
    communityApi
      .setPrefs(body)
      .then(setPrefs)
      .catch(() => toast.error('设置没保存上，稍后再试'))

  const finishGuide = (show: boolean | null) => {
    setGuideOpen(false)
    if (!user) return
    const changed = show !== null && show !== prefs?.show_on_leaderboard
    if (!prefs?.onboarded || changed) {
      savePrefs({ onboarded: true, ...(show !== null ? { show_on_leaderboard: show } : {}) }).then(() => {
        if (changed) refresh()
      })
    }
  }

  const closeGuide = () => {
    setGuideOpen(false)
    // 中途关掉也算看过，下次不再自动弹；右上角随时可以重看
    if (user && prefs && !prefs.onboarded) savePrefs({ onboarded: true })
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    // 打赏付完从 LINUX DO Credit 跳回来：?tip=单号
    const tipId = params.get('tip')
    loadMe()
      .then((u) => {
        if (tipId && u) showTipResult(tipId)
      })
      .catch((e) => toast.error(MAPP && e instanceof Error && e.message ? e.message : '连不上服务器', MAPP ? { duration: 15000 } : undefined))
      .finally(() => setReady(true))

    const err = params.get('login_error')
    if (err) toast.error(LOGIN_ERRORS[err] ?? '登录失败')
    if (err || tipId) window.history.replaceState(null, '', window.location.pathname + window.location.hash)
    const onHash = () => setTab(tabFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [loadMe])

  const go = (t: string) => {
    setTab(t as Tab)
    try {
      window.history.replaceState(null, '', `#${t}`)
    } catch {
      // 微应用容器里可能不让改地址，标签已经切过去了
    }
  }

  const openProduct = (name: string) => {
    setSquareQuery({ text: name })
    refresh()
    go('square')
  }

  // LINUX DO 微应用：首屏出来后告诉平台；在网页版付完款回来时刷新
  useEffect(() => {
    if (MAPP && ready) sdk().lifecycle.ready().catch(() => {})
  }, [ready])
  useEffect(() => {
    if (!MAPP) return
    const onPaid = () => {
      loadMe().catch(() => {})
      refresh()
    }
    window.addEventListener('mapp:refresh', onPaid)
    return () => window.removeEventListener('mapp:refresh', onPaid)
  }, [loadMe, refresh])

  const loginAsTest = async () => {
    setTestBusy(true)
    try {
      await api.testLogin(testPassword)
      await loadMe()
      setTestOpen(false)
      setTestPassword('')
      refresh()
      toast('已用测试账号登录')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '登录失败')
    } finally {
      setTestBusy(false)
    }
  }

  const loginPasskey = async () => {
    setPasskeyBusy(true)
    try {
      if (await loginWithPasskey()) {
        await loadMe()
        refresh()
        toast('已用 Passkey 登录')
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Passkey 登录失败')
    } finally {
      setPasskeyBusy(false)
    }
  }

  // 用 LinuxDO 登录后、还没绑 Passkey 时，提示一次（每个浏览器每个账号只提示一次）
  useEffect(() => {
    if (MAPP || !user || user.linuxdo_id < 0 || !passkeySupported()) return
    const key = `passkey_nudged_${user.id}`
    try {
      if (localStorage.getItem(key)) return
      localStorage.setItem(key, '1')
    } catch {
      return
    }
    passkeyApi
      .list()
      .then((r) => {
        if (r.passkeys.length) return
        toast('可以绑定 Passkey，下次用指纹或面容直接登录', {
          duration: 10000,
          action: { label: '去绑定', onClick: () => setPasskeyOpen(true) },
        })
      })
      .catch(() => {})
  }, [user])

  const logout = async () => {
    await api.logout().catch(() => {})
    setUser(null)
    refresh()
    toast('已退出登录')
  }

  return (
    <div className="min-h-svh bg-background">
      <Tabs value={tab} onValueChange={go} className="gap-0">
        <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
          <div className="mx-auto flex min-h-14 max-w-5xl flex-wrap items-center gap-x-2 gap-y-2 px-4 py-2 lg:flex-nowrap lg:gap-x-4">
            <a href="#square" onClick={() => go('square')} className="flex shrink-0 items-center gap-2 font-semibold">
              <Ticket className="size-5 shrink-0" />
              <span>邀请码交换</span>
            </a>
            <TabsList className="ml-2 hidden lg:inline-flex">
              <TabsTrigger value="square">广场</TabsTrigger>
              <TabsTrigger value="share">分享邀请码</TabsTrigger>
              <TabsTrigger value="mine">我的</TabsTrigger>
              <TabsTrigger value="rank">排行榜</TabsTrigger>
              <TabsTrigger value="trust">信用</TabsTrigger>
              {user?.is_admin ? <TabsTrigger value="admin">管理</TabsTrigger> : null}
            </TabsList>
            <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
              <Button variant="ghost" size="icon" title="问题反馈" aria-label="问题反馈" onClick={() => setFeedbackOpen(true)}>
                <MessageSquare />
              </Button>
              <Button variant="ghost" size="icon" title="站内搜索" aria-label="站内搜索" onClick={() => go('search')}>
                <Search />
              </Button>
              <Button variant="ghost" size="icon" title="更新日志与公告" aria-label="更新日志与公告" onClick={() => setChangelogOpen(true)}>
                <Sparkles />
              </Button>
              <Button variant="ghost" size="icon" title="使用指南" aria-label="使用指南" onClick={() => setGuideOpen(true)}>
                <CircleHelp />
              </Button>
              {!ready ? null : user ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" aria-label="用户菜单" className="gap-2 px-2">
                      <Avatar className="size-7">
                        {user.avatar_url ? <AvatarImage src={user.avatar_url} alt={user.username} /> : null}
                        <AvatarFallback>{user.username.slice(0, 1).toUpperCase()}</AvatarFallback>
                      </Avatar>
                      <span className="hidden max-w-32 truncate text-sm lg:inline">{user.username}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuLabel className="flex items-center justify-between">
                      <span className="min-w-0 truncate">{user.username}</span>
                      <Badge variant="outline">信任等级 {user.trust_level}</Badge>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => openUserProfile(user.username)}>我的用户详情</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => go('mine')}>我的邀请码</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => go('trust')}>我的信用</DropdownMenuItem>
                    {user.is_admin ? <DropdownMenuItem onSelect={() => go('admin')}>管理员</DropdownMenuItem> : null}
                    {MAPP ? null : (
                      <>
                        <DropdownMenuItem onSelect={() => setPasskeyOpen(true)}>
                          <KeyRound />
                          Passkey 登录
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setTokensOpen(true)}>
                          <Bot />
                          API 令牌
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={logout}>
                          <LogOut />
                          退出登录
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : MAPP ? (
                <span className="text-sm text-muted-foreground">登录论坛后可领取和分享</span>
              ) : (
                <div className="flex items-center gap-2">
                  {testLogin ? (
                    <Button size="sm" variant="ghost" onClick={() => setTestOpen(true)}>
                      <FlaskConical />
                      <span className="hidden sm:inline">测试账号</span>
                    </Button>
                  ) : null}
                  {passkeySupported() ? (
                    <Button size="sm" variant="outline" aria-label="用 Passkey 登录" disabled={passkeyBusy} onClick={loginPasskey}>
                      <KeyRound />
                      <span className="hidden sm:inline">Passkey</span>
                    </Button>
                  ) : null}
                  <Button asChild size="sm">
                    <a href={loginUrl}>
                      <LogIn />
                      <span className="sm:hidden">登录</span>
                      <span className="hidden sm:inline">用 LINUX DO 登录</span>
                    </a>
                  </Button>
                </div>
              )}
            </div>
          </div>
          <div className="mx-auto max-w-5xl px-4 pb-3 lg:hidden">
            <TabsList className="w-full">
              <TabsTrigger value="square">广场</TabsTrigger>
              <TabsTrigger value="share">分享</TabsTrigger>
              <TabsTrigger value="mine">我的</TabsTrigger>
              <TabsTrigger value="rank">排行</TabsTrigger>
              <TabsTrigger value="trust">信用</TabsTrigger>
              {user?.is_admin ? <TabsTrigger value="admin">管理</TabsTrigger> : null}
            </TabsList>
          </div>
        </header>

        <main className="mx-auto w-full min-w-0 max-w-5xl px-4 py-6 sm:py-8">
          {user && user.linuxdo_id < 0 ? <p role="status" className="mb-4 rounded-lg border p-3 text-sm text-muted-foreground">当前为测试账号：付款、退款和打赏均为模拟，不会发生真实 LDC 转账。</p> : null}
          <TabsContent value="square">
            <SquarePage
              user={user}
              limits={limits}
              version={version}
              onChanged={refresh}
              onGoShare={() => go('share')}
              initialQuery={squareQuery}
            />
          </TabsContent>
          <TabsContent value="share">
            <SharePage user={user} limits={limits} version={version} onShared={() => { refresh(); go('mine') }} />
          </TabsContent>
          <TabsContent value="mine">
            {MAPP && user ? <MappQueueNotice /> : null}
            <MinePage user={user} version={version} onChanged={refresh} onOpenProduct={openProduct} />
          </TabsContent>
          <TabsContent value="rank">
            <LeaderboardPage
              user={user}
              version={version}
              onPrefsChanged={(show) => setPrefs((p) => (p ? { ...p, show_on_leaderboard: show } : p))}
            />
          </TabsContent>
          <TabsContent value="trust">
            <TrustPage user={user} version={version} />
          </TabsContent>
          <TabsContent value="search">
            <SearchPage
              user={user}
              onGo={go}
              onOpenProduct={openProduct}
            />
          </TabsContent>
          {user?.is_admin ? (
            <TabsContent value="admin">
              <AdminPage version={version} />
            </TabsContent>
          ) : null}
        </main>
      </Tabs>

      <footer className="mx-auto flex max-w-5xl flex-col gap-3 px-4 pb-10 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <span>码池里的邀请码对所有人隐藏，只有领取人和分享者能看到。码用不了可以在「我的 → 我领到的」里反馈。</span>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <Button
            variant="outline"
            size="sm"
            onClick={() => (user ? setFeedbackOpen(true) : toast('登录后才能提交网站反馈'))}
          >
            <MessageSquarePlus />
            网站反馈
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => (user ? setTipOpen(true) : toast('登录后才能打赏'))}
          >
            <Coins />
            打赏服务商
          </Button>
        </div>
      </footer>
      <TipDialog open={tipOpen} loggedIn={Boolean(user)} testAccount={Boolean(user && user.linuxdo_id < 0)} onClose={() => setTipOpen(false)} />
      {feedbackOpen ? <FeedbackDialog loggedIn={Boolean(user)} onClose={() => setFeedbackOpen(false)} /> : null}
      <OnboardingDialog
        open={guideOpen}
        loggedIn={Boolean(user)}
        showOnBoard={prefs?.show_on_leaderboard ?? false}
        onFinish={finishGuide}
        onClose={closeGuide}
      />
      <Dialog open={testOpen} onOpenChange={setTestOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>用测试账号登录</DialogTitle>
            <DialogDescription>
              测试账号不需要 LinuxDO，是一个普通账号，可以拿来试分享和领取，不能进管理页，也不会收到 LDC。
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (testPassword) loginAsTest()
            }}
          >
            <Label htmlFor="test-password">测试账号密码</Label>
            <Input
              id="test-password"
              type="password"
              autoComplete="current-password"
              value={testPassword}
              onChange={(e) => setTestPassword(e.target.value)}
            />
          </form>
          <DialogFooter>
            <Button disabled={testBusy || !testPassword} onClick={() => loginAsTest()}>
              登录测试账号
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PasskeyDialog open={passkeyOpen} onOpenChange={setPasskeyOpen} />
      <ApiTokensDialog open={tokensOpen} onOpenChange={setTokensOpen} />
      <QueueWatcher user={user} version={version} onServed={refresh} onGoShare={() => go('share')} />
      <UserProfileDialog isAdmin={Boolean(user?.is_admin)} />
      <DirectMessageDialog user={user} version={version} />
      <ChangelogDialog manualOpen={changelogOpen} suppressed={guideOpen} onManualClose={() => setChangelogOpen(false)} />
      <SiteFeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
      <Toaster position="top-center" />
    </div>
  )
}
