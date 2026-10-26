import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHHMM, windowsOf, occurrences, inWindow, makePlan, completePlan, historyOf, isPending } from '../lib/planner.mjs'
import { at, seq } from './helpers.mjs'

const night = (over = {}) => ({ windows: [{ start: '20:00', end: '24:00', wakes: 1 }], skipChance: 0.3, minGapMin: 15, maxVideos: 5, ...over })
const MIN = 60_000

test('时间解析：24:00 合法，非法抛错', () => {
  assert.equal(parseHHMM('24:00'), 1440)
  assert.equal(parseHHMM('7:05'), 425)
  assert.throws(() => parseHHMM('24:01'))
  assert.throws(() => parseHHMM('abc'))
  assert.throws(() => parseHHMM('12:60'))
})

test('窗口：end <= start 表示跨午夜', () => {
  const [w] = windowsOf(night({ windows: [{ start: '23:00', end: '02:00', wakes: 1 }] }))
  assert.equal(w.wrap, true)
  assert.equal(w.end, 2 * 60 + 1440)
})

test('在窗口内：醒来时刻落在 [现在, 窗口结束) 内', () => {
  const now = at(2026, 10, 26, 20, 30)
  const s = makePlan(night(), {}, now, seq(0.5, 0.99)) // 0.99 ≥ skipChance → 醒
  assert.equal(s.plan.action, 'wake')
  assert.ok(s.plan.atMs >= now && s.plan.atMs < at(2026, 10, 27, 0, 0))
  assert.equal(s.plan.window, '20:00–24:00')
  assert.equal(s.plan.withinWindow, '20:00–24:00 第 1/1 次')
})

test('窗口还没开：醒来时刻不会早于窗口开始', () => {
  const now = at(2026, 10, 26, 9, 0)
  const s = makePlan(night(), {}, now, seq(0, 0.99))
  assert.equal(s.plan.atMs, at(2026, 10, 26, 20, 0))
})

test('随机掷骰：低于 skipChance 就是"今天不看"', () => {
  const s = makePlan(night({ skipChance: 0.3 }), {}, at(2026, 10, 26, 21, 0), seq(0.2, 0.1))
  assert.equal(s.plan.action, 'skip')
})

test('skipChance = 0 永远醒；= 0.95 的上限也不是必跳', () => {
  for (let i = 0; i < 20; i += 1) {
    assert.equal(makePlan(night({ skipChance: 0 }), {}, at(2026, 10, 26, 21, 0)).plan.action, 'wake')
  }
  assert.equal(makePlan(night({ skipChance: 0.95 }), {}, at(2026, 10, 26, 21, 0), seq(0.1, 0.96)).plan.action, 'wake')
})

test('已有未执行的计划：原样返回，不重新抽签（宿主重启也一样）', () => {
  const now = at(2026, 10, 26, 20, 30)
  const first = makePlan(night(), {}, now, seq(0.4, 0.9))
  const reloaded = JSON.parse(JSON.stringify(first)) // 模拟重启：读盘
  const again = makePlan(night(), reloaded, now + 5 * MIN, seq(0.0, 0.0))
  assert.deepEqual(again.plan, first.plan)
  assert.equal(isPending(again, now + 5 * MIN), true)
})

test('改作息（只留历史）不抹掉今天已醒过的次数', () => {
  const now = at(2026, 10, 26, 20, 30)
  const planned = makePlan(night(), {}, now, seq(0.1, 0.9))
  const done = completePlan(planned, now + MIN)
  const h = historyOf(done, now + 2 * MIN)
  assert.equal(h.used['2026-10-26|20:00–24:00'], 1)
  assert.equal(makePlan(night(), h, now + 3 * MIN).plan, null)
})

test('完成一次后窗口用完：当天不再排；次日自动重新排', () => {
  const t0 = at(2026, 10, 26, 21, 0)
  const done = completePlan(makePlan(night(), {}, t0, seq(0.1, 0.9)), t0 + MIN)
  const idle = makePlan(night(), done, t0 + 2 * MIN)
  assert.equal(idle.plan, null)
  assert.match(idle.idle, /窗口/)
  const next = makePlan(night(), idle, at(2026, 10, 27, 20, 5), seq(0.1, 0.9))
  assert.ok(next.plan)
  assert.equal(next.plan.windowKey, '2026-10-27|20:00–24:00')
})

test('"今天不看"也占一个名额，不会无限重抽', () => {
  const t0 = at(2026, 10, 26, 21, 0)
  const skipped = completePlan(makePlan(night(), {}, t0, seq(0.1, 0.0)), t0 + MIN)
  assert.equal(skipped.last.action, 'skip')
  assert.equal(makePlan(night(), skipped, t0 + 2 * MIN).plan, null)
})

