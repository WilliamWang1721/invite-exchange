// 论坛私信通知测试（worker/dm.ts）：后台连上发信账号、用户开关、触发器记事件、合并成一条私信、同一个会话里回复、
// 管理员消息、论坛限流后暂停、断开。8802 是假论坛（和微应用测试同一个端口，前后跑，不会同时占用）。
import http from 'node:http'
import assert from 'node:assert/strict'
import { publicEncrypt, constants } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8799'
const origin = new URL(BASE).origin
const API_KEY = 'forum-user-api-key-0123456789abcdef'
let site = ''
let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------- 假论坛 ----------
const posts = []
const deliveries = [] // 微应用通知投递
let nextTopic = 5000
let failNext = null // { status, body } 下一次发帖返回这个
let revoked = 0
const forum = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const send = (s, o) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(o ?? {}))
    const authed = req.headers['user-api-key'] === API_KEY && /^invite-exchange-/.test(req.headers['user-api-client-id'] ?? '')
    if (req.url === '/session/current.json') {
      return authed ? send(200, { current_user: { id: 42, username: 'notify_bot', trust_level: 2 } }) : send(404, { errors: ['not logged in'] })
    }
    if (req.url === '/user-api-key/revoke' && req.method === 'POST') {
      revoked++
      return send(200, { success: 'OK' })
    }
    if (req.url === '/mini-app-api/notification-deliveries' && req.method === 'POST') {
      deliveries.push({ auth: req.headers.authorization, body: JSON.parse(body) })
      return res.writeHead(202).end()
    }
    if (req.url === '/posts.json' && req.method === 'POST') {
      if (!authed) return send(403, { errors: ['bad key'], error_type: 'invalid_access' })
      if (failNext) {
        const f = failNext
        failNext = null
        return send(f.status, f.body)
      }
      const b = JSON.parse(body)
      const topic = b.archetype === 'private_message' ? nextTopic++ : b.topic_id
      posts.push({ ...b, topic, headers: { key: req.headers['user-api-key'], client: req.headers['user-api-client-id'] } })
      return send(200, { id: posts.length, topic_id: topic })
    }
    send(404, {})
  })
})
await new Promise((r) => forum.listen(8802, '127.0.0.1', r))

