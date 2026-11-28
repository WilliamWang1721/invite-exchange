// 申诉：用户附截图申诉，管理员通过（可原路退押金）或驳回；处理完截图立刻删除。
// 自己在 8800 端口起假 LDC，不会发出真的退款。只在 Node + SQLite 版本下跑（要直接往库里放押金）。
import http from 'node:http'
import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const origin = new URL(BASE).origin
if (!process.env.DB_FILE) {
  console.log('（跳过申诉测试：需要 DB_FILE）')
  process.exit(0)
}
const { DatabaseSync } = await import('node:sqlite')
const sql = (q, ...args) => {
  const db = new DatabaseSync(process.env.DB_FILE)
  try {
    return args.length || /^\s*select/i.test(q) ? db.prepare(q).all(...args) : db.exec(q)
  } finally {
    db.close()
  }
}
const call = async (cookie, path, method = 'GET', body, extra = {}) => {
  const r = await fetch(BASE + '/api' + path, {
    method,
    headers: { cookie, origin, 'content-type': 'application/json', ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const type = r.headers.get('content-type') ?? ''
  if (type.startsWith('image/')) return { status: r.status, type, bytes: new Uint8Array(await r.arrayBuffer()) }
  const text = await r.text()
  return { status: r.status, data: (() => { try { return JSON.parse(text) } catch { return text } })() }
}
const login = async (name) => {
  const r = await fetch(`${BASE}/api/auth/dev-login?u=${name}`, { redirect: 'manual' })
  const cookie = r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ')
  return { cookie, ...(await call(cookie, '/me')).data.user }
}

// 假 LDC：只认退款
const refunds = []
let refundFails = false
const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const send = (o) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o))
    if (req.url === '/epay/api.php' && req.method === 'POST') {
      const p = Object.fromEntries(new URLSearchParams(body))
      if (refundFails) return send({ code: -1, msg: 'LDC 维护中' })
      refunds.push(p)
      return send({ code: '1', msg: '退款成功' })
    }
    res.writeHead(404).end()
  })
})
await new Promise((r) => mock.listen(8800, '127.0.0.1', r))

