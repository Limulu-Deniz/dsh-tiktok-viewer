import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createScheduler } from '../lib/scheduler.mjs'
import { createDelivery, PresetMissing, FISH_PRESET } from '../lib/delivery.mjs'
import { writeConfig } from '../lib/config.mjs'
import { loadPlan, savePlan, loadFish, stopFile, writePersona, saveFish } from '../lib/state.mjs'
import { newFish, react } from '../lib/fish.mjs'
import { useTmpHome, at, seq } from './helpers.mjs'

const T0 = at(2026, 10, 26, 20, 30)

function rig(t, { cfg = {}, pause = null, deliverFails = 0, random = seq(0, 0.99) } = {}) {
  useTmpHome(t)
  writeConfig({ enabled: true, owner: { handle: 'owner1', name: '小明' }, self: { handle: 'fish1' }, night: { windows: [{ start: '20:00', end: '24:00', wakes: 1 }], skipChance: 0 }, ...cfg })
  const clock = { t: T0 }
  const sent = []
  let fails = deliverFails
  const delivery = { send: async (req) => { if (fails-- > 0) throw new Error('会话投递失败'); sent.push(req) } }
  const logs = []
  const s = createScheduler({ delivery, pauseReason: () => pause, now: () => clock.t, random, log: (m) => logs.push(m), cooldownMs: 8 * 60_000 })
  return { s, clock, sent, logs }
}

test('醒来：投递"你醒了"的提示，占掉窗口名额，记一次醒来，之后不再重复叫', async (t) => {
  const { s, clock, sent } = rig(t)
  await s.tick()
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /你醒了/)
  assert.match(sent[0].text, /tt_status/)
  assert.equal(loadPlan().plan, null, '计划已完成')
  assert.equal(loadFish('小鱼').counters.wakes, 1)
  clock.t += 30 * 60_000
  await s.tick()
  assert.equal(sent.length, 1, '窗口名额用完，不再叫')
})

test('还没到点：不投递，计划留着', async (t) => {
  const { s, clock, sent } = rig(t, { cfg: { night: { windows: [{ start: '22:00', end: '23:00', wakes: 1 }], skipChance: 0 } } })
  await s.tick()
  assert.equal(sent.length, 0)
  const plan = loadPlan().plan
  assert.equal(plan.action, 'wake')
  assert.ok(plan.atMs >= at(2026, 10, 26, 22, 0))
  clock.t = plan.atMs + 1000
  await s.tick()
  assert.equal(sent.length, 1)
})

test('掷到"今天不看"：发的是不看的提示，也记一次（不是醒来）', async (t) => {
  // 第二个随机数是"今天看不看"的骰子：0.1 < skipChance 0.9 → 不看
  const { s, sent } = rig(t, { random: seq(0, 0.1), cfg: { night: { windows: [{ start: '20:00', end: '24:00', wakes: 1 }], skipChance: 0.9 } } })
  await s.tick()
  assert.match(sent[0].text, /今天不看/)
  assert.doesNotMatch(sent[0].text, /tt_feed/)
  assert.equal(loadFish('小鱼').counters.skips, 1)
  assert.equal(loadFish('小鱼').counters.wakes, 0)
})

test('请求保护暂停中：只让鱼整理日记，不叫它去浏览', async (t) => {
  const { s, sent } = rig(t, { pause: '请求已暂停到 21:30（平台提示操作频繁）' })
  await s.tick()
  assert.match(sent[0].text, /请求保护暂停/)
  assert.match(sent[0].text, /只整理本地日记/)
  assert.doesNotMatch(sent[0].text, /tt_feed/)
})

test('总开关关着 / STOP 文件在：不叫醒', async (t) => {
  const off = rig(t, { cfg: { enabled: false } })
  await off.s.tick()
  assert.equal(off.sent.length, 0)
  assert.equal(loadPlan().plan, undefined, '连计划都不排')

  const stop = rig(t)
  fs.mkdirSync(process.env.TT_FISH_HOME, { recursive: true })
  fs.writeFileSync(stopFile(), '')
  await stop.s.tick()
  assert.equal(stop.sent.length, 0)
  fs.rmSync(stopFile())
  await stop.s.tick()
  assert.equal(stop.sent.length, 1, '删掉 STOP 就继续')
})

