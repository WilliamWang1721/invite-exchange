import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const call = async (cookie, path, method = 'GET', body) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { cookie, origin: new URL(BASE).origin, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, headers: r.headers, data: await r.json() }
}
const login = async (name) => {
  const r = await fetch(`${BASE}/api/auth/dev-login?u=${name}`, { redirect: 'manual' })
  const cookie = r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ')
  return { cookie, ...(await call(cookie, '/me')).data.user }
}
const sql = async (query) => {
  if (process.env.DB_FILE) {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(process.env.DB_FILE)
    try { db.exec(query) } finally { db.close() }
  } else execFileSync('npx', ['wrangler', 'd1', 'execute', 'invite-exchange', '--local', '-c', 'test/wrangler.test.jsonc', '--persist-to', '.wrangler-test', '--command', query], { stdio: 'pipe' })
}
const admin = await login('admin')
const a = await login('support_a'), b = await login('support_b'), c = await login('support_c'), other = await login('support_other')
const t = Date.now() - 10000
assert.equal((await call(admin.cookie, '/admin/products', 'POST', { name: 'SupportChain', mode: 'multi', max_uses: 5, relay_required: true })).status, 200)
await sql(`
INSERT INTO codes(id, sharer_id, product_key, code, status, max_uses, created_at) VALUES
 ('sup-code-a', ${a.id}, 'supportchain', 'SUP-A', 'available', 5, ${t}),
 ('sup-code-b', ${b.id}, 'supportchain', 'SUP-B', 'available', 5, ${t+1});
INSERT INTO claims(id,code_id,product_key,sharer_id,user_id,code,claimed_at,void_at) VALUES
 ('sup-claim-a','sup-code-a','supportchain',${a.id},${b.id},'SUP-A',${t},NULL),
 ('sup-claim-b','sup-code-b','supportchain',${b.id},${c.id},'SUP-B',${t+2},NULL),
 ('sup-claim-branch','sup-code-b','supportchain',${b.id},${other.id},'SUP-B',${t+3},${t+4});
INSERT INTO relay_deposits(id,user_id,product_key,amount_cents,status,claim_id,relay_code_id,created_at,updated_at,refunded_at) VALUES
 ('sup-dep-b',${b.id},'supportchain',100,'refunded','sup-claim-a','sup-code-b',${t},${t},${t+5}),
 ('sup-dep-c',${c.id},'supportchain',100,'used','sup-claim-b',NULL,${t},${t},NULL);
INSERT INTO relay_queue_offers(id,product_key,deposit_id,user_id,code_id,status,offered_at,expires_at,updated_at)
 VALUES('sup-offer','supportchain','sup-dep-b',${b.id},'sup-code-a','claimed',${t},${t+1},${t});
INSERT INTO reports(id,claim_id,code_id,product_key,reporter_id,sharer_id,reason,status,created_at)
 VALUES('sup-report','sup-claim-a','sup-code-a','supportchain',${b.id},${a.id},'无法注册','open',${t});
INSERT INTO payouts(id,kind,code_id,claim_id,product_key,sharer_id,amount_cents,status,due_at,created_at,updated_at)
 VALUES('sup-pay','claim','sup-code-b','sup-claim-b','supportchain',${b.id},100,'held',${t},${t},${t});
INSERT INTO trust_stakes(id,user_id,amount_cents,status,created_at,updated_at)
 VALUES('sup-stake',${b.id},100,'refunded',${t},${t});
INSERT INTO tips(id,from_user_id,to_user_id,target,amount_cents,status,created_at,updated_at)
 VALUES('sup-tip',${a.id},${b.id},'sharer',100,'forwarded',${t},${t});
INSERT INTO product_requests(id,user_id,name,product_key,status,created_at)
 VALUES('sup-request',${b.id},'SupportRequest','supportrequest','rejected',${t});
INSERT INTO relay_notices(id,user_id,deposit_id,product_key,kind,amount_cents,created_at)
 VALUES('sup-notice',${b.id},'sup-dep-b','supportchain','idle',100,${t});
INSERT INTO trust_reviews(report_id,user_id,opinion,note,created_at) VALUES('sup-report',${b.id},'ok','可用',${t});
${Array.from({length:55}, (_, i) => `INSERT INTO site_feedback(id,user_id,kind,title,content,status,created_at) VALUES('sup-feedback-${i}',${b.id},'bug','排查 ${i}','排查测试中的反馈内容','resolved',${t+i});`).join('\n')}
`)

