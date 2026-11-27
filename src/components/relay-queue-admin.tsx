import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  api,
  ApiError,
  timeAgo,
  type PaymentHealth,
  type RelayAlert,
  type RelayQueueProduct,
  type RelayQueueSettings,
} from '@/lib/api'

const ALERT_KIND: Record<string, string> = {
  chain_broken: '断链',
  chains_dead: '链全断',
  refund_failed: '退款失败',
  refund_stuck: '退款中断',
  ldc_notify_rejected: '付款回调被拒',
  ldc_notify_missed: '付款回调漏了',
  ldc_amount_mismatch: '实收金额不符',
  ldc_lookup_failed: '查单失败',
}

// 这些告警系统会自己处理（恢复、自动退款、自动重试），管理员看看就行；其余的要人看
const AUTO_TEXT = /不用处理/

const SETTING_FIELDS: { key: keyof RelayQueueSettings; label: string; unit: string; hint: string }[] = [
  { key: 'queue_offer_minutes', label: '排到后领取时限', unit: '分钟', hint: '排到的人要在这段时间内点「领取」，超时码转给下一位' },
  { key: 'queue_redeem_extra_minutes', label: '排队兑换多给', unit: '分钟', hint: '排队领到的码，兑换时限比普通领取多给这么久' },
  { key: 'relay_return_hours', label: '放回码时限', unit: '小时', hint: '领了接力码超过这么久没放回自己的码，算这条链断了' },
  {
    key: 'dead_chain_refund_minutes',
    label: '链全断自动退款',
    unit: '分钟',
    hint: '一个产品的接力链全断了，这么久没恢复就把没用上的押金全部退回并通知本人（0 = 马上退）',
  },
  { key: 'idle_deposit_refund_hours', label: '没用上的押金自动退', unit: '小时', hint: '付了押金不在排队、也没领码，超过这么久自动退回并通知本人' },
]

const errMsg = (e: unknown, d: string) => (e instanceof ApiError ? e.message : d)