// ---------- 工具 ----------
const call = async (cookie, path, method = 'GET', body) => {
  const r = await fetch(BASE + '/api' + path, {
    method,
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  return { status: r.status, data: (() => { try { return JSON.parse(text) } catch { return text } })() }
}
const login = async (name) => {
  const r = await fetch(`${BASE}/api/auth/dev-login?u=${name}`, { redirect: 'manual' })
  assert.equal(r.status, 302)
  return r.headers.getSetCookie().map((s) => s.split(';')[0]).join('; ')
}
const wranglerArgs = ['wrangler', 'd1', 'execute', 'invite-exchange', '--local', '-c', 'test/wrangler.test.jsonc', '--persist-to', '.wrangler-test']
// 直接读写库：Node 版用 node:sqlite，Workers 版用 wrangler
async function sql(text) {
  if (process.env.DB_FILE) {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(process.env.DB_FILE)
    try {
      return /^\s*select/i.test(text) ? db.prepare(text).all() : (db.exec(text), [])
    } finally {
      db.close()
    }
  }
  const out = execFileSync('npx', [...wranglerArgs, '--json', '--command', text], { stdio: 'pipe' }).toString()
  return JSON.parse(out)[0]?.results ?? []
}
/** 让后台发一轮，直到假论坛收到满足条件的私信 */
async function runUntil(admin, pred, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const hit = posts.find(pred)
    if (hit) return hit
    await call(admin, '/admin/dm/run', 'POST')
    await sleep(150)
  }
  return posts.find(pred)
}
const feedback = async (cookie, title) => {
  const r = await call(cookie, '/feedback', 'POST', { kind: 'bug', title, content: '这里是一段足够长的反馈内容，用来测试私信。' })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return r.data.id
}

try {
  const admin = await login('admin')
  const a = await login('dm_alice')
  const b = await login('dm_bob')
  // 之前的测试已经触发过很多事件：先全部跳过，免得混进来。发帖间隔、用户间隔设成 0，合并等待保留默认（测试里手动把事件调旧）
  await sql(`UPDATE dm_events SET status = 'skipped', note = 'test' WHERE status = 'pending';
    INSERT INTO settings (key, value) VALUES ('dm_post_gap_ms', '0'), ('dm_user_gap_ms', '0')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;`)
  const age = (name) => sql(`UPDATE dm_events SET created_at = created_at - 600000 WHERE status = 'pending' AND user_id = (SELECT id FROM users WHERE username = '${name}')`)

  // ---------- 没连上 ----------
  {
    const me = await call(a, '/my/dm')
    assert.equal(me.status, 200)
    assert.equal(me.data.ready, false)
    assert.equal(me.data.enabled, true)
    assert.equal(me.data.categories.length, 10)
    assert.ok(me.data.categories.every((c) => me.data.types[c.key] === true), '默认全开')
    assert.equal((await call('', '/my/dm')).status, 401)
    const st = await call(admin, '/admin/dm')
    assert.equal(st.data.connected, false)
    for (const who of ['', a]) {
      assert.ok([401, 403].includes((await call(who, '/admin/dm')).status))
      assert.ok([401, 403].includes((await call(who, '/admin/dm/connect', 'POST')).status))
      assert.ok([401, 403].includes((await call(who, '/admin/dm/message', 'POST', { text: 'hi there' })).status))
    }
    assert.equal((await call(admin, '/admin/dm/message', 'POST', { text: 'hello' })).status, 409)
    ok('没连上时：用户看到默认全开但还没就绪；后台接口只给管理员')
  }

  // ---------- 后台连上发信账号 ----------
  {
    const start = await call(admin, '/admin/dm/connect', 'POST')
    assert.equal(start.status, 200, JSON.stringify(start.data))
    const u = new URL(start.data.url)
    assert.equal(u.origin, 'http://127.0.0.1:8802')
    assert.equal(u.pathname, '/user-api-key/new')
    assert.equal(u.searchParams.get('scopes'), 'write')
    assert.equal(u.searchParams.get('auth_redirect'), null, '不带回调地址，论坛会把结果显示在页面上')
    const pub = u.searchParams.get('public_key')
    const nonce = u.searchParams.get('nonce')
    assert.match(pub, /BEGIN PUBLIC KEY/)
    const enc = (o) => publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(JSON.stringify(o))).toString('base64')

    assert.equal((await call(admin, '/admin/dm/connect/finish', 'POST', { payload: 'not base64 at all' })).status, 400)
    assert.equal((await call(admin, '/admin/dm/connect/finish', 'POST', { payload: enc({ key: API_KEY, nonce: 'wrong', push: false, api: 4 }) })).status, 400)
    // 论坛页面上显示的文字会折行，粘贴时带换行也要能认
    const payload = enc({ key: API_KEY, nonce, push: false, api: 4 }).replace(/(.{60})/g, '$1\n')
    const fin = await call(admin, '/admin/dm/connect/finish', 'POST', { payload })
    assert.equal(fin.status, 200, JSON.stringify(fin.data))
    assert.equal(fin.data.bot, 'notify_bot')
    // 用过一次就不能再用
    assert.equal((await call(admin, '/admin/dm/connect/finish', 'POST', { payload })).status, 400)

    const st = (await call(admin, '/admin/dm')).data
    assert.equal(st.connected, true)
    assert.equal(st.bot, 'notify_bot')
    assert.match(st.site, /^https?:\/\//)
    site = st.site
    const check = await call(admin, '/admin/dm/check', 'POST')
    assert.deepEqual([check.data.ok, check.data.username], [true, 'notify_bot'])
    const creds = (await call(admin, '/admin/credentials')).data
    const list = creds.credentials ?? creds
    assert.equal(list.find((c) => c.key === 'FORUM_PM_API_KEY')?.source, 'admin')
    assert.ok(!JSON.stringify(creds).includes(API_KEY), '后台不回显密钥')
    const me = (await call(a, '/my/dm')).data
    assert.equal(me.ready, true)
    assert.equal(me.bot, 'notify_bot')
    ok('后台生成授权链接、解开论坛给的加密文字、存好密钥并认出发信账号')
  }

  // ---------- 触发器记事件，合并成一条新私信 ----------
  let topic
  {
    const f1 = await feedback(a, '私信测试一号')
    const f2 = await feedback(a, '私信测试二号')
    for (const id of [f1, f2]) assert.equal((await call(admin, `/admin/feedback/${id}/resolve`, 'POST')).status, 200)
    const ev = await sql(`SELECT kind, status FROM dm_events WHERE user_id = (SELECT id FROM users WHERE username = 'dm_alice') ORDER BY id`)
    assert.deepEqual(ev.map((e) => [e.kind, e.status]), [['feedback_resolved', 'pending'], ['feedback_resolved', 'pending']])
    // 还在合并等待期内：不发
    const early = await call(admin, '/admin/dm/run', 'POST')
    assert.equal(early.status, 200)
    assert.ok(!posts.some((p) => p.target_recipients === 'dm_alice'))
    await age('dm_alice')
    const p = await runUntil(admin, (x) => x.target_recipients === 'dm_alice')
    assert.ok(p, '应该发出私信')
    assert.equal(p.archetype, 'private_message')
    assert.equal(p.headers.key, API_KEY)
    assert.match(p.headers.client, /^invite-exchange-/)
    assert.match(p.raw, /^dm\\_alice，你好/, "用户名里的下划线要转义")
    assert.match(p.raw, /私信测试一号/)
    assert.match(p.raw, /私信测试二号/)
    assert.ok(p.raw.includes(`${site}/#mine`), '带网站链接')
    assert.equal(posts.filter((x) => x.target_recipients === 'dm_alice').length, 1, '两件事合成一条')
    topic = p.topic
    const ev2 = await sql(`SELECT status, channel FROM dm_events WHERE user_id = (SELECT id FROM users WHERE username = 'dm_alice')`)
    assert.ok(ev2.every((e) => e.status === 'sent' && e.channel === 'forum'))
    const me = (await call(a, '/my/dm')).data
    assert.equal(me.topic_url, `http://127.0.0.1:8802/t/${topic}`)
    ok('处理反馈触发事件；等一会儿把同一个人的几件事合成一条私信发出去')
  }

  // ---------- 之后都回复在同一个会话里 ----------
  {
    const f3 = await feedback(a, '私信测试三号')
    await call(admin, `/admin/feedback/${f3}/resolve`, 'POST')
    await age('dm_alice')
    const p = await runUntil(admin, (x) => x.topic_id === topic && /三号/.test(x.raw))
    assert.ok(p, '应该回复在原来的会话里')
    assert.equal(p.archetype, undefined)
    assert.equal(posts.filter((x) => x.target_recipients === 'dm_alice').length, 1, '没有再新建会话')
    ok('第二次起回复在同一个私信会话里，不占论坛每天的新私信额度')
  }

  // ---------- 用户关掉某一类 / 总开关 ----------
  {
    const saved = await call(b, '/my/dm', 'POST', { types: { admin: false, nonsense: false } })
    assert.equal(saved.status, 200)
    assert.equal(saved.data.types.admin, false)
    assert.equal(saved.data.types.nonsense, undefined)
    assert.equal((await call(b, '/my/dm', 'POST', 'x')).status, 400)
    const f = await feedback(b, '关掉了不该收到')
    await call(admin, `/admin/feedback/${f}/resolve`, 'POST')
    await age('dm_bob')
    await call(admin, '/admin/dm/run', 'POST')
    const ev = await sql(`SELECT status, note FROM dm_events WHERE kind = 'feedback_resolved' AND user_id = (SELECT id FROM users WHERE username = 'dm_bob')`)
    assert.deepEqual(ev.map((e) => [e.status, e.note]), [['skipped', 'off']])
    assert.ok(!posts.some((p) => p.target_recipients === 'dm_bob'))
    const me = (await call(b, '/my/dm')).data
    assert.equal(me.types.admin, false)
    assert.equal(me.types.queue, true)
    ok('用户关掉的那一类不发，其余照常')
  }

  // ---------- 管理员消息：马上发，不受用户开关影响 ----------
  {
    const r = await call(admin, '/admin/dm/message', 'POST', { username: 'dm_bob', text: '你好，这是一条管理员测试消息' })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.equal(r.data.ok, true)
    assert.equal(r.data.to, 'dm_bob')
    const p = posts.find((x) => x.target_recipients === 'dm_bob')
    assert.ok(p && /管理员测试消息/.test(p.raw))
    assert.equal((await call(admin, '/admin/dm/message', 'POST', { username: 'nobody_here_xyz', text: '你好啊' })).status, 404)
    assert.equal((await call(admin, '/admin/dm/message', 'POST', { text: 'x' })).status, 400)
    ok('管理员消息马上发到对方的会话里；查不到的用户、太短的内容会拒绝')
  }

  // ---------- 论坛限流：全站暂停，过后自动补发 ----------
  {
    failNext = { status: 429, body: { errors: ['slow down'], error_type: 'rate_limit', extras: { wait_seconds: 30 } } }
    const r = await call(admin, '/admin/dm/message', 'POST', { username: 'dm_alice', text: '限流时发的消息' })
    assert.equal(r.status, 200)
    assert.equal(r.data.ok, false)
    assert.equal(r.data.queued, true)
    const st = (await call(admin, '/admin/dm')).data
    assert.ok(st.backoff_until > Date.now() + 20_000, '按论坛说的时间暂停')
    assert.equal(st.pending, 1)
    // 暂停期间不发
    await call(admin, '/admin/dm/run', 'POST')
    assert.ok(!posts.some((p) => /限流时发的消息/.test(p.raw)))
    // 时间到了（这里直接清掉暂停）就补发，还在原来的会话里
    await sql(`DELETE FROM settings WHERE key = 'dm_backoff_until'`)
    const p = await runUntil(admin, (x) => /限流时发的消息/.test(x.raw))
    assert.ok(p)
    assert.equal(p.topic_id, topic)
    ok('论坛限流时全站暂停，不丢消息，恢复后补发')
  }

  // ---------- 用户被论坛拒收：只停这个人一天 ----------
  {
    failNext = { status: 422, body: { errors: ['用户不接收私信'] } }
    await sql(`DELETE FROM dm_threads WHERE user_id = (SELECT id FROM users WHERE username = 'dm_bob')`)
    await call(admin, '/admin/dm/message', 'POST', { username: 'dm_bob', text: '对方不收私信' })
    const me = (await call(b, '/my/dm')).data
    assert.match(me.problem ?? '', /论坛没收下/)
    const st = (await call(admin, '/admin/dm')).data
    assert.ok(!st.backoff_until || st.backoff_until < Date.now(), '不影响别人')
    // 用户改了设置，马上可以再试
    await call(b, '/my/dm', 'POST', { enabled: true })
    assert.equal((await call(b, '/my/dm')).data.problem, null)
    ok('某个用户拒收只停这个人，不影响全站；用户改设置后解除')
  }

  // ---------- 断开 ----------
  {
    const r = await call(admin, '/admin/dm/connect', 'DELETE')
    assert.equal(r.status, 200)
    assert.equal(revoked, 1, '顺手在论坛撤销密钥')
    assert.equal((await call(admin, '/admin/dm')).data.connected, false)
    assert.equal((await call(a, '/my/dm')).data.ready, false)
    ok('断开后撤销论坛密钥，不再发私信')
  }

  // ---------- 微应用通知：通知号没连上时也能发 ----------
  {
    const alice = `(SELECT id FROM users WHERE username = 'dm_alice')`
    const permit = (id, template = 'notice') =>
      sql(`INSERT INTO mapp_notify_permits (id, user_id, token, delivery_url, expires_at, created_at, template)
           VALUES ('${id}', ${alice}, 'tok-${id}', 'http://127.0.0.1:8802/mini-app-api/notification-deliveries', ${Date.now() + 86400000}, ${Date.now()}, '${template}')`)
    await permit('np1')
    const me = (await call(a, '/my/dm')).data
    assert.deepEqual([me.ready, me.forum_ready, me.mapp_permits, me.channel], [true, false, 1, 'auto'])

    const f = await feedback(a, '微应用渠道测试')
    await call(admin, `/admin/feedback/${f}/resolve`, 'POST')
    await sql(`INSERT INTO dm_events (user_id, kind, ref, body, created_at) VALUES (${alice}, 'admin_message', 'm-mapp-1', '后台测试：微应用渠道', ${Date.now()})`)
    await age('dm_alice')
    let d
    for (let i = 0; i < 20 && !d; i++) {
      await call(admin, '/admin/dm/run', 'POST')
      d = deliveries.find((x) => x.auth === 'Bearer tok-np1')
      if (!d) await sleep(150)
    }
    assert.ok(d, '应该用微应用许可投递')
    assert.equal(d.body.params.title, '管理员消息', '急事放进标题')
    assert.match(d.body.params.text, /（1）/)
    assert.match(d.body.params.text, /微应用渠道测试/)
    assert.match(d.body.params.text, /后台测试：微应用渠道/)
    assert.ok(!/[\n*\\\u200b]/.test(d.body.params.text), '纯文本：没有换行、论坛格式和零宽字符')
    assert.deepEqual(d.body.query, { view: 'mine' })
    assert.equal(deliveries.filter((x) => x.auth === 'Bearer tok-np1').length, 1, '两件事合成一条，只用掉一次')
    assert.equal((await call(a, '/my/dm')).data.mapp_permits, 0)
    const ev = await sql(`SELECT DISTINCT channel FROM dm_events WHERE user_id = ${alice} AND status = 'sent' AND done_at > ${Date.now() - 60000}`)
    assert.ok(ev.some((e) => e.channel === 'mapp'))
    assert.equal((await call(admin, '/admin/dm')).data.mapp_sent_24h, 1)

    // 次数用完：事件留着等，不丢
    await sql(`INSERT INTO dm_events (user_id, kind, ref, body, created_at) VALUES (${alice}, 'admin_message', 'm-mapp-2', '等下一次', ${Date.now()})`)
    await call(admin, '/admin/dm/run', 'POST')
    assert.equal(deliveries.length, 1)
    assert.equal((await sql(`SELECT status FROM dm_events WHERE ref = 'm-mapp-2'`))[0].status, 'pending')
    // 补一次就发出去
    await permit('np2')
    for (let i = 0; i < 20 && deliveries.length < 2; i++) {
      await call(admin, '/admin/dm/run', 'POST')
      await sleep(100)
    }
    assert.equal(deliveries[1]?.auth, 'Bearer tok-np2')
    assert.match(deliveries[1].body.params.text, /等下一次/)

    // 发送方式只能是三种之一；选「只用通知号」时不用微应用次数
    assert.equal((await call(a, '/my/dm', 'POST', { channel: 'forum' })).data.channel, 'forum')
    assert.equal((await call(a, '/my/dm', 'POST', { channel: 'bogus' })).data.channel, 'forum')
    await permit('np4')
    await sql(`INSERT INTO dm_events (user_id, kind, ref, body, created_at) VALUES (${alice}, 'admin_message', 'm-mapp-3', '只用通知号', ${Date.now()})`)
    await call(admin, '/admin/dm/run', 'POST')
    assert.ok(!deliveries.some((x) => x.auth === 'Bearer tok-np4'))
    await call(a, '/my/dm', 'POST', { channel: 'auto' })
    await sql(`UPDATE dm_events SET status = 'skipped' WHERE ref = 'm-mapp-3'; DELETE FROM mapp_notify_permits WHERE id = 'np4'`)

    // 后台管理员消息：通知号没连上、对方也没次数时拒绝
    assert.equal((await call(admin, '/admin/dm/message', 'POST', { username: 'dm_bob', text: '你好啊' })).status, 409)
    ok('微应用通知：通知号没连上时用许可发，几件事合成一条纯文本；次数用完就等，补了再发；按用户选的方式走')
  }

  console.log(`dm: ${passed} passed`)
} finally {
  await sql(`DELETE FROM settings WHERE key IN ('dm_post_gap_ms', 'dm_user_gap_ms', 'dm_backoff_until', 'dm_lock_until')`).catch(() => null)
  await new Promise((r) => forum.close(r))
}
