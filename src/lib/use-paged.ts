import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Page } from '@/lib/api'

/** 管理后台列表一页多少条（服务器默认也是 50，最多 200） */
export const PAGE_SIZE = 50
const PAGE_MAX = 200

type Fetched<T> = { items: T[]; has_more: boolean }

const keyOf = (x: unknown) => {
  const id = (x as { id?: unknown } | null)?.id
  return id === undefined || id === null ? null : String(id)
}

/**
 * 分页加载一个列表：先拉第一页，点「加载更多」再拉下一页。
 * - filter 变了（换状态、搜索词）：清空重新从第一页拉。
 * - version 变了（刚做完操作）：保留已经翻到的条数，原地刷新（最多 200 条）。
 */
export function usePaged<T>(fetchPage: (page: Page) => Promise<Fetched<T>>, filter: string, version: number) {
  const [items, setItems] = useState<T[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [tick, setTick] = useState(0)
  const fetchRef = useRef(fetchPage)
  const gen = useRef(0)
  const count = useRef(0)
  const lastFilter = useRef<string | null>(null)

  useLayoutEffect(() => {
    fetchRef.current = fetchPage
  })

  useEffect(() => {
    const g = ++gen.current
    const fresh = lastFilter.current !== filter
    lastFilter.current = filter
    if (fresh) {
      count.current = 0
      setItems(null)
      setHasMore(false)
    }
    const limit = Math.min(Math.max(PAGE_SIZE, count.current), PAGE_MAX)
    fetchRef
      .current({ limit, offset: 0 })
      .then((r) => {
        if (g !== gen.current) return
        count.current = r.items.length
        setItems(r.items)
        setHasMore(r.has_more)
      })
      .catch(() => {
        if (g !== gen.current) return
        count.current = 0
        setItems([])
        setHasMore(false)
      })
  }, [filter, version, tick])

  const loadMore = useCallback(async () => {
    const g = gen.current
    setLoadingMore(true)
    try {
      const r = await fetchRef.current({ limit: PAGE_SIZE, offset: count.current })
      if (g !== gen.current) return
      setItems((cur) => {
        const prev = cur ?? []
        // 翻页期间有新数据插到前面时，偏移会让同一条出现两次：按 id 去重
        const seen = new Set(prev.map(keyOf).filter((k) => k !== null))
        const next = [...prev, ...r.items.filter((x) => {
          const k = keyOf(x)
          return k === null || !seen.has(k)
        })]
        count.current += r.items.length
        return next
      })
      setHasMore(r.has_more)
    } catch {
      toast.error('没加载出来，稍后再试')
    } finally {
      setLoadingMore(false)
    }
  }, [])

  /** 原地刷新（保留已经翻到的条数） */
  const reload = useCallback(() => setTick((t) => t + 1), [])

  return { items, hasMore, loadingMore, loadMore, reload }
}
