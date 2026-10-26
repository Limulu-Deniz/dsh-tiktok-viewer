import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { apply, name, inject } from '../lib/index.js'
import { setDshHome, dataDir } from '../lib/paths.mjs'
import { writeConfig } from '../lib/config.mjs'
import { useTmpHome } from './helpers.mjs'

const API = Symbol.for('dsh-tiktok-viewer.api')

/** 假的宿主 ctx：记录提供的服务、注册的路由、effect 的清理函数 */
function fakeCtx(t, { connection } = {}) {
  const root = useTmpHome(t)
  const provided = {}
  const routes = []
  const disposers = []
  const ctx = {
    get: (n) => (n === 'dshHomePath' ? (...seg) => path.join(root, ...seg) : n === 'connection' ? connection : undefined),
    provide: (n, v) => { provided[n] = v },
    sessionController: { create: async () => ({}), prompt: async () => ({ accepted: true }) },
    webServer: { register: (r) => { routes.push(r); return () => {} } },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    logger: { info: () => {} },
  }
  t.after(() => { setDshHome(null); for (const d of disposers) d() })
  return { ctx, provided, routes, disposers, root }
}

async function request(handler, { method = 'GET', url = '/dsh-tt/api/state', headers = {} } = {}) {
  const srv = http.createServer((req, res) => handler(req, res))
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, headers })
    const text = await res.text()
    return { status: res.status, text }
  } finally { srv.closeAllConnections?.(); srv.close() }
}

test('插件声明：名字 / 依赖的服务（缺任何一个就停在 pending，不起一半）', () => {
  assert.equal(name, 'tt-fish')
  assert.deepEqual([...inject].sort(), ['connection', 'sessionController', 'webServer'])
})

test('装配：用 DSH 告诉我们的家目录；提供 ttFishApi 服务并在 globalThis 留一份；注册 /dsh-tt/api 前缀路由', (t) => {
  const f = fakeCtx(t, { connection: { requestRejection: () => undefined } })
  // 测试环境用 TT_FISH_HOME 指到了临时目录；这里要验证的是"不靠环境变量，用 DSH 告诉我们的家目录"
  delete process.env.TT_FISH_HOME
  delete process.env.TT_FISH_CONFIG
  delete process.env.DSH_HOME
  apply(f.ctx)
  assert.equal(dataDir(), path.join(f.root, 'tt-fish'), '数据目录在 DSH 家目录下')
  assert.equal(typeof f.provided.ttFishApi.invoke, 'function')
  assert.equal(globalThis[API], f.provided.ttFishApi)
  assert.equal(f.routes.length, 1)
  assert.equal(f.routes[0].kind, 'prefix')
  assert.equal(f.routes[0].path, '/dsh-tt/api')
})

test('卸载：清掉 globalThis 上的服务（只清自己那份），不留定时器', (t) => {
  const f = fakeCtx(t, { connection: { requestRejection: () => undefined } })
  apply(f.ctx)
  assert.ok(globalThis[API])
  for (const d of f.disposers) d()
  assert.equal(globalThis[API], undefined)
  // 别人换上去的不被我们删
  const other = {}
  globalThis[API] = other
  for (const d of f.disposers) d()
  assert.equal(globalThis[API], other)
  delete globalThis[API]
})

test('信任栅栏：放行 → 走到路由，返回设置页要的状态', async (t) => {
  const f = fakeCtx(t, { connection: { requestRejection: () => undefined } })
  writeConfig({ owner: { handle: 'o1' } })
  apply(f.ctx)
  const r = await request(f.routes[0].handler)
  assert.equal(r.status, 200)
  assert.equal(JSON.parse(r.text).config.owner.handle, 'o1')
})

test('信任栅栏：拒绝（401 / 403 / true）→ 原样拒绝，路由一个字都不处理', async (t) => {
  for (const verdict of [401, 403, true, 'whatever']) {
    const f = fakeCtx(t, { connection: { requestRejection: () => verdict } })
    apply(f.ctx)
    const r = await request(f.routes[0].handler)
    assert.equal(r.status, typeof verdict === 'number' ? verdict : 403, String(verdict))
    assert.equal(r.text, '', '没有任何数据')
    for (const d of f.disposers) d()
  }
})

test('信任栅栏：校验函数抛错 → 按拒绝处理（fail-closed）', async (t) => {
  const f = fakeCtx(t, { connection: { requestRejection: () => { throw new Error('boom') } } })
  apply(f.ctx)
  const r = await request(f.routes[0].handler)
  assert.equal(r.status, 403)
  assert.equal(r.text, '')
})

test('信任栅栏：栅栏服务不存在 / 没有 requestRejection → 503 拒绝（绝不放行）', async (t) => {
  for (const connection of [undefined, {}, { requestRejection: 'nope' }]) {
    const f = fakeCtx(t, { connection })
    apply(f.ctx)
    const r = await request(f.routes[0].handler)
    assert.equal(r.status, 503, JSON.stringify(connection))
    assert.match(r.text, /fail-closed/)
    assert.doesNotMatch(r.text, /"config"/)
    for (const d of f.disposers) d()
  }
})

test('信任栅栏：写操作同样要过栅栏（拒绝时配置不会被改）', async (t) => {
  const f = fakeCtx(t, { connection: { requestRejection: () => 401 } })
  apply(f.ctx)
  const r = await request(f.routes[0].handler, { method: 'POST', url: '/dsh-tt/api/config', headers: { 'content-type': 'application/json' } })
  assert.equal(r.status, 401)
  const { readConfig } = await import('../lib/config.mjs')
  assert.equal(readConfig().enabled, false)
})

test('拿不到家目录服务时：退回环境变量 / ~/.dsh，不抛错', (t) => {
  const root = useTmpHome(t)
  const routes = []
  const ctx = {
    get: () => undefined, provide() {}, sessionController: {}, webServer: { register: (r) => { routes.push(r); return () => {} } },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') t.after(d) }, logger: {},
  }
  assert.doesNotThrow(() => apply(ctx))
  assert.ok(dataDir().startsWith(root))
  setDshHome(null)
})