try {
  // 小图：1x1 PNG / JPEG 文件头 + 填充，够过「太小」检查
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 7)])
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)])
  const url = (mime, b) => `data:${mime};base64,${b.toString('base64')}`
  const PNG = url('image/png', png)
  const JPG = url('image/jpeg', jpg)

  const admin = await login('admin')
  const u = await login('appeal_user')
  const other = await login('appeal_other')
  assert.equal((await call(admin.cookie, '/admin/products', 'POST', { name: 'AppealRelay', mode: 'multi', max_uses: 5, relay_required: true })).status, 200)
  const t = Date.now() - 10000
  sql(`INSERT INTO relay_deposits(id,user_id,product_key,amount_cents,status,trade_no,created_at,paid_at,updated_at) VALUES
    ('ap-dep-1', ${u.id}, 'appealrelay', 300, 'forfeited', 'T-ap-dep-1', ${t}, ${t}, ${t}),
    ('ap-dep-2', ${u.id}, 'appealrelay', 200, 'used', 'T-ap-dep-2', ${t}, ${t}, ${t}),
    ('ap-dep-o', ${other.id}, 'appealrelay', 200, 'used', 'T-ap-dep-o', ${t}, ${t}, ${t})`)

  const body = { kind: 'relay', deposit_id: 'ap-dep-1', content: '  领了接力码之后找不到放回邀请码的地方，押金被扣了。  ', images: [PNG, JPG] }
  assert.equal((await call('', '/appeals', 'POST', body)).status, 401)
  assert.equal((await call(u.cookie, '/appeals', 'POST', body, { origin: 'https://evil.example' })).status, 403)
  for (const [bad, why] of [
    [{ ...body, kind: 'x' }, 'kind'],
    [{ ...body, content: '太短' }, 'content'],
    [{ ...body, images: [] }, '没截图'],
    [{ ...body, images: [PNG, PNG, PNG, PNG] }, '截图太多'],
    [{ ...body, images: ['data:image/gif;base64,R0lGODlh'] }, 'gif'],
    [{ ...body, images: [url('image/png', Buffer.concat([Buffer.from('<svg>'), Buffer.alloc(300)]))] }, '假 png'],
    [{ ...body, images: [url('image/jpeg', Buffer.alloc(50, 1))] }, '太小'],
    [{ ...body, images: [url('image/png', Buffer.concat([png, Buffer.alloc(420 * 1024)]))] }, '单张太大'],
  ]) {
    assert.equal((await call(u.cookie, '/appeals', 'POST', bad)).status, 400, why)
  }
  assert.equal((await call(u.cookie, '/appeals', 'POST', { ...body, deposit_id: 'ap-dep-o' })).status, 404)
  console.log('✓ 申诉校验登录、同源、类型、说明长度、截图张数 / 格式 / 文件头 / 大小，只能选自己的押金')

  const made = await call(u.cookie, '/appeals', 'POST', body)
  assert.equal(made.status, 201, JSON.stringify(made.data))
  const id = made.data.id
  assert.equal((await call(u.cookie, '/appeals', 'POST', body)).status, 409)
  const mine = (await call(u.cookie, '/appeals')).data.appeals
  assert.equal(mine.length, 1)
  assert.equal(mine[0].status, 'open')
  assert.equal(mine[0].product, 'AppealRelay')
  assert.equal(mine[0].image_count, 2)
  assert.equal(mine[0].content, body.content.trim())
  assert.equal((await call(other.cookie, '/appeals')).data.appeals.length, 0)
  console.log('✓ 提交成功；同一笔押金不能重复申诉；只看得到自己的申诉')

  for (const who of ['', u.cookie, other.cookie]) {
    assert.ok([401, 403].includes((await call(who, '/admin/appeals')).status))
    assert.ok([401, 403].includes((await call(who, `/admin/appeals/${id}/resolve`, 'POST', { action: 'reject', resolution: '不行' })).status))
  }
  const list = (await call(admin.cookie, '/admin/appeals')).data.appeals
  const item = list.find((a) => a.id === id)
  assert.equal(item.username, 'appeal_user')
  assert.equal(item.deposit_status, 'forfeited')
  assert.equal(item.amount_cents, 300)
  assert.equal(item.image_ids.length, 2)
  for (const who of ['', u.cookie]) assert.ok([401, 403].includes((await call(who, `/admin/appeals/${id}/images/${item.image_ids[0]}`)).status))
  const img = await call(admin.cookie, `/admin/appeals/${id}/images/${item.image_ids[0]}`)
  assert.equal(img.status, 200)
  assert.ok(['image/png', 'image/jpeg'].includes(img.type))
  assert.ok(img.bytes.length >= 300)
  console.log('✓ 只有管理员能看申诉列表、押金情况和截图')

  // 退款失败：申诉回到待处理，截图保留
  refundFails = true
  const failed = await call(admin.cookie, `/admin/appeals/${id}/resolve`, 'POST', { action: 'approve', resolution: '确认是网站问题，押金退回', refund: true })
  assert.equal(failed.status, 409)
  assert.match(failed.data.message, /LDC 维护中/)
  assert.equal(sql('SELECT status, refund_error FROM appeals WHERE id = ?', id)[0].status, 'open')
  assert.equal(sql('SELECT COUNT(*) n FROM appeal_images WHERE appeal_id = ?', id)[0].n, 2)
  refundFails = false
  // 退款失败后押金是 refund_failed，再点一次照样能退
  const okRes = await call(admin.cookie, `/admin/appeals/${id}/resolve`, 'POST', { action: 'approve', resolution: '确认是网站问题，押金退回', refund: true })
  assert.equal(okRes.status, 200, JSON.stringify(okRes.data))
  assert.equal(refunds.filter((r) => r.trade_no === 'T-ap-dep-1').length, 1)
  assert.equal(refunds.find((r) => r.trade_no === 'T-ap-dep-1').money, '3.00')
  assert.equal(sql("SELECT status FROM relay_deposits WHERE id = 'ap-dep-1'")[0].status, 'refunded')
  assert.equal(sql('SELECT COUNT(*) n FROM appeal_images WHERE appeal_id = ?', id)[0].n, 0)
  assert.equal((await call(admin.cookie, `/admin/appeals/${id}/images/${item.image_ids[0]}`)).status, 404)
  assert.equal((await call(admin.cookie, `/admin/appeals/${id}/resolve`, 'POST', { action: 'reject', resolution: '重复点' })).status, 409)
  const done = (await call(u.cookie, '/appeals')).data.appeals[0]
  assert.equal(done.status, 'approved')
  assert.equal(done.refunded, 1)
  assert.equal(done.resolution, '确认是网站问题，押金退回')
  assert.equal(sql("SELECT COUNT(*) n FROM dm_events WHERE kind = 'appeal_resolved' AND ref = ?", id)[0].n, 1)
  console.log('✓ 通过并退押金：按原单原额退一次；退款失败时申诉留在待处理、截图保留；成功后截图立刻删除、不能再处理，并记一条私信通知')

  // 驳回：不退钱，截图删除；没关联押金的申诉不能选退押金
  const plain = await call(u.cookie, '/appeals', 'POST', { kind: 'other', content: '排队排到了但页面一直没显示领取按钮。', images: [JPG] })
  assert.equal(plain.status, 201)
  assert.equal((await call(admin.cookie, `/admin/appeals/${plain.data.id}/resolve`, 'POST', { action: 'approve', resolution: '退', refund: true })).status, 400)
  assert.equal((await call(admin.cookie, `/admin/appeals/${plain.data.id}/resolve`, 'POST', { action: 'reject', resolution: 'x' })).status, 400)
  const before = refunds.length
  assert.equal((await call(admin.cookie, `/admin/appeals/${plain.data.id}/resolve`, 'POST', { action: 'reject', resolution: '截图里看不出问题，请重新说明' })).status, 200)
  assert.equal(refunds.length, before)
  assert.equal(sql('SELECT COUNT(*) n FROM appeal_images WHERE appeal_id = ?', plain.data.id)[0].n, 0)
  assert.equal((await call(u.cookie, '/appeals')).data.appeals.find((a) => a.id === plain.data.id).status, 'rejected')
  console.log('✓ 驳回不退钱、截图立刻删除；没关联押金的申诉不能退押金；处理说明必填')

  // 两个管理员同时点通过：只退一次
  const dep2 = await call(u.cookie, '/appeals', 'POST', { kind: 'deposit', deposit_id: 'ap-dep-2', content: '码放回去了但押金一直没退回来。', images: [PNG] })
  assert.equal(dep2.status, 201)
  const both = await Promise.all([1, 2].map(() => call(admin.cookie, `/admin/appeals/${dep2.data.id}/resolve`, 'POST', { action: 'approve', resolution: '已退回', refund: true })))
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  assert.equal(refunds.filter((r) => r.trade_no === 'T-ap-dep-2').length, 1)
  console.log('✓ 并发点通过只处理、只退款一次')

  // 同一笔押金并发提交：只收一条
  sql(`INSERT INTO relay_deposits(id,user_id,product_key,amount_cents,status,trade_no,created_at,paid_at,updated_at) VALUES
    ('ap-dep-3', ${u.id}, 'appealrelay', 200, 'used', 'T-ap-dep-3', ${t}, ${t}, ${t})`)
  sql("DELETE FROM appeals WHERE user_id = ? AND status IN ('approved', 'rejected')", u.id)
  const race = await Promise.all([1, 2].map(() => call(u.cookie, '/appeals', 'POST', { kind: 'deposit', deposit_id: 'ap-dep-3', content: '码放回去了但押金一直没退回来。', images: [PNG] })))
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409])
  assert.equal(sql("SELECT COUNT(*) n FROM appeals WHERE deposit_id = 'ap-dep-3'")[0].n, 1)
  console.log('✓ 同一笔押金并发提交只收一条')

  // 占住后进程中断（卡在 handling）：10 分钟后可以重新处理；押金其实已经退了就当退成
  const stuck = race.find((r) => r.status === 201).data.id
  sql(`UPDATE appeals SET status = 'handling', handled_at = ${Date.now() - 60_000} WHERE id = '${stuck}'`)
  assert.equal((await call(admin.cookie, `/admin/appeals/${stuck}/resolve`, 'POST', { action: 'approve', resolution: '已退回', refund: true })).status, 409)
  sql(`UPDATE appeals SET handled_at = ${Date.now() - 11 * 60_000} WHERE id = '${stuck}'`)
  sql("UPDATE relay_deposits SET status = 'refunded', refunded_at = updated_at WHERE id = 'ap-dep-3'")
  const n3 = refunds.length
  const recovered = await call(admin.cookie, `/admin/appeals/${stuck}/resolve`, 'POST', { action: 'approve', resolution: '已退回', refund: true })
  assert.equal(recovered.status, 200, JSON.stringify(recovered.data))
  assert.equal(refunds.length, n3)
  const row = sql('SELECT status, refunded FROM appeals WHERE id = ?', stuck)[0]
  assert.equal(row.status, 'approved')
  assert.equal(row.refunded, 1)
  assert.equal(sql('SELECT COUNT(*) n FROM appeal_images WHERE appeal_id = ?', stuck)[0].n, 0)
  console.log('✓ 卡在处理中的申诉 10 分钟后可重新处理；押金已退的不会再退一次')

  // 次数：同时最多 3 条待处理
  for (let i = 0; i < 3; i++) assert.equal((await call(other.cookie, '/appeals', 'POST', { kind: 'other', content: `第 ${i} 条：领到的码打不开注册页面。`, images: [JPG] })).status, 201)
  assert.equal((await call(other.cookie, '/appeals', 'POST', { kind: 'other', content: '第 4 条：领到的码打不开注册页面。', images: [JPG] })).status, 429)
  console.log('✓ 每人同时最多 3 条待处理申诉')
  const appealsCount = (await call(admin.cookie, '/admin/appeals?status=handled')).data.appeals.length
  assert.ok(appealsCount >= 1)
  assert.equal((await call(admin.cookie, '/admin/appeals?status=bad')).status, 400)
  console.log('申诉测试全部通过')
} finally {
  mock.close()
}