/** 管理页「接力押金」里的排队设置：每个产品的即时 / 排队比例、排队时限、断链告警 */
export function RelayQueuePanel({ version }: { version: number }) {
  const [settings, setSettings] = useState<RelayQueueSettings | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [products, setProducts] = useState<RelayQueueProduct[] | null>(null)
  const [ratios, setRatios] = useState<Record<string, { i: string; q: string }>>({})
  const [alerts, setAlerts] = useState<RelayAlert[]>([])
  const [payment, setPayment] = useState<PaymentHealth | null>(null)
  const [handled, setHandled] = useState<RelayAlert[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.admin
      .relayQueue()
      .then((r) => {
        setSettings(r.settings)
        setForm(Object.fromEntries(Object.entries(r.settings).map(([k, v]) => [k, String(v)])))
        setProducts(r.products)
        setRatios(Object.fromEntries(r.products.map((p) => [p.key, { i: String(p.instant_weight), q: String(p.queue_weight) }])))
        setAlerts(r.alerts)
        setPayment(r.payment ?? null)
        setHandled(r.handled ?? [])
      })
      .catch(() => setProducts([]))
  }, [])

  useEffect(() => {
    load()
  }, [load, version])

  const saveSettings = async () => {
    setBusy(true)
    try {
      const body = Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, Number(form[f.key])]))
      const r = await api.admin.saveRelayQueueSettings(body)
      setSettings(r.settings)
      toast('排队设置已保存')
    } catch (e) {
      toast.error(errMsg(e, '没保存成功'))
    } finally {
      setBusy(false)
    }
  }

  const saveRatio = async (p: RelayQueueProduct) => {
    const r = ratios[p.key]
    try {
      const res = await api.admin.setQueueRatio(p.key, Number(r.i), Number(r.q))
      toast(
        res.lanes.queue > 0
          ? `${p.name}：现在 ${res.lanes.instant} 条即时、${res.lanes.queue} 条排队`
          : `${p.name}：现在不开排队（${res.lanes.chains} 条链）`,
      )
      load()
    } catch (e) {
      toast.error(errMsg(e, '没保存成功'))
    }
  }

  const resolve = async (a: RelayAlert) => {
    try {
      await api.admin.resolveRelayAlert(a.id)
      setAlerts((cur) => cur.filter((x) => x.id !== a.id))
    } catch (e) {
      toast.error(errMsg(e, '操作失败'))
    }
  }

  const runNow = async () => {
    try {
      const r = await api.admin.runRelayQueue()
      toast(
        `超时转下一位 ${r.expired} 个，新判定断链 ${r.broken} 条，留给排队 ${r.offered} 个，` +
          `链全断自动退 ${r.dead_refunded ?? 0} 笔，没用上的押金自动退 ${r.idle_refunded ?? 0} 笔`,
      )
      load()
    } catch (e) {
      toast.error(errMsg(e, '没跑成'))
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {payment ? (
        <p className="text-sm text-muted-foreground">
          付款回调：最近一次收到 {payment.last_notify_at ? timeAgo(payment.last_notify_at) : '还没有'}
          {payment.last_reject_at ? `，最近一次被拒 ${timeAgo(payment.last_reject_at)}` : '，没有被拒过'}
          。最近 1 小时待付款的单 {payment.pending_1h} 张；系统每 10 分钟主动向 LDC 查单，付了的会补记。
        </p>
      ) : null}
      {alerts.length ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              接力告警 <Badge variant="destructive">{alerts.length}</Badge>
            </CardTitle>
            <CardDescription>
              写着「不用处理」的系统会自己恢复、自动退款或自动重试，看看就行；其余的需要你处理。情况恢复后会自动消掉，也可以手动标记已处理。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {alerts.map((a) => (
              <Alert key={a.id}>
                <AlertTitle className="flex flex-wrap items-center gap-2">
                  <Badge variant={AUTO_TEXT.test(a.detail) ? 'secondary' : 'destructive'}>{ALERT_KIND[a.kind] ?? a.kind}</Badge>
                  {a.product ?? ''}
                  <span className="text-xs font-normal text-muted-foreground">{timeAgo(a.created_at)}</span>
                </AlertTitle>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>{a.detail}</span>
                  <Button size="sm" variant="outline" onClick={() => resolve(a)}>
                    已处理
                  </Button>
                </AlertDescription>
              </Alert>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {handled.length ? (
        <Card>
          <CardHeader>
            <CardTitle>最近自动处理</CardTitle>
            <CardDescription>近 7 天系统自己处理掉的事（比如链全断后自动退押金），只是让你知道。</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {handled.map((a) => (
              <div key={a.id} className="flex flex-wrap items-baseline gap-2">
                <Badge variant="secondary">{ALERT_KIND[a.kind] ?? a.kind}</Badge>
                <span>{a.detail}</span>
                <span className="text-xs text-muted-foreground">{timeAgo(a.resolved_at ?? a.created_at)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>排队和即时的比例</CardTitle>
          <CardDescription>
            每个接力产品单独设「即时 : 排队」。按当前链数自动分：1 条链不开排队，2 条链 1 : 1，更多时按比例取整（至少 1
            条即时、1 条排队）。排队填 0 表示这个产品不开排队。
          </CardDescription>
          <CardAction>
            <Button size="sm" variant="outline" onClick={runNow}>
              立即检查
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {!products ? (
            <Skeleton className="h-20" />
          ) : products.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有标了「需要接力」的产品。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>产品</TableHead>
                  <TableHead>即时 : 排队</TableHead>
                  <TableHead>现在</TableHead>
                  <TableHead>排队 / 待领 / 断链</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {products.map((p) => (
                  <TableRow key={p.key}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Input
                          className="h-8 w-14"
                          inputMode="numeric"
                          aria-label="即时"
                          value={ratios[p.key]?.i ?? ''}
                          onChange={(e) => setRatios((cur) => ({ ...cur, [p.key]: { ...cur[p.key], i: e.target.value } }))}
                        />
                        :
                        <Input
                          className="h-8 w-14"
                          inputMode="numeric"
                          aria-label="排队"
                          value={ratios[p.key]?.q ?? ''}
                          onChange={(e) => setRatios((cur) => ({ ...cur, [p.key]: { ...cur[p.key], q: e.target.value } }))}
                        />
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      {p.lanes.queue > 0
                        ? `${p.lanes.chains} 条链：${p.lanes.instant} 即时 / ${p.lanes.queue} 排队`
                        : `${p.lanes.chains} 条链：不开排队`}
                    </TableCell>
                    <TableCell className="text-sm">
                      {p.queue_count} / {p.offers} / {p.broken}
                    </TableCell>
                    <TableCell>
                      <Button size="sm" variant="outline" onClick={() => saveRatio(p)}>
                        保存
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>排队时限和断链</CardTitle>
          <CardDescription>
            排到的人超时没领：第 1 次码转给下一位、自己排回队尾，第 2 次移出队列（押金不扣，可以自己退）。断链的人押金不会自动退，需要时可在下面的押金列表里没收；TA
            之后放回码，链会自动恢复。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!settings ? (
            <Skeleton className="h-20" />
          ) : (
            <form
              className="grid gap-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault()
                saveSettings()
              }}
            >
              {SETTING_FIELDS.map((f) => (
                <div key={f.key} className="flex flex-col gap-2">
                  <Label htmlFor={`rq-${f.key}`}>
                    {f.label}（{f.unit}）
                  </Label>
                  <Input
                    id={`rq-${f.key}`}
                    inputMode="numeric"
                    value={form[f.key] ?? ''}
                    onChange={(e) => setForm((cur) => ({ ...cur, [f.key]: e.target.value }))}
                  />
                  <p className="text-xs text-muted-foreground">{f.hint}</p>
                </div>
              ))}
              <div className="sm:col-span-2">
                <Button type="submit" disabled={busy}>
                  {busy ? '保存中…' : '保存'}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
