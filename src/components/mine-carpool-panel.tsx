import { useCallback, useEffect, useState } from 'react'
import { CarFront } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { RideDetailDialog } from '@/pages/carpool'
import { type User } from '@/lib/api'
import { carpoolApi, type CarpoolRideSummary } from '@/lib/carpool-api'

const STATUS_LABEL: Record<string, string> = {
  open: '招募中',
  full: '已满员',
  departed: '已发车（已上链）',
  completed: '已履约完结',
  cancelled: '已取消',
}

/** 迁入「我的」页面的「我的拼车」面板 */
export function MineCarpoolPanel({
  user,
  version,
  onChanged,
}: {
  user: User
  version: number
  onChanged: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [driven, setDriven] = useState<CarpoolRideSummary[]>([])
  const [joined, setJoined] = useState<
    (CarpoolRideSummary & { seat_no: number; payment_status: string; payment_ref: string | null })[]
  >([])
  const [detailRideId, setDetailRideId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await carpoolApi.my()
      setDriven(r.driven)
      setJoined(r.joined)
    } catch {
      setDriven([])
      setJoined([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load, version])

  if (loading) {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    )
  }

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CarFront className="size-4 text-primary" />
              我发起的车（车主 · {driven.length}）
            </CardTitle>
            <CardDescription>查看成员上车、分批收款确认、协议修订、权益发放与评价</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5">
            {driven.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">还没有发起过拼车。</p>
            ) : (
              driven.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setDetailRideId(r.id)}
                  className="flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{r.title}</span>
                    <Badge variant="outline">{STATUS_LABEL[r.status] ?? r.status}</Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{r.product_name}</span>
                    <span>
                      车位 {r.occupied_seats}/{r.total_seats}
                    </span>
                    <span>
                      {r.price_per_seat} {r.price_currency}
                    </span>
                  </div>
                </button>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CarFront className="size-4 text-primary" />
              我加入的车（成员 · {joined.length}）
            </CardTitle>
            <CardDescription>查看车主联系方式、分批付款链接、站内私信与链上协议存证</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5">
            {joined.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">还没有加入任何拼车。</p>
            ) : (
              joined.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setDetailRideId(r.id)}
                  className="flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{r.title}</span>
                    <Badge variant={r.payment_status === 'confirmed' ? 'default' : 'outline'}>
                      {r.payment_status === 'confirmed'
                        ? '已确认收款'
                        : r.payment_status === 'submitted'
                          ? '已提交付款凭证'
                          : '待支付'}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{r.product_name}</span>
                    <span>座位 #{r.seat_no}</span>
                    <span>车主：{r.driver_username}</span>
                  </div>
                </button>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      <RideDetailDialog
        rideId={detailRideId}
        matchMode="manual"
        user={user}
        onClose={() => setDetailRideId(null)}
        onUpdated={() => {
          load()
          onChanged()
        }}
      />
    </>
  )
}
