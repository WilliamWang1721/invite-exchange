// 生成 migrations/0016_search.sql：站内搜索的索引表、各数据表上的同步触发器、已有数据的回填。
// 改了下面的 SOURCES 以后重新跑：node scripts/gen-search-migration.mjs > migrations/00xx_xxx.sql（新迁移号，别改已经跑过的）
//
// 设计：
//   search_refs  普通表，一行一条可搜的记录：种类、原记录编号、谁能看（scope / owner_id）、所属产品
//   search_fts   FTS5 全文索引（trigram 分词，中文、英文、码的片段都能搜），rowid = search_refs.id
//   谁能看在查询时按 search_refs 过滤：
//     public  所有人（上架的产品）
//     admin   只有管理员（下架的产品）
//     owner   owner_id 本人和管理员（码、领取、申请、押金……）
//     user    用户本人和管理员；勾选了上排行榜的用户所有人都能搜到（只给用户名）

const SOURCES = [
  {
    kind: 'product', table: 'products', id: 'key',
    scope: `CASE WHEN $.active = 1 THEN 'public' ELSE 'admin' END`, owner: 'NULL', product: '$.key',
    title: '$.name', body: `$.key || ' ' || COALESCE($.description, '')`,
    watch: ['name', 'description', 'active'],
  },
  {
    kind: 'user', table: 'users', id: 'id',
    scope: `'user'`, owner: '$.id', product: 'NULL',
    title: '$.username', body: `COALESCE($.name, '') || ' ' || $.linuxdo_id`,
    watch: ['username', 'name'],
  },
  {
    kind: 'code', table: 'codes', id: 'id',
    scope: `'owner'`, owner: '$.sharer_id', product: '$.product_key',
    title: `''`, body: `COALESCE($.code, '') || ' ' || COALESCE($.note, '') || ' ' || $.id`,
    watch: ['code', 'note'],
  },
  {
    kind: 'claim', table: 'claims', id: 'id',
    scope: `'owner'`, owner: '$.user_id', product: '$.product_key',
    title: `''`, body: `$.code || ' ' || $.id`,
    watch: ['code'],
  },
  {
    kind: 'request', table: 'product_requests', id: 'id',
    scope: `'owner'`, owner: '$.user_id', product: '$.product_key',
    title: '$.name', body: `$.product_key || ' ' || COALESCE($.description, '') || ' ' || COALESCE($.admin_note, '') || ' ' || $.id`,
    watch: ['name', 'description', 'admin_note'],
  },
  {
    kind: 'report', table: 'reports', id: 'id',
    scope: `'owner'`, owner: '$.reporter_id', product: '$.product_key',
    title: `''`, body: `COALESCE($.reason, '') || ' ' || $.id || ' ' || $.claim_id`,
    watch: ['reason'],
  },
  {
    kind: 'deposit', table: 'relay_deposits', id: 'id',
    scope: `'owner'`, owner: '$.user_id', product: '$.product_key',
    title: `''`, body: `$.id || ' ' || COALESCE($.trade_no, '')`,
    watch: ['trade_no'],
  },
  {
    kind: 'payout', table: 'payouts', id: 'id',
    scope: `'owner'`, owner: '$.sharer_id', product: '$.product_key',
    title: `''`, body: `$.id || ' ' || COALESCE($.trade_no, '') || ' ' || $.claim_id`,
    watch: ['trade_no'],
  },
  {
    kind: 'tip', table: 'tips', id: 'id',
    scope: `'owner'`, owner: '$.from_user_id', product: '$.product_key',
    title: `''`, body: `$.id || ' ' || COALESCE($.trade_no, '') || ' ' || COALESCE($.forward_trade_no, '')`,
    watch: ['trade_no', 'forward_trade_no'],
  },
]

const sub = (expr, row) => expr.replaceAll('$.', `${row}.`)
const refOf = (s, row) => (s.id === 'id' && (s.table === 'users') ? `CAST(${row}.id AS TEXT)` : `${row}.${s.id}`)

function upsertBody(s) {
  const ref = refOf(s, 'NEW')
  const where = `kind = '${s.kind}' AND ref = ${ref}`
  return [
    `  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('${s.kind}', ${ref});`,
    `  UPDATE search_refs SET scope = ${sub(s.scope, 'NEW')}, owner_id = ${sub(s.owner, 'NEW')}, product_key = ${sub(s.product, 'NEW')} WHERE ${where};`,
    `  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE ${where});`,
    `  INSERT INTO search_fts (rowid, title, body) SELECT id, ${sub(s.title, 'NEW')}, ${sub(s.body, 'NEW')} FROM search_refs WHERE ${where};`,
  ].join('\n')
}

const out = []
out.push(`-- 站内搜索（由 scripts/gen-search-migration.mjs 生成，别手改）
-- search_refs：每条可搜记录的种类、编号、谁能看；search_fts：全文索引（trigram，中文和码的片段都能搜）

CREATE TABLE search_refs (
  id          INTEGER PRIMARY KEY,
  kind        TEXT    NOT NULL,
  ref         TEXT    NOT NULL,
  scope       TEXT    NOT NULL DEFAULT 'admin',
  owner_id    INTEGER,
  product_key TEXT,
  UNIQUE (kind, ref)
);
CREATE INDEX idx_search_refs_owner ON search_refs(owner_id, kind);
CREATE INDEX idx_search_refs_product ON search_refs(product_key);

CREATE VIRTUAL TABLE search_fts USING fts5(title, body, tokenize = 'trigram');
`)

for (const s of SOURCES) {
  const ins = `search_${s.kind}_ai`
  const upd = `search_${s.kind}_au`
  const del = `search_${s.kind}_ad`
  const changed = s.watch.map((c) => `OLD.${c} IS NOT NEW.${c}`).join(' OR ')
  const oldRef = refOf(s, 'OLD')
  out.push(`-- ${s.kind}（${s.table}）`)
  out.push(`CREATE TRIGGER ${ins} AFTER INSERT ON ${s.table} BEGIN\n${upsertBody(s)}\nEND;`)
  out.push(`CREATE TRIGGER ${upd} AFTER UPDATE OF ${s.watch.join(', ')} ON ${s.table} WHEN ${changed} BEGIN\n${upsertBody(s)}\nEND;`)
  out.push(
    `CREATE TRIGGER ${del} AFTER DELETE ON ${s.table} BEGIN\n` +
      `  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = '${s.kind}' AND ref = ${oldRef});\n` +
      `  DELETE FROM search_refs WHERE kind = '${s.kind}' AND ref = ${oldRef};\n` +
      `END;`,
  )
  const tRef = refOf(s, 't')
  out.push(
    `INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)\n` +
      `  SELECT '${s.kind}', ${tRef}, ${sub(s.scope, 't')}, ${sub(s.owner, 't')}, ${sub(s.product, 't')} FROM ${s.table} t;`,
  )
  out.push(
    `INSERT INTO search_fts (rowid, title, body)\n` +
      `  SELECT r.id, ${sub(s.title, 't')}, ${sub(s.body, 't')} FROM ${s.table} t JOIN search_refs r ON r.kind = '${s.kind}' AND r.ref = ${tRef};\n`,
  )
}

process.stdout.write(out.join('\n'))
