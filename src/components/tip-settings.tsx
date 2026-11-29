import { useEffect, useState } from 'react'
import { Coins } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError } from '@/lib/api'
import { communityApi, type Prefs } from '@/lib/community-api'

/** 统一 LDC 收款与打赏设置（在「我的」里配置一次，邀请码直付/打赏与拼车全站共用，无需重复填写） */
export function TipSettings() {
  const [prefs, setPrefs] = useState<Prefs | null>(null)
  const [ldcTarget, setLdcTarget] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    communityApi
      .prefs()
      .then((p) => {
        setPrefs(p)
        setLdcTarget(p.ldc_receive_target ?? p.tip_url ?? '')
        setEnabled(p.accept_tips)
        setUrl(p.tip_url ?? '')
      })
      .catch(() => toast.error('LDC 收款设置加载失败，请刷新后重试'))
  }, [])

  const save = async () => {
    setBusy(true)
    try {
      const p = await communityApi.setPrefs({
        ldc_receive_target: ldcTarget.trim(),
        accept_tips: enabled,
        ...(enabled ? { tip_url: url.trim() } : {}),
      })
      setPrefs(p)
      setLdcTarget(p.ldc_receive_target ?? '')
      setUrl(p.tip_url ?? '')
      toast.success('统一 LDC 收款与打赏设置已保存，邀请码与拼车将自动复用')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '设置保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Coins className="size-4 text-primary" />
          统一 LDC 收款与打赏设置
        </CardTitle>
        <CardDescription>
          在此配置一次您的 LINUX DO Credit 收款信息，发起拼车或分享付费邀请码时系统将自动填入，无需重复填写。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="unified-ldc-target">我的统一 LDC 收款信息（邀请码与拼车共用）</Label>
            <Input
              id="unified-ldc-target"
              value={ldcTarget}
              disabled={!prefs || busy}
              onChange={(e) => setLdcTarget(e.target.value)}
              placeholder="填写您的 LINUX DO Credit 用户名或 https://credit.linux.do/paying/online?token=…"
            />
            <p className="text-xs text-muted-foreground">
              建议填写您在 LDC 集市中心创建的在线收款链接，或直接填写您的 LinuxDO 用户名。
            </p>
          </div>

          <div className="flex flex-col gap-3 border-t pt-3">
            <Label className="flex cursor-pointer items-center gap-2 self-start">
              <input
                type="checkbox"
                checked={enabled}
                disabled={!prefs || busy}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              开启邀请码「接受感谢打赏」
            </Label>
            {enabled ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor="tip-url">打赏专用 LDC 在线收款链接</Label>
                <Input
                  id="tip-url"
                  type="url"
                  required
                  value={url}
                  disabled={busy}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://credit.linux.do/paying/online?token=…"
                />
                <p className="text-xs text-muted-foreground">
                  在 LDC「集市中心」创建自己的在线收款服务后复制链接；积分不经过本站。
                </p>
              </div>
            ) : null}
          </div>

          <Button type="submit" className="self-start" disabled={!prefs || busy || (enabled && !url.trim())}>
            {busy ? '保存中…' : '保存统一收款设置'}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
