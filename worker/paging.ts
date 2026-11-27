// 管理后台列表分页：?limit=&offset=，默认一页 50 条，最多 200 条。
// SQL 里多取一条，用来判断后面还有没有（has_more），不用另外 COUNT 整表。

export const PAGE_DEFAULT = 50
export const PAGE_MAX = 200

type Query = { query: (k: string) => string | undefined }

export function pageOf(req: Query, def = PAGE_DEFAULT) {
  const n = (v: string | undefined, d: number) => {
    const x = Number(v)
    return Number.isInteger(x) && x >= 0 ? x : d
  }
  const limit = Math.min(Math.max(n(req.query('limit'), def), 1), PAGE_MAX)
  const offset = Math.min(n(req.query('offset'), 0), 1_000_000)
  return { limit, offset }
}

/** 取到的行（多取了一条）切成一页，并给出后面还有没有、下一页从哪开始 */
export function paged<T>(rows: T[], page: { limit: number; offset: number }) {
  const has_more = rows.length > page.limit
  return { rows: has_more ? rows.slice(0, page.limit) : rows, has_more, next_offset: page.offset + Math.min(rows.length, page.limit) }
}
