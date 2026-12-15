import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { createRoutes } from '../lib/routes.mjs'
import { writeConfig, readConfig } from '../lib/config.mjs'
import { loadLedger, saveLedger, addCatch, normalizeLedger } from '../lib/ledger.mjs'
import { loadFish, stopFile, isStopped, readPersona, PERSONA_MAX } from '../lib/state.mjs'
import { dataFile } from '../lib/paths.mjs'
import { useTmpHome, at } from './helpers.mjs'

const NOW = at(2026, 10, 26, 21, 30)

async function serve(t, over = {}) {
  useTmpHome(t)
  writeConfig({ owner: { handle: 'owner1', name: '小明' }, self: { handle: 'fish1' } })
  const calls = { rpc: [], invalidate: 0, resume: 0, resolve: [], wake: 0 }
  const rpc = {
    running: true,
    call: async (method, params) => { calls.rpc.push({ method, params }); return over.rpc?.[method] ?? { ok: true, method } },
  }
  const scheduler = {
    status: () => ({ enabled: readConfig().enabled, stopped: isStopped(), busy: false, next: null, lastWake: null, lastError: null }),
    invalidate: () => { calls.invalidate += 1 },
    wakeNow: async () => { calls.wake += 1; return { ok: true } },
  }
  const guard = {
    status: () => ({ paused: false, read: { day: 1, dayMax: 100 }, write: { day: 0, dayMax: 12 } }),
    resume: async () => { calls.resume += 1 },
    resolve: async (id, outcome) => { calls.resolve.push([id, outcome]); if (id === 'nope') throw new Error('找不到这个操作 ID') },
  }
  const routes = createRoutes({ scheduler, rpc, guard, now: () => NOW, fetchImpl: over.fetchImpl })
  const PREFIX = '/dsh-tt/api'
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    routes.handle(req, res, url, url.pathname.slice(PREFIX.length) || '/')
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => { srv.closeAllConnections?.(); srv.close() })
  const base = `http://127.0.0.1:${srv.address().port}${PREFIX}`
  const call = async (method, path, body, raw) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
    return { status: r.status, body: await r.json() }
  }
  return { call, calls }
}

test('GET /state：配置、通道、鱼、调度、保护层、鱼获、路径都在；不含任何凭据', async (t) => {
  const { call } = await serve(t)
  let l = addCatch(normalizeLedger(), { id: 'v1', platform: 'douyin', title: '标题', tags: ['猫'] }, NOW)
  saveLedger(l, NOW)
  const r = await call('GET', '/state')
  assert.equal(r.status, 200)
  const s = r.body
  assert.equal(s.ok, true)
  assert.equal(s.config.platform, 'douyin')
  assert.deepEqual(s.channel, { via: 'dm', reason: '' })
  assert.equal(s.mention, '@小明')
  assert.equal(s.platforms.tiktok, 'TikTok')
  assert.equal(s.fish.silence.band, 'normal')
  for (const gone of ['xp', 'stage', 'mood', 'hunger']) assert.equal(gone in s.fish, false, gone)
  assert.equal(s.scheduler.enabled, false)
  assert.equal(s.traffic.read.dayMax, 100)
  assert.equal(s.catches[0].id, 'v1')
  assert.equal(s.driver.running, true)
  assert.ok(s.paths.data.endsWith('data') && s.paths.config.endsWith('tt-fish.config.json') && s.paths.overrides.endsWith('platform-overrides.json'))
  // presets 是写给设置页看的静态说明（里面的示例地址带 access_token= 字样），不是凭据；其余部分一个凭据字眼都不该有
  const { presets: _presets, ...notifyState } = s.notify
  assert.ok(!/cookie|password|sessionid|token/i.test(JSON.stringify({ ...s, notify: notifyState })), '不出现任何凭据字眼')
})

test('GET /state：鱼获按时间倒序、最多 40 条', async (t) => {
  const { call } = await serve(t)
  let l = normalizeLedger()
  for (let i = 0; i < 60; i += 1) l = addCatch(l, { id: `v${i}`, platform: 'douyin', title: `t${i}` }, NOW + i)
  saveLedger(l, NOW + 100)
  const s = (await call('GET', '/state')).body
  assert.equal(s.catches.length, 40)
  assert.equal(s.catches[0].id, 'v59')
})

