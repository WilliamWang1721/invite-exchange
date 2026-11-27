import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

import { api, ApiError } from '@/lib/api'

// 全站默认的兑换时限：领到码后提醒多少分钟内去兑换。产品可以单独设。
export function RedeemWindowSetting({ version }: { version: number }) {
  const [value, setValue] = useState('')
  const [saved, setSaved] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api.admin
      .settings()
      .then((r) => {
        setSaved(r.settings.redeem_window_minutes)
        setValue(String(r.settings.redeem_window_minutes))
      })
      .catch(() => {})
  }, [version])

  const save = async () => {
    const n = Number(value)
    if (value.trim() === '' || !Number.isInteger(n) || n < 0 || n > 10080) {
      return toast.error('要填 0 到 10080 分钟，0 表示不提醒')
    }
    setBusy(true)
    try {
      const r = await api.admin.saveSettings({ redeem_window_minutes: n })
      setSaved(r.settings.redeem_window_minutes)
      toast(n ? `已保存：领到后提醒 ${n} 分钟内兑换` : '已保存：不提醒兑换时限')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : '没保存成功')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>兑换时限</CardTitle>
        <CardDescription>
          领到码后提醒用户在多长时间内去兑换，领码弹窗和「我的」里都会显示倒计时。只是提醒，不会收回码。产品里没单独设的都用这个。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={10080}
          className="w-28"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="兑换时限（分钟）"
        />
        <span className="text-sm text-muted-foreground">分钟（0 = 不提醒）</span>
        <Button size="sm" onClick={save} disabled={busy || saved === null || String(saved) === value.trim()}>
          保存
        </Button>
      </CardContent>
    </Card>
  )
}
