// 和 wrangler 一样用 d1_migrations 表记录跑过哪些迁移；import 用来把 wrangler d1 export 导出的 .sql 灌进新库
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import type { SqliteD1 } from './d1'

export function ensureMigrationsTable(d1: SqliteD1) {
  d1.db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`)
}

export function pendingMigrations(d1: SqliteD1, dir: string) {
  ensureMigrationsTable(d1)
  const done = new Set((d1.db.prepare('SELECT name FROM d1_migrations').all() as { name: string }[]).map((r) => r.name))
  return readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort()
    .filter((f) => !done.has(f))
}

export function applyMigrations(d1: SqliteD1, dir: string, log = console.log) {
  const todo = pendingMigrations(d1, dir)
  for (const f of todo) {
    const sql = readFileSync(path.join(dir, f), 'utf8')
    d1.db.exec('BEGIN')
    try {
      try {
        d1.db.exec(sql)
      } catch (firstErr) {
        const msg = (firstErr as Error).message ?? ''
        if (!/duplicate column name/i.test(msg)) throw firstErr
        d1.db.exec('ROLLBACK')
        d1.db.exec('BEGIN')
        const stmts = sql
          .split(/;\s*(?:\n|$)/)
          .map((x) => x.replace(/^\s*--.*$/gm, '').trim())
          .filter(Boolean)
        for (const stmt of stmts) {
          try {
            d1.db.exec(stmt)
          } catch (stmtErr) {
            const sm = (stmtErr as Error).message ?? ''
            if (/^ALTER\s+TABLE\b/i.test(stmt) && /duplicate column name/i.test(sm)) {
              log(`跳过已存在列（${f}）：${sm}`)
              continue
            }
            throw stmtErr
          }
        }
      }
      d1.db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(f)
      d1.db.exec('COMMIT')
      log(`已应用迁移 ${f}`)
    } catch (e) {
      d1.db.exec('ROLLBACK')
      throw new Error(`迁移 ${f} 失败：${(e as Error).message}`)
    }
  }
  return todo
}

// 导入 wrangler d1 export 的 SQL 文件到一个空库
export function importDump(d1: SqliteD1, file: string) {
  if (!existsSync(file)) throw new Error(`找不到 ${file}`)
  const tables = d1.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get() as { n: number }
  if (tables.n > 0) throw new Error('数据库不是空的，拒绝导入（先删掉数据库文件再导）')
  const sql = readFileSync(file, 'utf8')
  d1.db.exec('PRAGMA foreign_keys = OFF')
  d1.db.exec('BEGIN')
  try {
    d1.db.exec(sql)
    d1.db.exec('COMMIT')
  } catch (e) {
    d1.db.exec('ROLLBACK')
    throw e
  } finally {
    d1.db.exec('PRAGMA foreign_keys = ON')
  }
}
