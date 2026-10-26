// 鱼本身：成长、使用者的反应、沉默衰减、偏好学习。
//
// 设计取舍：
// · 成长（xp / 阶段）和饥饿度只影响界面和语气，绝不放宽任何额度——
//   养成类机制最怕变成"喂得越勤、刷得越多"的激励，那正好和风控保护相反。
// · 沉默衰减是代码强制的：使用者很久没反应，分享额度先降后归零（日记照写）。
const DAY = 86_400_000

export const STAGES = [
  { id: 'fry', label: '鱼苗', min: 0 },
  { id: 'small', label: '小鱼', min: 30 },
  { id: 'fat', label: '大肥鱼', min: 120 },
  { id: 'whale', label: '鲸鱼', min: 400 },
]

/** 各类事件给多少经验。负面反馈也给 1 点：被纠正同样是在长大。 */
export const XP = { wake: 2, skip: 1, deepRead: 1, share: 5, like: 6, dislike: 1, chat: 2 }

export function newFish(name = '小鱼', now = Date.now()) {
  return {
    schema: 1,
    name,
    bornAt: new Date(now).toISOString(),
    xp: 0,
    counters: { wakes: 0, skips: 0, deepReads: 0, shares: 0, likes: 0, dislikes: 0, chats: 0 },
    lastWakeAt: null,
    lastReactionAt: null,
    askedAt: null,
    learned: {},
  }
}

export function normalizeFish(raw, name = '小鱼', now = Date.now()) {
  const base = newFish(name, now)
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...raw,
    counters: { ...base.counters, ...(raw.counters || {}) },
    learned: raw.learned && typeof raw.learned === 'object' ? raw.learned : {},
  }
}

export function stageOf(xp) {
  let cur = STAGES[0]
  for (const s of STAGES) if (xp >= s.min) cur = s
  return cur
}

export function nextStage(xp) {
  const next = STAGES.find((s) => s.min > xp)
  return next ? { ...next, need: next.min - xp } : null
}

/** 记一次事件：加经验、加计数 */
export function gain(fish, event, now = Date.now()) {
  const f = { ...fish, counters: { ...fish.counters } }
  const map = { wake: 'wakes', skip: 'skips', deepRead: 'deepReads', share: 'shares', like: 'likes', dislike: 'dislikes', chat: 'chats' }
  if (!(event in XP)) return fish
  f.xp += XP[event]
  f.counters[map[event]] += 1
  if (event === 'wake' || event === 'skip') f.lastWakeAt = new Date(now).toISOString()
  return f
}

const tagKey = (t) => String(t).trim().toLowerCase().slice(0, 20)

/** 偏好权重：被赞的标签 +、被否的标签 −，夹在 [-6, 6]，最多记 60 个 */
export function applyLearned(learned, tags, delta) {
  const out = { ...learned }
  for (const raw of tags || []) {
    const k = tagKey(raw)
    if (!k) continue
    const w = Math.max(-6, Math.min(6, (out[k] ?? 0) + delta))
    if (Math.abs(w) < 0.01) delete out[k]
    else out[k] = Math.round(w * 100) / 100
  }
  const entries = Object.entries(out)
  if (entries.length <= 60) return out
  return Object.fromEntries(entries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 60))
}

/**
 * 使用者的反应：kind = like | dislike | chat。
 * 来源可以是设置页的 👍/👎，也可以是鱼在会话里听见他说的话。
 */
export function react(fish, { kind, tags = [], now = Date.now() }) {
  if (!['like', 'dislike', 'chat'].includes(kind)) throw new Error(`未知的反应类型：${kind}`)
  let f = gain(fish, kind, now)
  if (kind === 'like') f.learned = applyLearned(f.learned, tags, 1)
  if (kind === 'dislike') f.learned = applyLearned(f.learned, tags, -1.5)
  f.lastReactionAt = new Date(now).toISOString()
  return f
}

/** 饥饿度只是心情：多久没出去游了 */
export function hungerOf(fish, now = Date.now()) {
  if (!fish.lastWakeAt) return { hours: null, level: 'hungry' }
  const hours = Math.max(0, (now - Date.parse(fish.lastWakeAt)) / 3_600_000)
  return { hours: Math.round(hours), level: hours < 12 ? 'full' : hours < 36 ? 'peckish' : 'hungry' }
}

/**
 * 使用者多久没理它了。参考点：最近一次反应；从没有过就从第一次分享算；都没有就是 0 天。
 */
export function silenceDays(fish, firstShareAt, now = Date.now()) {
  const ref = fish.lastReactionAt ? Date.parse(fish.lastReactionAt) : firstShareAt ? Date.parse(firstShareAt) : null
  return ref && Number.isFinite(ref) ? Math.max(0, Math.floor((now - ref) / DAY)) : 0
}

export function silenceBand(fish, share, firstShareAt, now = Date.now()) {
  const days = silenceDays(fish, firstShareAt, now)
  const after = Number(share.silentAfterDays ?? 3)
  const stop = Math.max(after + 1, Number(share.silentStopDays ?? 7))
  const band = days < after ? 'normal' : days < stop ? 'quiet' : 'faint'
  const asked = Boolean(fish.askedAt && (!fish.lastReactionAt || Date.parse(fish.askedAt) > Date.parse(fish.lastReactionAt)))
  return { band, days, asked, stopDays: stop }
}

/** 当前这一档今天最多分享几条：normal 全额，quiet 最多 1 条，faint 一条都不发 */
export function sharesAllowed(band, dailyMax) {
  if (band === 'faint') return 0
  if (band === 'quiet') return Math.min(1, dailyMax)
  return dailyMax
}

/** 给界面用的一份快照 */
export function view(fish, share, firstShareAt, now = Date.now()) {
  const stage = stageOf(fish.xp)
  const sil = silenceBand(fish, share, firstShareAt, now)
  const hunger = hungerOf(fish, now)
  let mood = 'content'
  if (sil.band === 'faint') mood = 'lonely'
  else if (sil.band === 'quiet') mood = 'quiet'
  else if (hunger.level === 'hungry') mood = 'hungry'
  return {
    name: fish.name,
    xp: fish.xp,
    stage,
    next: nextStage(fish.xp),
    mood,
    hunger,
    silence: sil,
    counters: fish.counters,
    bornAt: fish.bornAt,
    ageDays: Math.floor((now - Date.parse(fish.bornAt)) / DAY),
    learnedTop: Object.entries(fish.learned).sort((a, b) => b[1] - a[1]).slice(0, 8),
  }
}
