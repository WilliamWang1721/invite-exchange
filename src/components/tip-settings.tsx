import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError } from '@/lib/api'
import { communityApi, type Prefs } from '@/lib/community-api'

export function TipSettings() {
  const [prefs, setPrefs] = useState<Prefs | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    communityApi.prefs().then((p) => {
      setPrefs(p)
      setEnabled(p.accept_tips)
      setUrl(p.tip_url ?? '')
    }).catch(() => toast.error('打赏设置加载失败，请刷新后重试'))
  }, [])

  const save = async () => {
    setBusy(true)
    try {
      const p = await communityApi.setPrefs({ accept_tips: enabled, ...(enabled ? { tip_url: url.trim() } : {}) })
      setPrefs(p)
      setUrl(p.tip_url ?? '')
      toast.success(p.accept_tips ? '已开启接受打赏' : '已关闭接受打赏')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '打赏设置保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>接受打赏</CardTitle>
        <CardDescription>开启后，领到你邀请码的人可以直接向你的 LDC 账户打赏；关闭时不显示入口。</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <Label className="self-start">
            <input type="checkbox" checked={enabled} disabled={!prefs || busy} onChange={(e) => setEnabled(e.target.checked)} />
            开启接受打赏
          </Label>
          {enabled ? <div className="flex flex-col gap-2">
            <Label htmlFor="tip-url">我的 LDC 收款链接</Label>
            <Input id="tip-url" type="url" required value={url} disabled={busy} onChange={(e) => setUrl(e.target.value)}
              placeholder="https://credit.linux.do/paying/online?token=…" />
            <p className="text-xs text-muted-foreground">
              在 LDC「集市中心」创建自己的应用和在线收款服务，设置打赏金额后复制链接。请确认收款账户是你自己。
              金额以 LDC 收款页为准，积分不经过本站，本站不确认付款状态。
            </p>
          </div> : null}
          <Button type="submit" className="self-start" disabled={!prefs || busy || (enabled && !url.trim())}>
            {busy ? '保存中…' : '保存打赏设置'}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
