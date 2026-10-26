import test from 'node:test'
import assert from 'node:assert/strict'
import { createTrafficGuard, TrafficError } from '../lib/traffic.mjs'
import { useTmpHome, at } from './helpers.mjs'

/**
 * 可控时钟：sleep 不真睡，只记录并（默认）推进时间，这样"等多久"可以被断言。
 * advance=false 时时钟纹丝不动——用来制造"几个请求同一时刻到达"。
 */
function rig(t, over = {}, { advance = true } = {}) {
  const root = useTmpHome(t)
  const clock = { t: at(2026, 10, 26, 21, 0) }
  const slept = []
  const risk = { minGapMs: 2000, readHourly: 100, readDaily: 1000, writeHourly: 6, writeDaily: 12, writeGapSec: 180, ...over }
  const guard = createTrafficGuard({
    dir: root,
    settings: () => risk,
    now: () => clock.t,
    sleep: async (ms) => { slept.push(ms); if (advance) clock.t += ms },
  })
  return { guard, clock, slept, risk }
}

const rejects = (p, pred) => assert.rejects(p, pred)

test('读：两次操作之间按最小间隔排队（睡眠由保护层做）', async (t) => {
  const { guard, slept } = rig(t)
  await guard.acquire({ kind: 'read' })
  await guard.acquire({ kind: 'read' })
  await guard.acquire({ kind: 'read' })
  assert.deepEqual(slept.filter((x) => x > 0), [2000, 2000]) // 第 1 次不用等，后两次各等一个间隔
})

test('读预算：每小时用完就拒绝，过了一小时恢复', async (t) => {
  const { guard, clock } = rig(t, { readHourly: 3, minGapMs: 1500 })
  for (let i = 0; i < 3; i += 1) await guard.acquire({ kind: 'read' })
  await rejects(guard.acquire({ kind: 'read' }), (e) => e instanceof TrafficError && /读取预算/.test(e.message))
  clock.t += 3_600_001
  await guard.acquire({ kind: 'read' }) // 新的一小时
})

test('读预算：每天的上限独立于每小时', async (t) => {
  const { guard, clock } = rig(t, { readDaily: 2, readHourly: 100 })
  await guard.acquire({ kind: 'read' })
  await guard.acquire({ kind: 'read' })
  clock.t += 2 * 3_600_000 // 过了小时窗口，但还在同一天
  await rejects(guard.acquire({ kind: 'read' }), /读取预算/)
  clock.t += 24 * 3_600_000
  await guard.acquire({ kind: 'read' })
})

test('写：冷却中直接报错；愿意等就睡到冷却结束再发', async (t) => {
  const { guard, slept } = rig(t, { writeGapSec: 180 })
  await guard.acquire({ kind: 'write', opId: 'a' })
  await rejects(guard.acquire({ kind: 'write', opId: 'b' }), /冷却/)
  await guard.acquire({ kind: 'write', opId: 'b', waitWriteMs: 180_000 })
  assert.ok(slept.some((ms) => ms >= 170_000 && ms <= 180_000), `应睡满冷却：${slept}`)
})

test('写：愿意等的时间不够长就不等了', async (t) => {
  const { guard } = rig(t, { writeGapSec: 180 })
  await guard.acquire({ kind: 'write', opId: 'a' })
  await rejects(guard.acquire({ kind: 'write', opId: 'b', waitWriteMs: 10_000 }), /冷却/)
})

test('写预算：每小时 / 每天用完就拒绝', async (t) => {
  const { guard, clock } = rig(t, { writeHourly: 2, writeDaily: 3, writeGapSec: 60 })
  await guard.acquire({ kind: 'write', opId: '1' })
  clock.t += 61_000
  await guard.acquire({ kind: 'write', opId: '2' })
  clock.t += 61_000
  await rejects(guard.acquire({ kind: 'write', opId: '3' }), /写操作预算/)
  clock.t += 3_600_000 // 新的一小时，但今天已经 2 次，再 1 次到顶
  await guard.acquire({ kind: 'write', opId: '3' })
  clock.t += 3_600_000
  await rejects(guard.acquire({ kind: 'write', opId: '4' }), /写操作预算/)
})

test('写：同一个 opId 不能重复提交（防重复发送）', async (t) => {
  const { guard, clock } = rig(t)
  await guard.acquire({ kind: 'write', opId: 'dm:v1' })
  await guard.settle({ kind: 'write', opId: 'dm:v1', write: 'confirmed' })
  clock.t += 600_000
  await rejects(guard.acquire({ kind: 'write', opId: 'dm:v1' }), (e) => e.duplicate === true)
})

test('写：确定没发出去（not-sent）才允许重试；结果不确定（unknown）不允许自动重发', async (t) => {
  const { guard, clock } = rig(t)
  await guard.acquire({ kind: 'write', opId: 'x' })
  await guard.settle({ kind: 'write', opId: 'x', write: 'not-sent' })
  clock.t += 200_000
  await guard.acquire({ kind: 'write', opId: 'x' }) // 没发出去 → 可以再来

  await guard.settle({ kind: 'write', opId: 'x', write: 'unknown', detail: '点了发送但没看到成功' })
  clock.t += 200_000
  await rejects(guard.acquire({ kind: 'write', opId: 'x' }), (e) => e.duplicate === true)
  assert.equal(guard.status().unknownOps.length, 1)

  await guard.resolve('x', 'not-sent') // 人工核实确实没发
  clock.t += 200_000
  await guard.acquire({ kind: 'write', opId: 'x' })
})

