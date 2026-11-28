import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

function left(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(sec).padStart(2, '0')
  if (h >= 24) return `${Math.floor(h / 24)} 天 ${h % 24} 小时`
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

// 每秒刷新一次当前时间；过了截止时间就停。
function useNow(by: number | null) {
  const [t, setT] = useState(() => Date.now())
  useEffect(() => {
    if (by === null) return
    const id = setInterval(() => {
      const n = Date.now()
      setT(n)
      if (n >= by) clearInterval(id)
    }, 1000)
    return () => clearInterval(id)
  }, [by])
  return t
}

export function CodeExpiry({ at }: { at: number | null | undefined }) {
  const now = useNow(at ?? null)
  if (at == null) return null
  return <span className={`text-xs ${now >= at ? 'text-destructive' : 'text-muted-foreground'}`}>
    {now >= at ? '邀请码已过期' : '邀请码有效至'} · <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString('zh-CN', { hour12: false })}</time>
  </span>
}

// 领到码后的兑换时限提醒。只是提醒，到点不会收回码。
// variant="alert" 用在领码弹窗里（醒目），"inline" 用在列表里（一行小字，过时一天后不再显示）。
export function RedeemCountdown({ by, variant = 'inline' }: { by: number | null; variant?: 'alert' | 'inline' }) {
  const now = useNow(by)
  if (by === null) return null
  if (variant === 'inline' && now - by > 24 * 60 * 60 * 1000) return null
  const rest = by - now
  const over = rest <= 0
  const at = new Date(by).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

  if (variant === 'alert') {
    return (
      <Alert variant={over ? 'destructive' : 'default'}>
        <Clock />
        <AlertTitle className="tabular-nums">{over ? '已超过建议兑换时间' : `请在 ${left(rest)} 内完成兑换`}</AlertTitle>
        <AlertDescription>
          {over
            ? '码可能已经被别人用掉或过期了。用不了的话，可以退还或反馈。'
            : `建议 ${at} 前用这个码注册或兑换。拖得越久，码越可能失效；用不了记得及时退还或反馈。`}
        </AlertDescription>
      </Alert>
    )
  }
  return (
    <span className={`inline-flex items-center gap-1 text-xs tabular-nums ${over ? 'text-muted-foreground' : 'text-foreground'}`}>
      <Clock className="size-3" />
      {over ? `已过建议兑换时间（${at}）` : `${left(rest)} 内兑换`}
    </span>
  )
}
