import { Button } from '@/components/ui/button'
import { PAGE_SIZE } from '@/lib/use-paged'

/** 列表底部：已显示多少条、「加载更多」按钮。只有一页时什么都不显示。 */
export function LoadMore({
  shown,
  hasMore,
  loading,
  onMore,
}: {
  shown: number
  hasMore: boolean
  loading: boolean
  onMore: () => void
}) {
  if (!hasMore && shown <= PAGE_SIZE) return null
  return (
    <div className="flex items-center justify-center gap-3 py-2 text-sm text-muted-foreground">
      <span>
        已显示 {shown} 条{hasMore ? '' : '，全部加载完了'}
      </span>
      {hasMore ? (
        <Button variant="outline" size="sm" disabled={loading} onClick={onMore}>
          {loading ? '加载中…' : '加载更多'}
        </Button>
      ) : null}
    </div>
  )
}