test('POST /config：合并、钳制、给出警告；没动作息就不重排计划', async (t) => {
  const { call, calls } = await serve(t)
  const r = await call('POST', '/config', { enabled: true, risk: { minGapMs: 1 }, share: { dailyMax: 5, minScore: 99 }, bogus: 'x' })
  assert.equal(r.status, 200)
  assert.equal(r.body.config.enabled, true)
  assert.equal(r.body.config.risk.minGapMs, 1500)
  assert.equal(r.body.config.share.minScore, 20)
  assert.ok(r.body.warnings.some((w) => /刷量/.test(w)))
  assert.equal(r.body.config.owner.handle, 'owner1', '没传的字段保持原样')
  assert.equal(readConfig().enabled, true, '真的落盘了')
  assert.equal(readConfig().bogus, undefined)
  assert.equal(calls.invalidate, 0)
})

test('POST /config：改了作息才重排计划；换了平台 / 浏览器设置才关浏览器', async (t) => {
  const { call, calls } = await serve(t)
  await call('POST', '/config', { night: { windows: [{ start: '21:00', end: '23:00', wakes: 2 }] } })
  assert.equal(calls.invalidate, 1)
  assert.equal(calls.rpc.filter((c) => c.method === 'closeBrowser').length, 0)
  await call('POST', '/config', { platform: 'tiktok' })
  assert.equal(calls.rpc.filter((c) => c.method === 'closeBrowser').length, 1)
  await call('POST', '/config', { persona: { name: '阿鱼' } })
  assert.equal(calls.rpc.filter((c) => c.method === 'closeBrowser').length, 1, '改人设不关浏览器')
})

test('POST /config：同号时给出警告', async (t) => {
  const { call } = await serve(t)
  const r = await call('POST', '/config', { self: { handle: 'owner1' } })
  assert.ok(r.body.warnings.some((w) => /同一个号/.test(w)))
  assert.equal((await call('GET', '/state')).body.channel.via, 'none')
})

test('登录相关：都转给驱动，原样返回驱动的结果', async (t) => {
  const { call, calls } = await serve(t, { rpc: { whoami: { ok: true, loggedIn: true }, selftest: { ok: true, checks: [] } } })
  assert.equal((await call('POST', '/login/open')).body.method, 'openLogin')
  assert.equal((await call('GET', '/login/status')).body.loggedIn, true)
  assert.equal((await call('POST', '/login/close')).body.method, 'closeBrowser')
  assert.deepEqual((await call('POST', '/selftest')).body, { ok: true, checks: [] })
  assert.deepEqual(calls.rpc.map((c) => c.method), ['openLogin', 'whoami', 'closeBrowser', 'selftest'])
})