test('投递失败：不占名额，下一轮重试；成功后才算', async (t) => {
  const { s, sent, logs, clock } = rig(t, { deliverFails: 1 })
  await s.tick()
  assert.equal(sent.length, 0)
  assert.ok(loadPlan().plan, '计划还在')
  assert.equal(loadFish('小鱼').counters.wakes, 0)
  assert.match(s.status().lastError, /会话投递失败/)
  assert.ok(logs.some((l) => /唤醒失败/.test(l)))
  clock.t += 60_000
  await s.tick()
  assert.equal(sent.length, 1)
  assert.equal(s.status().lastError, null)
})

test('歇一歇：刚醒过之后的冷却期里不会再叫（哪怕计划到点了）', async (t) => {
  const { s, clock, sent } = rig(t, { cfg: { night: { windows: [{ start: '20:00', end: '24:00', wakes: 3 }], skipChance: 0, minGapMin: 5 } } })
  await s.tick()
  assert.equal(sent.length, 1)
  clock.t += 3 * 60_000
  await s.tick()
  assert.equal(sent.length, 1, '3 分钟 < 冷却 8 分钟')
  assert.equal(s.status().busy, true)
  clock.t += 6 * 60_000
  await s.tick()
  assert.ok(sent.length >= 1)
})

test('并发的 tick 只会投递一次（单飞）', async (t) => {
  const { s, sent } = rig(t)
  await Promise.all([s.tick(), s.tick(), s.tick()])
  assert.equal(sent.length, 1)
})

test('重启后计划继续：已排好的时刻不会重新抽签', async (t) => {
  const a = rig(t, { cfg: { night: { windows: [{ start: '22:00', end: '23:30', wakes: 1 }], skipChance: 0 } } })
  await a.s.tick()
  const planned = loadPlan().plan
  const b = createScheduler({ delivery: a.delivery ?? { send: async () => {} }, now: () => T0, random: seq(0.0, 0.0) })
  await b.tick()
  assert.deepEqual(loadPlan().plan, planned)
})

test('提示词用的是当下的沉默档位 / 额度 / 人设文件', async (t) => {
  const { s, sent } = rig(t)
  writePersona('# 我是谁\n一条爱看冷知识的鱼')
  saveFish(react(newFish('小鱼', T0 - 30 * 86_400_000), { kind: 'chat', now: T0 - 5 * 86_400_000 }))
  await s.tick()
  assert.match(sent[0].text, /爱看冷知识/)
  assert.match(sent[0].text, /5 天没有回应你了/)
  assert.match(sent[0].text, /今日上限 1/)
})

test('手动"现在就去游一圈"：遵守总开关 / STOP / 冷却，不占生物钟名额', async (t) => {
  const off = rig(t, { cfg: { enabled: false } })
  assert.match((await off.s.wakeNow()).error, /总开关/)

  const { s, sent, clock } = rig(t)
  const r = await s.wakeNow()
  assert.equal(r.ok, true)
  assert.match(sent[0].text, /（手动）/)
  assert.equal(loadPlan().plan, undefined, '没动生物钟')
  assert.match((await s.wakeNow()).error, /歇一会儿/)
  clock.t += 9 * 60_000
  assert.equal((await s.wakeNow()).ok, true)
})

test('手动 wakeNow：STOP 文件在时拒绝', async (t) => {
  const { s } = rig(t)
  fs.mkdirSync(process.env.TT_FISH_HOME, { recursive: true })
  fs.writeFileSync(stopFile(), '')
  assert.match((await s.wakeNow()).error, /STOP/)
})

test('invalidate：丢掉未执行的计划，保留已醒过的历史', async (t) => {
  const { s, clock } = rig(t, { cfg: { night: { windows: [{ start: '22:00', end: '23:00', wakes: 1 }], skipChance: 0 } } })
  await s.tick()
  assert.ok(loadPlan().plan)
  s.invalidate()
  assert.equal(loadPlan().plan, undefined)
  void clock
})