test('写：从未收尾的预约（进程崩了）也算待核查，不会被悄悄忽略', async (t) => {
  const { guard, clock } = rig(t)
  await guard.acquire({ kind: 'write', opId: 'crashed' }) // 之后没有 settle
  clock.t += 200_000
  await rejects(guard.acquire({ kind: 'write', opId: 'crashed' }), (e) => e.duplicate === true)
  assert.equal(guard.status().unknownOps[0].status, 'pending')
  await assert.rejects(guard.resolve('nope', 'confirmed'), /找不到/)
  await assert.rejects(guard.resolve('crashed', 'maybe'), /outcome/)
})

test('撞限流：暂停 5 分钟，期间所有操作都被拒；到点自动恢复', async (t) => {
  const { guard, clock } = rig(t)
  await guard.acquire({ kind: 'read' })
  await guard.settle({ kind: 'read', signal: 'risk', detail: '平台提示操作频繁' })
  const reason = guard.pauseReason()
  assert.match(reason, /暂停/)
  await rejects(guard.acquire({ kind: 'read' }), (e) => e.until > clock.t)
  await rejects(guard.acquire({ kind: 'write', opId: 'x' }), /暂停/)
  assert.equal(guard.status().paused, true)
  clock.t += 5 * 60_000 + 1
  assert.equal(guard.pauseReason(), null)
  await guard.acquire({ kind: 'read' })
})

test('连续撞限流：退避 5 → 10 → 20 → 30 分钟（封顶）', async (t) => {
  const { guard, clock } = rig(t)
  const expect = [5, 10, 20, 30, 30]
  for (const minutes of expect) {
    clock.t += 31 * 60_000 // 上一次暂停已结束，但还没"风平浪静"够久
    await guard.settle({ signal: 'risk' })
    const until = guard.status().until
    assert.equal(Math.round((until - clock.t) / 60_000), minutes)
  }
})

test('风平浪静半小时后，退避从头算', async (t) => {
  const { guard, clock } = rig(t)
  await guard.settle({ signal: 'risk' })
  clock.t += 6 * 60_000
  await guard.settle({ signal: 'risk' })
  assert.equal(guard.status().streak, 2)
  clock.t += 60 * 60_000
  await guard.settle({}) // 一次正常的收尾
  assert.equal(guard.status().streak, 0)
})

test('撞到登录 / 验证码：进入人工处理，不自己恢复，只有 resume 才继续', async (t) => {
  const { guard, clock } = rig(t)
  await guard.settle({ signal: 'manual', detail: '出现滑块验证' })
  clock.t += 7 * 24 * 3_600_000 // 一周后也不会自己好
  await rejects(guard.acquire({ kind: 'read' }), (e) => e.manual === true && /滑块验证/.test(e.message))
  assert.deepEqual(guard.status().manual.reason, '出现滑块验证')
  await guard.resume()
  assert.equal(guard.pauseReason(), null)
  await guard.acquire({ kind: 'read' })
})

test('排队过长直接拒绝，不无限堆积', async (t) => {
  // 间隔 20 秒：同一时刻到达的三个请求会排到 +0、+20s、+40s；+40s 超过 30 秒的队列上限
  const { guard } = rig(t, { minGapMs: 20_000, readHourly: 100 }, { advance: false })
  const results = await Promise.allSettled([
    guard.acquire({ kind: 'read' }),
    guard.acquire({ kind: 'read' }),
    guard.acquire({ kind: 'read' }),
  ])
  const rejected = results.filter((r) => r.status === 'rejected')
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2)
  assert.equal(rejected.length, 1)
  assert.match(rejected[0].reason.message, /队列已满/)
  assert.equal(guard.status().read.hour, 2, '被拒的那次不计入预算')
})

test('并发预约：计数不丢、不损坏状态文件', async (t) => {
  const { guard } = rig(t, { readHourly: 100, minGapMs: 1500 })
  await Promise.all(Array.from({ length: 12 }, () => guard.acquire({ kind: 'read' })))
  assert.equal(guard.status().read.hour, 12)
  assert.equal(guard.status().read.day, 12)
})

test('状态快照：预算上限和已用量', async (t) => {
  const { guard } = rig(t, { readHourly: 50, writeHourly: 4 })
  await guard.acquire({ kind: 'read' })
  await guard.acquire({ kind: 'write', opId: 'z' })
  const s = guard.status()
  assert.equal(s.read.hourMax, 50)
  assert.equal(s.write.hourMax, 4)
  assert.equal(s.write.hour, 1)
  assert.equal(s.paused, false)
})

test('状态文件损坏：宁停勿错，抛出可读的错误而不是继续放行', async (t) => {
  const { guard } = rig(t)
  const fs = await import('node:fs')
  const path = await import('node:path')
  fs.mkdirSync(process.env.TT_FISH_HOME, { recursive: true })
  fs.writeFileSync(path.join(process.env.TT_FISH_HOME, 'traffic-state.json'), '{ broken')
  const g2 = createTrafficGuard({ dir: process.env.TT_FISH_HOME, settings: () => ({ minGapMs: 1500, readHourly: 10, readDaily: 10, writeHourly: 1, writeDaily: 1, writeGapSec: 60 }) })
  await assert.rejects(g2.acquire({ kind: 'read' }), /状态文件损坏/)
})

test('缺少 settings 直接报错，不带默认值悄悄运行', () => {
  assert.throws(() => createTrafficGuard({ dir: '/tmp/x' }), /settings/)
})
