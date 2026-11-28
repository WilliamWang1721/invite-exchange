import { useEffect, useState } from 'react'
import { ArrowLeft, FlaskConical, KeyRound, LogIn } from 'lucide-react'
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

import { api, ApiError, loginUrl } from '@/lib/api'
import { loginWithPasskey, passkeySupported } from '@/lib/passkey'

// 登录弹窗：聚合 LINUX DO、Passkey 和测试账号三种登录方式
export function LoginDialog({
  open,
  onOpenChange,
  testLogin,
  onLoggedIn,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  testLogin: boolean
  onLoggedIn: () => Promise<void>
}) {
  const [mode, setMode] = useState<'choose' | 'test'>('choose')
  const [testPassword, setTestPassword] = useState('')
  const [testBusy, setTestBusy] = useState(false)
  const [passkeyBusy, setPasskeyBusy] = useState(false)

  const hasPasskey = passkeySupported()
  const busy = testBusy || passkeyBusy

  useEffect(() => {
    if (open) {
      setMode('choose')
      setTestPassword('')
    }
  }, [open])

  const loginPasskey = async () => {
    setPasskeyBusy(true)
    try {
      if (await loginWithPasskey()) {
        await onLoggedIn()
        onOpenChange(false)
        toast('已用 Passkey 登录')
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Passkey 登录失败')
    } finally {
      setPasskeyBusy(false)
    }
  }

  const loginAsTest = async () => {
    setTestBusy(true)
    try {
      await api.testLogin(testPassword)
      await onLoggedIn()
      onOpenChange(false)
      setTestPassword('')
      toast('已用测试账号登录')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '登录失败')
    } finally {
      setTestBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent className="sm:max-w-md">
        {mode === 'choose' ? (
          <>
            <DialogHeader>
              <DialogTitle>登录</DialogTitle>
              <DialogDescription>请选择一种登录方式，登录后可领取和分享邀请码。</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2.5">
              <Button
                asChild
                className="h-auto w-full justify-start gap-3 px-4 py-3 text-left whitespace-normal"
              >
                <a href={loginUrl}>
                  <LogIn className="size-4 shrink-0" />
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">使用 LINUX DO 登录</span>
                    <span className="text-xs font-normal opacity-80">使用 LINUX DO 账号授权登录</span>
                  </div>
                </a>
              </Button>
              {hasPasskey ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={loginPasskey}
                  className="h-auto w-full justify-start gap-3 px-4 py-3 text-left whitespace-normal"
                >
                  <KeyRound className="size-4 shrink-0" />
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">{passkeyBusy ? '正在验证 Passkey...' : 'Passkey 登录'}</span>
                    <span className="text-xs font-normal text-muted-foreground">使用本设备的指纹、面容或设备密码登录</span>
                  </div>
                </Button>
              ) : null}
              {testLogin ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setMode('test')}
                  className="h-auto w-full justify-start gap-3 px-4 py-3 text-left whitespace-normal"
                >
                  <FlaskConical className="size-4 shrink-0" />
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">测试账号登录</span>
                    <span className="text-xs font-normal text-muted-foreground">无需 LINUX DO，输入测试密码体验分享和领取</span>
                  </div>
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>用测试账号登录</DialogTitle>
              <DialogDescription>
                测试账号不需要 LinuxDO，是一个普通账号，可以拿来试分享和领取，不能进管理页，也不会收到 LDC。
              </DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                if (testPassword && !testBusy) loginAsTest()
              }}
            >
              <div className="flex flex-col gap-2">
                <Label htmlFor="test-password">测试账号密码</Label>
                <Input
                  id="test-password"
                  type="password"
                  autoFocus
                  autoComplete="current-password"
                  value={testPassword}
                  onChange={(e) => setTestPassword(e.target.value)}
                />
              </div>
              <DialogFooter className="sm:justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={testBusy}
                  onClick={() => setMode('choose')}
                >
                  <ArrowLeft />
                  返回
                </Button>
                <Button type="submit" disabled={testBusy || !testPassword}>
                  {testBusy ? '登录中...' : '登录测试账号'}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
