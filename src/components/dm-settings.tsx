import { useEffect, useState } from 'react'
import { BellRing } from 'lucide-react'
import { toast } from 'sonner'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, timeAgo } from '@/lib/api'
import { dmApi, type DmSettings as Settings } from '@/lib/dm-api'
import { MAPP } from '@/lib/mapp'

/** 「我的 → 私信通知」：总开关 + 各类开关，点一下就保存 */
export function DmSettings() {
  const [s, setS] = useState<Settings | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    dmApi.get().then(setS).catch(() => toast.error('私信通知设置加载失败，请刷新后重试'))
  }, [])

  const save = async (patch: { enabled?: boolean; types?: Record<string, boolean> }) => {
    if (!s) return
    const prev = s
    setS({ ...s, ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }), types: { ...s.types, ...(patch.types ?? {}) } })
    setBusy(true)
    try {
      const r = await dmApi.save(patch)
      setS((cur) => (cur ? { ...cur, enabled: r.enabled, types: r.types, problem: null } : cur))
    } catch (e) {
      setS(prev)
      toast.error(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  if (!s) return <Skeleton className="h-64 w-full" />

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="size-4" />
          论坛私信通知
        </CardTitle>
        <CardDescription>
          {s.ready
            ? `网站的事会由论坛账号 ${s.bot ?? '（发信账号）'} 发 LINUX DO 私信给你，不用再做别的设置。同一时间的几件事会合成一条，排到你了这种急事马上发。`
            : '网站还没连上发私信的论坛账号，暂时收不到私信。可以先把要收的类别选好，连上后就按这里的设置发。'}
        </CardDescription>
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
        <p className="text-xs text-muted-foreground">
          所有通知都在论坛里同一个私信会话「邀请码交换站通知」里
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
