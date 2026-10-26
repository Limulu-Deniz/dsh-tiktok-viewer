// 生物钟：不是"每天几点跑一次"，而是在作息窗口里随机挑一个时刻醒来，
// 而且有一定概率"今天不想看"——定时任务的整点规律正是最容易被识别成机器的特征。
//
// 全部用绝对时间戳比较，所以跨午夜窗口（23:00–02:00）和夏令时都不会乱。
// 计划（含随机结果）写进 state，宿主重启后原样继续，不会重新抽签。
import { dayOf } from './fsx.mjs'

const MIN = 60_000
const DAY_MIN = 1440

const stamp = (day, minutes) => {
  const d = new Date(`${day}T00:00:00`)
  d.setMinutes(minutes)
  return d.getTime()
}

export function parseHHMM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s))
  if (!m) throw new Error(`无效作息时间：${s}`)
  const h = Number(m[1]); const mi = Number(m[2])
  if (mi > 59 || h > 24 || (h === 24 && mi !== 0)) throw new Error(`无效作息时间：${s}`)
  return h * 60 + mi
}

/** 配置里的窗口 → 以分钟表示的区间；end <= start 表示跨午夜 */
export function windowsOf(night) {
  return (night.windows || []).map((w) => {
    const start = parseHHMM(w.start)
    const rawEnd = parseHHMM(w.end)
    const end = rawEnd <= start ? rawEnd + DAY_MIN : rawEnd
    return { start, end, wrap: end > DAY_MIN, label: `${w.start}–${w.end}`, wakes: Math.max(0, Math.floor(Number(w.wakes ?? 1) || 0)) }
  })
}

/** 还没结束的窗口实例（含从昨天延续到今天的跨午夜窗口） */
export function occurrences(night, now = Date.now()) {
  const today = dayOf(now)
  const y = new Date(`${today}T00:00:00`)
  y.setDate(y.getDate() - 1)
  const yesterday = dayOf(y.getTime())
  return windowsOf(night)
    .flatMap((w) => (w.wrap ? [yesterday, today] : [today]).map((day) => ({
      ...w, key: `${day}|${w.label}`, startsAt: stamp(day, w.start), endsAt: stamp(day, w.end),
    })))
    .filter((w) => w.endsAt > now)
}

export const inWindow = (night, now = Date.now()) => occurrences(night, now).some((w) => w.startsAt <= now && now < w.endsAt)

/** 只保留还有参考价值的历史（按窗口实例计数）；改配置不应抹掉它 */
export function historyOf(state = {}, now = Date.now()) {
  const cutoff = new Date(now); cutoff.setDate(cutoff.getDate() - 3)
  const keep = dayOf(cutoff.getTime())
  const used = {}
  for (const [k, n] of Object.entries(state.used || {})) if (k.slice(0, 10) >= keep) used[k] = n
  return { schema: 3, used, wokeAt: state.wokeAt ?? null }
}

export const isPending = (state, now = Date.now()) => {
  const p = state?.plan
  return Boolean(p && !p.fired && Number.isFinite(p.atMs) && Number.isFinite(p.endsAt) && p.endsAt > now)
}

/**
 * 排下一次醒来。已有未执行的计划就原样返回。
 * 返回 { ...history, plan } —— plan 为 null 时 `idle` 说明原因（今天没有可用窗口了）。
 */
export function makePlan(night, state = {}, now = Date.now(), random = Math.random) {
  if (isPending(state, now)) return state
  const history = historyOf(state, now)
  const pool = occurrences(night, now)
    .filter((w) => w.wakes > (history.used[w.key] ?? 0))
    .sort((a, b) => a.endsAt - b.endsAt || a.startsAt - b.startsAt)
  if (!pool.length) return { ...history, plan: null, idle: '今天可用的窗口都已结束或用完' }

  // 相邻两次之间有硬下限：窗口挤不下就少醒几次，而不是把间隔压扁
  const lastWoke = Number.isFinite(Date.parse(state.wokeAt ?? '')) ? Date.parse(state.wokeAt) : 0
  const gap = Math.max(MIN, Math.floor((Number(night.minGapMin) || 15) * MIN))
  let picked = null
  for (const w of pool) {
    const earliest = Math.max(now, w.startsAt, lastWoke + gap)
    if (earliest < w.endsAt - 30_000) { picked = { w, earliest }; break }
  }
  if (!picked) return { ...history, plan: null, idle: '窗口里已经排不下下一次（间隔不够）' }

  const { w, earliest } = picked
  const atMs = earliest + Math.floor(random() * Math.max(1, w.endsAt - earliest))
  const at = new Date(atMs)
  const skip = random() < Math.min(1, Math.max(0, Number(night.skipChance ?? 0.3)))
  return {
    ...history,
    plan: {
      action: skip ? 'skip' : 'wake',
      fired: false,
      atMs,
      atText: `${dayOf(atMs)} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
      window: w.label,
      windowKey: w.key,
      startsAt: w.startsAt,
      endsAt: w.endsAt,
      withinWindow: `${w.label} 第 ${(history.used[w.key] ?? 0) + 1}/${w.wakes} 次`,
      maxVideos: Number(night.maxVideos) || 5,
      createdAt: new Date(now).toISOString(),
    },
  }
}

/** 这一次已经投递：占掉窗口里的一个名额（"今天不看"也算一次），并记下醒来时刻 */
export function completePlan(state, now = Date.now()) {
  const p = state?.plan
  if (!p || p.fired) return state
  if (!p.windowKey) throw new Error('计划缺少窗口标识，请重新排计划')
  const h = historyOf(state, now)
  h.used[p.windowKey] = (h.used[p.windowKey] ?? 0) + 1
  return { ...h, wokeAt: new Date(now).toISOString(), plan: null, last: { ...p, fired: true } }
}