const root = `/admin/users/${b.id}`
for (const suffix of ['/overview', '/records', '/chains/sup-claim-a']) {
  assert.equal((await call('', root + suffix)).status, 401)
  assert.equal((await call(b.cookie, root + suffix)).status, 403)
}
assert.equal((await call(admin.cookie, '/admin/users/nope/overview')).status, 400)
assert.equal((await call(admin.cookie, '/admin/users/999999999/overview')).status, 404)
assert.equal((await call(admin.cookie, root + '/records?kind=__proto__')).status, 400)
const overview = await call(admin.cookie, root + '/overview')
assert.equal(overview.status, 200, JSON.stringify(overview.data))
assert.equal(overview.headers.get('cache-control'), 'no-store')
assert.equal(overview.data.user.username, b.username)
assert.equal(typeof overview.data.trust.score, 'number')
assert.equal(overview.data.summary.claims, 1)
assert.equal(overview.data.summary.given, 2)
assert.equal(overview.data.summary.feedback, 55)
assert.equal(overview.data.summary.open_reports, 1)
assert.ok(!JSON.stringify(overview.data).match(/token_hash|public_key|user_handle|challenge|sid/))
for (const kind of ['claims','codes','given','deposits','queue','reports','payouts','stakes','tips','requests','feedback','notices','reviews']) {
  const r = await call(admin.cookie, root + '/records?kind=' + kind)
  assert.equal(r.status, 200, kind + JSON.stringify(r.data))
  assert.ok(r.data.records.length > 0, kind)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const empty = await call(admin.cookie, `/admin/users/${admin.id}/records?kind=${kind}`)
  assert.ok(!empty.data.records.some((x) => String(x.id).startsWith('sup-')), '不能混入其他用户：' + kind)
}
const first = await call(admin.cookie, root + '/records?kind=feedback&limit=50')
assert.equal(first.data.records.length, 50)
assert.equal(first.data.has_more, true)
const next = await call(admin.cookie, root + '/records?kind=feedback&limit=50&offset=' + first.data.next_offset)
assert.equal(next.data.records.length, 5)
assert.equal(next.data.has_more, false)
assert.equal(new Set([...first.data.records, ...next.data.records].map((r) => r.id)).size, 55)
const chain = await call(admin.cookie, `/admin/users/${c.id}/chains/sup-claim-b`)
assert.equal(chain.status, 200, JSON.stringify(chain.data))
assert.deepEqual(chain.data.records.map((x) => x.id), ['sup-claim-a','sup-claim-b','sup-claim-branch'])
assert.equal(chain.data.records[0].deposit_status, 'refunded')
assert.equal(chain.data.records[0].relay_code, 'SUP-B')
assert.equal(chain.data.records[1].previous_claim, 'sup-claim-a')
assert.ok(chain.data.records[2].void_at)
assert.equal((await call(admin.cookie, `/admin/users/${admin.id}/chains/sup-claim-a`)).status, 404)
const page = await call(admin.cookie, root + '/chains/sup-claim-a?limit=1')
assert.equal(page.data.records.length, 1)
assert.equal(page.data.has_more, true)
// 即使历史脏数据意外形成循环，递归也会终止。
await sql(`UPDATE relay_deposits SET relay_code_id = 'sup-code-a' WHERE id = 'sup-dep-c'`)
assert.equal((await call(admin.cookie, root + '/chains/sup-claim-a')).data.records.length, 3)
console.log('✓ 用户问题处理：管理员权限、概况与信用、13 类历史、用户隔离、55 条分页、上下游与分支、作废/退款历史、循环终止')
