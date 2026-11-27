import { Fragment, useEffect, useRef, useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'

import { ApiError, timeAgo, type User } from '@/lib/api'
import {
  KIND_LABEL,
  searchApi,
  type SearchDetail,
  type SearchFilter,
  type SearchKind,
  type SearchResult,
} from '@/lib/search-api'

type Props = {
  user: User | null
  /** 点开一个产品：回广场并筛出这个产品 */
  onOpenProduct: (name: string) => void
  /** 跳到别的页（我的、排行榜） */
  onGo: (tab: string) => void
}

/** 停止输入多久后再搜（毫秒） */
const DEBOUNCE_MS = 400

const OWNER_KINDS: SearchKind[] = ['code', 'claim', 'request', 'report', 'deposit', 'payout', 'tip']

function filtersFor(user: User | null): { value: SearchFilter; label: string }[] {
  const base: { value: SearchFilter; label: string }[] = [
    { value: 'all', label: '全部' },
    { value: 'product', label: '产品' },
    { value: 'user', label: '用户' },
  ]
  if (!user) return base
  if (!user.is_admin) return [...base, { value: 'mine', label: '我的记录' }]
  return [...base, ...OWNER_KINDS.map((k) => ({ value: k as SearchFilter, label: KIND_LABEL[k] }))]
}

/** 把 \u0002…\u0003 之间的命中词加粗高亮 */
function Highlighted({ text }: { text: string }) {
  // oxlint-disable-next-line no-control-regex
  const parts = text.split(/(\u0002[^\u0003]*\u0003)/)
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('\u0002') ? (
          <mark key={i} className="rounded-sm bg-yellow-200/70 px-0.5 text-inherit dark:bg-yellow-500/30">
            {p.slice(1, -1)}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  )
}

export function SearchPage({ user, onOpenProduct, onGo }: Props) {
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<SearchFilter>('all')
  const [results, setResults] = useState<SearchResult[] | null>(null)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [took, setTook] = useState<number | null>(null)
  const [detail, setDetail] = useState<SearchDetail | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const filters = filtersFor(user)
  const filterKey = filters.map((f) => f.value).join(',')
  // 退出登录后筛选项可能没了，回到「全部」
  useEffect(() => {
    if (!filterKey.split(',').includes(filter)) setFilter('all')
  }, [filterKey, filter])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // 防抖：停止输入一会儿才发请求
  useEffect(() => {
    const t = setTimeout(() => setQuery(input.trim()), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [input])

  const run = async (q: string, f: SearchFilter, p: number) => {
    abortRef.current?.abort()
    if (!q) {
      setResults(null)
      setHasMore(false)
      setTook(null)
      return
    }
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setLoading(true)
    try {
      const r = await searchApi.search(q, f, p, ctrl.signal)
      setResults((prev) => (p > 1 && prev ? [...prev, ...r.results] : r.results))
      setPage(r.page)
      setHasMore(r.has_more && r.page < 10)
      setTook(r.took_ms)
    } catch (e) {
      if (ctrl.signal.aborted) return
      toast.error(e instanceof ApiError ? e.message : '搜索失败，稍后再试')
    } finally {
      if (abortRef.current === ctrl) setLoading(false)
    }
  }

  // 关键词、筛选或登录状态变了就从第一页重新搜
  const uid = user?.id
  useEffect(() => {
    run(query, filter, 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, filter, uid])

  const submit = () => {
    const q = input.trim()
    if (q === query) run(q, filter, 1)
    else setQuery(q)
  }

  const open = async (r: SearchResult) => {
    // oxlint-disable-next-line no-control-regex
    if (r.kind === 'product') return onOpenProduct(r.title.replace(/[\u0002\u0003]/g, ''))
    if (user?.is_admin) {
      try {
        setDetail(await searchApi.detail(r.kind, r.ref))
      } catch (e) {
        toast.error(e instanceof ApiError ? e.message : '打不开这条记录')
      }
      return
    }
    if (r.kind === 'user') return onGo(r.mine ? 'mine' : 'rank')
    if (r.mine) return onGo('mine')
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">站内搜索</h1>
        <p className="text-sm text-muted-foreground">
          {user?.is_admin
            ? '能搜所有产品、用户、邀请码、领取记录、申请、反馈、押金、奖励和打赏。点一条结果看全部信息。'
            : user
              ? '能搜广场上的产品、排行榜上的用户，以及你自己的邀请码、领取记录、申请、押金和奖励。'
              : '能搜广场上的产品和排行榜上的用户。登录后还能搜你自己的邀请码和领取记录。'}
        </p>
      </section>

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={inputRef}
            value={input}
            maxLength={64}
            onChange={(e) => setInput(e.target.value)}
            placeholder={user?.is_admin ? '产品名、用户名、码、单号、编号……' : '产品名、用户名，或者你的码'}
            className="h-11 pl-9 text-base"
            aria-label="搜索关键词"
          />
          {loading ? (
            <Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
          ) : null}
        </div>
        <Button type="submit" className="h-11">
          搜索
        </Button>
      </form>

      <div className="flex flex-wrap gap-2">
        {filters.map((f) => (
          <Button
            key={f.value}
            size="sm"
            variant={filter === f.value ? 'default' : 'outline'}
            onClick={() => setFilter(f.value)}
          >
            {f.label}
          </Button>
        ))}
      </div>

      {results === null ? (
        loading ? (
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-20 rounded-xl" />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">输入关键词开始搜索。多个词用空格隔开，结果要同时包含这些词。</p>
        )
      ) : results.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          没有找到和「{query}」有关的内容。{!user ? '登录后能搜的内容更多。' : '换个词试试，或者少输几个字。'}
        </p>
      ) : (
        <section className="flex flex-col gap-1">
          <p className="pb-2 text-xs text-muted-foreground">
            找到 {results.length}
            {hasMore ? '+' : ''} 条{took !== null ? `（用时 ${took} 毫秒）` : ''}
          </p>
          {results.map((r) => {
            const clickable = r.kind === 'product' || user?.is_admin || r.mine || r.kind === 'user'
            return (
              <button
                key={`${r.kind}:${r.ref}`}
                type="button"
                disabled={!clickable}
                onClick={() => open(r)}
                className="flex flex-col gap-1 rounded-lg px-3 py-3 text-left transition-colors hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <div className="flex items-center gap-2">
                  <Badge variant={r.kind === 'product' ? 'default' : 'outline'} className="shrink-0">
                    {KIND_LABEL[r.kind]}
                  </Badge>
                  <span className="truncate font-medium text-blue-700 dark:text-blue-400">
                    <Highlighted text={r.title} />
                  </span>
                  {r.mine && !user?.is_admin ? (
                    <Badge variant="secondary" className="shrink-0">
                      我的
                    </Badge>
                  ) : null}
                </div>
                <div className="text-xs text-muted-foreground">
                  {[r.meta, r.at ? timeAgo(r.at) : null].filter(Boolean).join(' · ')}
                </div>
                {r.snippet ? (
                  <div className="text-sm break-all text-muted-foreground">
                    <Highlighted text={r.snippet} />
                  </div>
                ) : null}
              </button>
            )
          })}
          {hasMore ? (
            <Button variant="outline" className="mt-2 self-center" disabled={loading} onClick={() => run(query, filter, page + 1)}>
              加载更多
            </Button>
          ) : null}
        </section>
      )}

      <Dialog open={detail !== null} onOpenChange={(o) => (o ? null : setDetail(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{detail?.label}</DialogTitle>
            <DialogDescription>这条记录的全部信息</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {detail?.fields.map((f) => (
              <Fragment key={f.label}>
                <dt className="text-muted-foreground">{f.label}</dt>
                <dd className="break-all">{f.value}</dd>
              </Fragment>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </div>
  )
}