test('tick 绝不抛出（宿主定时器里抛异常会带走整个 DSH）', async (t) => {
  useTmpHome(t)
  writeConfig({ enabled: true })
  const s = createScheduler({ delivery: { send: async () => { throw new Error('炸了') } }, readCfg: () => { throw new Error('读配置炸了') }, log: () => {} })
  await assert.doesNotReject(s.tick())
})

/* ───────── 会话投递 ───────── */

const fakeController = (over = {}) => {
  const calls = { create: [], prompt: [] }
  return {
    calls,
    create: async (r) => { calls.create.push(r); if (over.create) return over.create(r) },
    prompt: async (r, signal) => { calls.prompt.push({ r, signal }); if (over.prompt) return over.prompt(r) },
  }
}

test('投递：用专属预设创建会话；工作目录是专用小目录；首次多带一句恢复记忆；之后不带', async () => {
  const c = fakeController()
  const d = createDelivery({ controller: c, sessionId: () => 'tt-fish', cwd: () => '/tmp/work' })
  await d.send({ requestId: 'r1', text: '第一次' })
  await d.send({ requestId: 'r2', text: '第二次' })
  assert.deepEqual(c.calls.create, [{ sessionId: 'tt-fish', cwd: '/tmp/work', agentPreset: FISH_PRESET }], '只创建一次')
  assert.match(c.calls.prompt[0].r.content[0].text, /先用 fish_diary_read 读两本日记恢复记忆/)
  assert.equal(c.calls.prompt[1].r.content[0].text, '第二次')
  assert.equal(c.calls.prompt[0].r.mode, 'queue')
})

test('投递：预设没注册 → 明确失败，不退回默认预设（那会给鱼整套 shell / 文件工具）', async () => {
  const c = fakeController({ create: () => { throw new Error('unknown agent preset: tt-fish') } })
  const d = createDelivery({ controller: c, sessionId: () => 'tt-fish', cwd: () => '/tmp/w' })
  await assert.rejects(d.send({ requestId: 'r', text: 'x' }), (e) => e instanceof PresetMissing && /dsh plugin add/.test(e.message))
  assert.equal(c.calls.prompt.length, 0, '没有去 prompt')
})

test('投递：会话已存在导致的 create 报错 → 沿用现有会话继续投递', async () => {
  const c = fakeController({ create: () => { throw new Error('session already exists') } })
  const logs = []
  const d = createDelivery({ controller: c, sessionId: () => 'tt-fish', cwd: () => '/tmp/w', log: (m) => logs.push(m) })
  await d.send({ requestId: 'r', text: 'x' })
  assert.equal(c.calls.prompt.length, 1)
  assert.ok(logs.some((l) => /沿用现有会话/.test(l)))
})

test('投递：prompt 失败 → 抛出，下次重新确认会话，且恢复记忆那句还会带上', async () => {
  let fail = true
  const c = fakeController({ prompt: () => { if (fail) { fail = false; throw new Error('网络断了') } } })
  const d = createDelivery({ controller: c, sessionId: () => 'tt-fish', cwd: () => '/tmp/w' })
  await assert.rejects(d.send({ requestId: 'r1', text: 'a' }), /网络断了/)
  await d.send({ requestId: 'r2', text: 'b' })
  assert.equal(c.calls.create.length, 2, '失败后重新确认会话')
  assert.match(c.calls.prompt[1].r.content[0].text, /恢复记忆/, '上次没送达，这次仍算"第一次"')
})

test('投递：并发投递排成一条队，不交叉', async () => {
  const order = []
  const c = fakeController({ prompt: async (r) => { order.push(`start ${r.requestId}`); await new Promise((r2) => setTimeout(r2, 20)); order.push(`end ${r.requestId}`) } })
  const d = createDelivery({ controller: c, sessionId: () => 'tt-fish', cwd: () => '/tmp/w' })
  await Promise.all([d.send({ requestId: 'a', text: '1' }), d.send({ requestId: 'b', text: '2' })])
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b'])
})

test('投递：已取消的信号直接失败', async () => {
  const c = fakeController()
  const d = createDelivery({ controller: c, sessionId: () => 'tt-fish', cwd: () => '/tmp/w' })
  const ac = new AbortController(); ac.abort()
  await assert.rejects(d.send({ requestId: 'r', text: 'x' }, ac.signal))
  assert.equal(c.calls.prompt.length, 0)
})

