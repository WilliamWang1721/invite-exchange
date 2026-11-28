import { useEffect, useState } from 'react'
import { BellRing } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, timeAgo, timeUntil } from '@/lib/api'
import { dmApi, type DmChannel, type DmSettings as Settings } from '@/lib/dm-api'
import { armNotice, MAPP } from '@/lib/mapp'

const CHANNELS: { key: DmChannel; label: string; hint: string }[] = [
  { key: 'auto', label: '自动（推荐）', hint: '先用通知号发，发不了再用微应用通知' },
  { key: 'mapp', label: '优先用微应用通知', hint: '有微应用通知次数时先用它，用完了用通知号' },
  { key: 'forum', label: '只用通知号', hint: '不用微应用通知次数' },
]

type Patch = { enabled?: boolean; types?: Record<string, boolean>; channel?: DmChannel }

/** 「我的 → 私信通知」：总开关、各类开关、发送方式、微应用通知次数，点一下就保存 */
export function DmSettings() {
  const [s, setS] = useState<Settings | null>(null)
  const [busy, setBusy] = useState(false)
  const [arming, setArming] = useState(false)

  useEffect(() => {
    dmApi.get().then(setS).catch(() => toast.error('私信通知设置加载失败，请刷新后重试'))
  }, [])

  const save = async (patch: Patch) => {
    if (!s) return
    const prev = s
    setS({
      ...s,
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(patch.channel === undefined ? {} : { channel: patch.channel }),
      types: { ...s.types, ...(patch.types ?? {}) },
    })
    setBusy(true)
    try {
      const r = await dmApi.save(patch)
      setS((cur) => (cur ? { ...cur, enabled: r.enabled, types: r.types, channel: r.channel, problem: null } : cur))
    } catch (e) {
      setS(prev)
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  // 必须在点击里直接调用平台接口，所以不先等别的请求
  const addMapp = async () => {
    setArming(true)
    try {
      const n = await armNotice()
      if (n !== null) {
        toast.success(`加好了，现在有 ${n} 次微应用通知`)
        setS((cur) => (cur ? { ...cur, mapp_permits: n, ready: true } : cur))
      }
    } finally {
      setArming(false)
    }
  }

  if (!s) return <Skeleton className="h-64 w-full" />

  const desc = s.forum_ready
    ? `网站的事会由通知号 ${s.bot ?? ''} 发 LINUX DO 私信给你，不用再做别的设置。同一时间的几件事会合成一条，排到你了这种急事马上发。`
    : s.mapp_permits > 0
      ? `网站还没连上通知号，先用你的微应用通知次数发（还剩 ${s.mapp_permits} 次）。`
      : '网站还没连上通知号，暂时收不到私信。可以先把要收的类别选好，连上后就按这里的设置发。'

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="size-4" />
          论坛私信通知
        </CardTitle>
        <CardDescription>{desc}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {s.problem ? <p className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{s.problem}</p> : null}
        <Label className="self-start text-base">
          <input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked })} />
          用论坛私信通知我
        </Label>
        <div className={`grid gap-3 sm:grid-cols-2 ${s.enabled ? '' : 'opacity-50'}`}>
          {s.categories.map((c) => (
            <Label key={c.key} className="items-start font-normal">
              <input
                type="checkbox"
                className="mt-1"
                checked={s.types[c.key] !== false}
                disabled={busy || !s.enabled}
                onChange={(e) => void save({ types: { [c.key]: e.target.checked } })}
              />
              <span className="flex flex-col">
                <span>{c.label}</span>
                {c.hint ? <span className="text-xs text-muted-foreground">{c.hint}</span> : null}
              </span>
            </Label>
          ))}
        </div>

        <div className={`flex flex-col gap-3 rounded-lg border p-3 ${s.enabled ? '' : 'opacity-50'}`}>
          <div className="text-sm font-medium">微应用通知</div>
          <p className="text-xs text-muted-foreground">
            除了通知号，也可以用这个应用自己的论坛通知。论坛规定每次都要你点一下同意，一次只能发一条、30 天内有效，所以先存几次备用；有好几件事时会合成一条，只用掉一次。
          </p>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>
              还剩 <strong>{s.mapp_permits}</strong> 次
              {s.mapp_permits > 0 && s.mapp_until ? <span className="text-xs text-muted-foreground">（最晚的 {timeUntil(s.mapp_until)}后过期）</span> : null}
            </span>
            {MAPP ? (
              <Button size="sm" variant={s.mapp_permits ? 'outline' : 'default'} disabled={arming || !s.enabled || s.mapp_permits >= 10} onClick={addMapp}>
                {arming ? '等你在弹窗里同意…' : '加一次'}
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">在论坛里打开「邀请码交换」微应用，到这里点「加一次」</span>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <div className="text-xs text-muted-foreground">发送方式</div>
            {CHANNELS.map((c) => (
              <Label key={c.key} className="items-start font-normal">
                <input
                  type="radio"
                  name="dm-channel"
                  className="mt-1"
                  checked={s.channel === c.key}
                  disabled={busy || !s.enabled}
                  onChange={() => void save({ channel: c.key })}
                />
                <span className="flex flex-col">
                  <span>{c.label}</span>
                  <span className="text-xs text-muted-foreground">{c.hint}</span>
                </span>
              </Label>
            ))}
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          通知号发的都在论坛里同一个私信会话「邀请码交换站通知」里
          {s.last_sent_at ? `，上次发送是 ${timeAgo(s.last_sent_at)}` : ''}
          {s.topic_url && !MAPP ? (
            <>
              ，
              <a className="underline" href={s.topic_url} target="_blank" rel="noreferrer">
                打开会话
              </a>
            </>
          ) : null}
          。收不到的话，确认你在论坛设置里允许别人给你发私信。
        </p>
      </CardContent>
    </Card>
  )
}