test('一个窗口多次醒来：相邻两次至少隔 minGapMin', () => {
  const n = night({ windows: [{ start: '20:00', end: '24:00', wakes: 3 }], minGapMin: 30 })
  let state = {}
  let t = at(2026, 10, 26, 20, 0)
  const times = []
  for (let i = 0; i < 3; i += 1) {
    state = makePlan(n, state, t, seq(0.0, 0.99)) // 总是取最早的时刻
    assert.ok(state.plan, `第 ${i + 1} 次应该排得上`)
    times.push(state.plan.atMs)
    state = completePlan(state, state.plan.atMs)
    t = state.plan ? t : times[i] + 1
  }
  assert.ok(times[1] - times[0] >= 30 * MIN)
  assert.ok(times[2] - times[1] >= 30 * MIN)
})

test('窗口里放不下下一次（间隔不够）：少醒一次，不压缩间隔', () => {
  // 醒来时刻按"投递时间"20:05 记，间隔 30 分钟 ⇒ 最早 20:35，而窗口 20:30 就结束了
  const n = night({ windows: [{ start: '20:00', end: '20:30', wakes: 2 }], minGapMin: 30 })
  const t0 = at(2026, 10, 26, 20, 0)
  const first = completePlan(makePlan(n, {}, t0, seq(0.0, 0.99)), at(2026, 10, 26, 20, 5))
  const second = makePlan(n, first, at(2026, 10, 26, 20, 6), seq(0.0, 0.99))
  assert.equal(second.plan, null)
  assert.match(second.idle, /排不下/)
})

test('窗口刚好放得下下一次：排在"上次醒来 + 间隔"之后', () => {
  const n = night({ windows: [{ start: '20:00', end: '20:40', wakes: 2 }], minGapMin: 30 })
  const first = completePlan(makePlan(n, {}, at(2026, 10, 26, 20, 0), seq(0.0, 0.99)), at(2026, 10, 26, 20, 5))
  const second = makePlan(n, first, at(2026, 10, 26, 20, 6), seq(0.0, 0.99))
  assert.equal(second.plan.atMs, at(2026, 10, 26, 20, 35))
})

test('跨午夜窗口：凌晨 00:30 仍属于昨晚开始的那个窗口', () => {
  const n = night({ windows: [{ start: '23:00', end: '02:00', wakes: 1 }] })
  const now = at(2026, 10, 27, 0, 30)
  assert.equal(inWindow(n, now), true)
  const occ = occurrences(n, now)
  assert.ok(occ.some((o) => o.key === '2026-10-26|23:00–02:00'))
  const s = makePlan(n, {}, now, seq(0.5, 0.99))
  assert.ok(s.plan.atMs >= now && s.plan.atMs < at(2026, 10, 27, 2, 0))
  assert.equal(s.plan.windowKey, '2026-10-26|23:00–02:00')
})

test('窗口只剩不到 30 秒：不再排（给出原因而不是抛错）', () => {
  const s = makePlan(night(), {}, at(2026, 10, 26, 23, 59) + 40_000, seq(0.5, 0.9))
  assert.equal(s.plan, null)
  assert.ok(s.idle)
})

test('窗口还剩一分钟：照常排，醒来时刻不越界', () => {
  const now = at(2026, 10, 26, 23, 59)
  const s = makePlan(night(), {}, now, seq(0.99, 0.9))
  assert.ok(s.plan)
  assert.ok(s.plan.atMs >= now && s.plan.atMs < at(2026, 10, 27, 0, 0))
})

test('wakes = 0 的窗口永远不会被选中', () => {
  const s = makePlan(night({ windows: [{ start: '20:00', end: '24:00', wakes: 0 }] }), {}, at(2026, 10, 26, 21, 0))
  assert.equal(s.plan, null)
})

test('历史只保留最近几天，状态文件不会无限增长', () => {
  const old = { used: { '2026-10-01|20:00–24:00': 1, '2026-10-26|20:00–24:00': 1 }, wokeAt: null }
  const h = historyOf(old, at(2026, 10, 26, 21, 0))
  assert.deepEqual(Object.keys(h.used), ['2026-10-26|20:00–24:00'])
})

test('inWindow：窗口边界', () => {
  const n = night()
  assert.equal(inWindow(n, at(2026, 10, 26, 19, 59)), false)
  assert.equal(inWindow(n, at(2026, 10, 26, 20, 0)), true)
  assert.equal(inWindow(n, at(2026, 10, 26, 23, 59)), true)
  assert.equal(inWindow(n, at(2026, 10, 27, 0, 0)), false)
})
