import { useEffect, useState } from 'react'
import { BellRing } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { armQueueNotice, queueNoticeStatus } from '@/lib/mapp'

/** 微应用里「排到时私信提醒我」：每次许可只发一条私信，最长 30 天 */
export function MappQueueNotice() {
  const [armed, setArmed] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    queueNoticeStatus()
      .then((s) => setArmed(s.armed))
      .catch(() => setArmed(false))
  }, [])

  const arm = async () => {
    setBusy(true)
    try {
      if (await armQueueNotice()) setArmed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
      <BellRing className="size-4 text-muted-foreground" />
      <span className="flex-1 text-muted-foreground">
        {armed ? '已开启：排队轮到你时，论坛会给你发一条私信。' : '排队轮到你时，可以让论坛发私信提醒你。'}
      </span>
      <Button size="sm" variant={armed ? 'outline' : 'default'} disabled={busy || armed === null} onClick={arm}>
        {armed ? '再要一次提醒' : '排到时私信提醒我'}
      </Button>
    </div>
  )
}
