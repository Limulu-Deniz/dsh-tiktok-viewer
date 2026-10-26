import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RpcClient, RpcError } from '../lib/rpc.mjs'
import { writeConfig } from '../lib/config.mjs'
import { useTmpHome } from './helpers.mjs'
import { findChrome } from './mock-site.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.join(HERE, '..', 'driver', 'server.mjs')

/** 一个假驱动：行为由 method 名决定，用来测客户端对各种情况的反应 */
function fakeDriver(root) {
  const file = path.join(root, 'fake-driver.mjs')
  fs.writeFileSync(file, `
import readline from 'node:readline'
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
process.stdout.write('some library printing garbage to stdout\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'echo') return send({ id, result: { got: params } })
  if (method === 'fail') return send({ id, error: { message: '驱动说不行' } })
  if (method === 'slow') return setTimeout(() => send({ id, result: 'late' }), 3000)
  if (method === 'die') { process.stderr.write('boom: about to crash\\n'); process.exit(7) }
  if (method === 'pid') return send({ id, result: process.pid })
})
`)
  return file
}

const client = (t, file, over = {}) => {
  const c = new RpcClient({ args: [file], ...over })
  t.after(() => c.stop())
  return c
}

test('RPC：调用得到结果；stdout 里的非协议行被忽略', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  assert.deepEqual(await c.call('echo', { a: 1 }), { got: { a: 1 } })
  assert.deepEqual(await c.call('echo', { b: 2 }), { got: { b: 2 } })
})

test('RPC：驱动返回 error → RpcError(DRIVER)，带驱动给的原话', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  await assert.rejects(c.call('fail'), (e) => e instanceof RpcError && e.code === 'DRIVER' && /驱动说不行/.test(e.message))
})

test('RPC：并发调用各拿各的结果', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  const rs = await Promise.all([1, 2, 3, 4, 5].map((n) => c.call('echo', { n })))
  assert.deepEqual(rs.map((r) => r.got.n), [1, 2, 3, 4, 5])
})

test('RPC：超时就失败，不无限等', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  await assert.rejects(c.call('slow', {}, { timeoutMs: 300 }), (e) => e.code === 'TIMEOUT')
})

test('RPC：可以取消；已取消的信号一进来就失败', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  const ac = new AbortController()
  const p = c.call('slow', {}, { signal: ac.signal, timeoutMs: 10_000 })
  setTimeout(() => ac.abort(), 100)
  await assert.rejects(p, (e) => e.code === 'ABORTED')
  const pre = new AbortController(); pre.abort()
  await assert.rejects(c.call('echo', {}, { signal: pre.signal }), (e) => e.code === 'ABORTED')
})

test('RPC：驱动崩了，挂起的请求立刻失败（带 stderr 里的原因）；下一次调用自动重新拉起', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  const pid1 = await c.call('pid')
  const started = Date.now()
  await assert.rejects(c.call('die', {}, { timeoutMs: 20_000 }), (e) => e.code === 'DRIVER_EXIT' && /boom/.test(e.message))
  assert.ok(Date.now() - started < 5000, '不是干等超时')
  assert.equal(c.running, false)
  const pid2 = await c.call('pid')
  assert.notEqual(pid1, pid2, '换了一个新进程')
  assert.deepEqual(await c.call('echo', { ok: 1 }), { got: { ok: 1 } })
})

test('RPC：stop() 之后进程退出，再调用会重新拉起', async (t) => {
  const root = useTmpHome(t)
  const c = client(t, fakeDriver(root))
  const pid1 = await c.call('pid')
  c.stop()
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(c.running, false)
  assert.notEqual(await c.call('pid'), pid1)
})

test('RPC：拉不起来（命令不存在）→ 立刻失败而不是挂着', async (t) => {
  const c = new RpcClient({ command: '/nonexistent/node-binary', args: [] })
  t.after(() => c.stop())
  await assert.rejects(c.call('echo', {}, { timeoutMs: 3000 }), (e) => e instanceof RpcError)
})

/* ───────── 真实的驱动进程（冒烟）：协议、从配置起浏览器、孤儿保护 ───────── */

const CHROME = findChrome()
const maybe = CHROME ? test : test.skip

maybe('真实驱动：ping / 未知方法 / 保护层状态 / 从配置起浏览器并报告没登录', { timeout: 60_000 }, async (t) => {
  useTmpHome(t)
  writeConfig({ browser: { channel: 'chromium', executablePath: CHROME, headless: true } })
  const c = new RpcClient({ args: [SERVER] })
  t.after(() => c.stop())

  const ping = await c.call('ping')
  assert.equal(ping.ok, true)
  assert.ok(ping.pid > 0)

  await assert.rejects(c.call('rm -rf'), (e) => e.code === 'DRIVER' && /未知方法/.test(e.message))
  await assert.rejects(c.call('constructor'), (e) => /未知方法/.test(e.message), '原型链上的名字也不能被当成方法')

  const st = await c.call('trafficStatus')
  assert.equal(st.ok, true)
  assert.equal(st.paused, false)

  const who = await c.call('whoami')
  assert.equal(who.ok, true)
  assert.equal(who.loggedIn, false)
  assert.match(who.hint, /扫码登录/)

  const feed = await c.call('feed', { n: 3 })
  assert.equal(feed.code, 'NOT_LOGGED_IN')
})

maybe('真实驱动：宿主断开（stdin 关闭）后驱动自己退出，不留孤儿浏览器', { timeout: 60_000 }, async (t) => {
  useTmpHome(t)
  writeConfig({ browser: { channel: 'chromium', executablePath: CHROME, headless: true } })
  const c = new RpcClient({ args: [SERVER] })
  const { pid } = await c.call('ping')
  await c.call('whoami') // 把浏览器拉起来
  c.proc.stdin.end()
  const deadline = Date.now() + 15_000
  let alive = true
  while (alive && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200))
    try { process.kill(pid, 0) } catch { alive = false }
  }
  assert.equal(alive, false, '驱动进程应该已经退出')
})
