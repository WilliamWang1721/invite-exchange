// 用 Node 自带的 SQLite（node:sqlite）模拟 Cloudflare D1 的接口，让 worker/index.ts 不用改就能在 Linux 服务器上跑。
// 只实现了网站用到的部分：prepare().bind().first()/all()/run()/raw()、batch()、exec()。
import { DatabaseSync, type StatementSync } from 'node:sqlite'

type Value = null | number | bigint | string | Uint8Array

function toValue(v: unknown): Value {
  if (v === undefined) throw new Error('D1_TYPE_ERROR: undefined 不能绑定到 SQL 参数')
  if (v === null || typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v instanceof Uint8Array) return v
  if (v instanceof ArrayBuffer) return new Uint8Array(v)
  throw new Error(`D1_TYPE_ERROR: 不支持的参数类型 ${typeof v}`)
}

type Meta = { changes: number; last_row_id: number; duration: number; rows_read: number; rows_written: number; changed_db: boolean }

export class SqliteD1 {
  readonly db: DatabaseSync
  private cache = new Map<string, StatementSync>()
  private inBatch = false

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
  }

  stmt(sql: string) {
    let s = this.cache.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.cache.set(sql, s)
    }
    return s
  }

  // 每条语句都用 all() 执行，用 total_changes() 前后差算出改了几行，这样 SELECT / INSERT / RETURNING 都能统一处理
  execute(sql: string, params: Value[]): { rows: Record<string, unknown>[]; meta: Meta } {
    const start = performance.now()
    const before = this.totalChanges()
    const rows = (this.stmt(sql).all(...params) as Record<string, unknown>[]).map((r) => ({ ...r }))
    const changes = this.totalChanges() - before
    const last = this.stmt('SELECT last_insert_rowid() AS id').get() as { id: number }
    return {
      rows,
      meta: {
        changes,
        last_row_id: Number(last.id),
        duration: performance.now() - start,
        rows_read: rows.length,
        rows_written: changes,
        changed_db: changes > 0,
      },
    }
  }

  private totalChanges() {
    return Number((this.stmt('SELECT total_changes() AS n').get() as { n: number }).n)
  }

  prepare(sql: string) {
    return new SqliteStatement(this, sql, [])
  }

  async batch(statements: SqliteStatement[]) {
    if (this.inBatch) throw new Error('batch 不能嵌套')
    this.inBatch = true
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = statements.map((s) => s.allSync())
      this.db.exec('COMMIT')
      return out
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    } finally {
      this.inBatch = false
    }
  }

  async exec(sql: string) {
    this.db.exec(sql)
    return { count: 0, duration: 0 }
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error('dump 不支持')
  }

  withSession() {
    return this
  }

  close() {
    this.db.close()
  }
}

export class SqliteStatement {
  constructor(
    private d1: SqliteD1,
    readonly sql: string,
    private params: Value[],
  ) {}

  bind(...values: unknown[]) {
    return new SqliteStatement(this.d1, this.sql, values.map(toValue))
  }

  allSync() {
    const { rows, meta } = this.d1.execute(this.sql, this.params)
    return { results: rows, success: true as const, meta }
  }

  async all() {
    return this.allSync()
  }

  async run() {
    return this.allSync()
  }

  async first(column?: string) {
    const { rows } = this.d1.execute(this.sql, this.params)
    const row = rows[0]
    if (!row) return null
    if (column === undefined) return row
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: ${column}`)
    return row[column] ?? null
  }

  async raw(opts?: { columnNames?: boolean }) {
    const { rows } = this.d1.execute(this.sql, this.params)
    const values = rows.map((r) => Object.values(r))
    if (opts?.columnNames) {
      const cols = rows[0] ? Object.keys(rows[0]) : []
      return [cols, ...values]
    }
    return values
  }
}