test('驱动不可用：不抛 500，给出结构化的失败', async (t) => {
  const { call } = await serve(t)
  // 重新造一个会抛错的 rpc
  const routes = createRoutes({
    scheduler: { status: () => ({}), invalidate() {}, wakeNow: async () => ({ ok: true }) },
    rpc: { running: false, call: async () => { throw Object.assign(new Error('驱动进程退出了'), { code: 'DRIVER_EXIT' }) } },
    guard: { status: () => ({}) },
  })
  const srv = http.createServer((req, res) => routes.handle(req, res, new URL(req.url, 'http://x'), '/login/status'))
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => { srv.closeAllConnections?.(); srv.close() })
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/`).then((x) => x.json())
  assert.equal(r.ok, false)
  assert.equal(r.code, 'DRIVER_DRIVER_EXIT')
  assert.match(r.error, /驱动进程退出了/)
  void call
})

test('POST /wake / traffic：走调度器和保护层；核对不存在的操作返回错误而不是 500', async (t) => {
  const { call, calls } = await serve(t)
  assert.deepEqual((await call('POST', '/wake')).body, { ok: true })
  assert.equal(calls.wake, 1)
  assert.equal((await call('POST', '/traffic/resume')).body.ok, true)
  assert.equal(calls.resume, 1)
  assert.equal((await call('POST', '/traffic/resolve', { opId: 'x1', outcome: 'confirmed' })).body.ok, true)
  assert.deepEqual(calls.resolve[0], ['x1', 'confirmed'])
  const bad = await call('POST', '/traffic/resolve', { opId: 'nope', outcome: 'confirmed' })
  assert.equal(bad.status, 200)
  assert.equal(bad.body.ok, false)
  assert.match(bad.body.error, /找不到/)
})

test('POST /feedback：👍 强化标签并记到鱼获；kind 不对被拒', async (t) => {
  const { call } = await serve(t)
  saveLedger(addCatch(normalizeLedger(), { id: 'v1', platform: 'douyin', title: 't', tags: ['修理'] }, NOW), NOW)
  assert.equal((await call('POST', '/feedback', { id: 'v1', kind: 'like' })).body.ok, true)
  assert.ok(loadFish().learned['修理'] > 0)
  assert.equal(loadLedger().catches[0].feedback, 'like')
  assert.equal((await call('POST', '/feedback', { id: 'v1', kind: 'dislike' })).body.ok, true)
  assert.equal(loadLedger().catches[0].feedback, 'dislike')
  assert.equal((await call('POST', '/feedback', { id: 'v1', kind: 'asked' })).body.ok, false, '设置页只能点赞 / 否定')
  assert.equal((await call('POST', '/feedback', { id: 'v1' })).body.ok, false)
})

test('日记：按种类读；种类不对按 owner', async (t) => {
  const { call } = await serve(t)
  const { appendDiary } = await import('../lib/diary.mjs')
  appendDiary('owner', '给你的信', NOW)
  appendDiary('private', '给自己的', NOW)
  assert.match((await call('GET', '/diary?kind=owner')).body.text, /给你的信/)
  assert.match((await call('GET', '/diary?kind=private')).body.text, /给自己的/)
  assert.match((await call('GET', '/diary?kind=evil')).body.text, /给你的信/)
})

test('人设：读写；超长被拒；清空 = 删除文件', async (t) => {
  const { call } = await serve(t)
  assert.equal((await call('POST', '/persona', { text: '# 我是谁\n一条鱼' })).body.ok, true)
  assert.equal((await call('GET', '/persona')).body.text, '# 我是谁\n一条鱼')
  assert.equal(readPersona(), '# 我是谁\n一条鱼')
  const big = await call('POST', '/persona', { text: 'x'.repeat(PERSONA_MAX + 1) })
  assert.equal(big.body.ok, false)
  assert.equal((await call('POST', '/persona', { text: '   ' })).body.ok, true)
  assert.equal(fs.existsSync(dataFile('persona.md')), false)
})

test('选择器覆盖：合法的落盘并回报警告；坏 JSON / 非对象 / 过大被拒且不落盘', async (t) => {
  const { call } = await serve(t)
  assert.equal((await call('GET', '/overrides')).body.text, '{}')
  const ok = await call('POST', '/overrides', { text: JSON.stringify({ douyin: { selectors: { profileMessage: ['button.dm'], nonsense: ['x'] } }, weibo: {} }) })
  assert.equal(ok.body.ok, true)
  assert.ok(ok.body.warnings.some((w) => /未知的选择器名：nonsense/.test(w)))
  assert.ok(ok.body.warnings.some((w) => /未知的平台：weibo/.test(w)))
  assert.match((await call('GET', '/overrides')).body.text, /button\.dm/)
  const saved = fs.readFileSync(dataFile('platform-overrides.json'), 'utf8')
  for (const text of ['{ broken', '[1,2]', '"str"', 'x'.repeat(21_000)]) {
    const r = await call('POST', '/overrides', { text })
    assert.equal(r.body.ok, false, text.slice(0, 20))
  }
  assert.equal(fs.readFileSync(dataFile('platform-overrides.json'), 'utf8'), saved, '被拒的不会覆盖已有文件')
})

test('紧急停手：放 / 删 STOP 文件', async (t) => {
  const { call } = await serve(t)
  assert.deepEqual((await call('POST', '/stop', { stopped: true })).body, { ok: true, stopped: true })
  assert.ok(fs.existsSync(stopFile()))
  assert.equal((await call('GET', '/state')).body.scheduler.stopped, true)
  assert.deepEqual((await call('POST', '/stop', { stopped: false })).body, { ok: true, stopped: false })
  assert.ok(!fs.existsSync(stopFile()))
})

test('路由：不存在 404、方法不对 405、坏 JSON 400、请求体过大 413；原型链上的名字不是路由', async (t) => {
  const { call } = await serve(t)
  assert.equal((await call('GET', '/nope')).status, 404)
  assert.equal((await call('GET', '/wake')).status, 405)
  assert.equal((await call('POST', '/state')).status, 405)
  assert.equal((await call('GET', '/constructor')).status, 404)
  assert.equal((await call('GET', '/__proto__')).status, 404)
  const bad = await call('POST', '/config', undefined, '{ not json')
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /JSON/)
  const big = await call('POST', '/persona', undefined, JSON.stringify({ text: 'x'.repeat(200_000) })).catch((e) => ({ status: 'closed', e }))
  assert.ok(big.status === 413 || big.status === 'closed', `过大请求被拒：${big.status}`)
})
