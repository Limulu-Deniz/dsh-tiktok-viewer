// 「鱼」（那个 DeepSeek agent）自己的状态：使用者的反应、沉默衰减、偏好学习。
//
// 设计取舍：
// · 不做经验 / 阶段 / 饥饿度这类养成数值——"养鱼"养的是一个 agent，不是电子宠物；
//   那类机制也最容易变成"喂得越勤、刷得越多"的激励，正好和风控保护相反。
// · 只留朴素的计数（醒来 / 读细 / 分享 / 反馈各几次），给使用者看个大概。
// · 沉默衰减是代码强制的：使用者很久没反应，分享额度先降后归零（日记照写）。
const DAY = 86_400_000

/** 事件 → 计数器名 */
const COUNTER = { wake: 'wakes', skip: 'skips', deepRead: 'deepReads', share: 'shares', like: 'likes', dislike: 'dislikes', chat: 'chats' }

export function newFish(now = Date.now()) {
  return {
    schema: 2,
    bornAt: new Date(now).toISOString(),
    counters: { wakes: 0, skips: 0, deepReads: 0, shares: 0, likes: 0, dislikes: 0, chats: 0 },
    lastWakeAt: null,
    lastReactionAt: null,
    askedAt: null,
    learned: {},
  }
}

export function normalizeFish(raw, now = Date.now()) {
  const base = newFish(now)
  if (!raw || typeof raw !== 'object') return base
  const { xp: _xp, name: _name, ...rest } = raw // 旧版本留下的养成数值 / 名字不再使用
  return {
    ...base,
    ...rest,
    schema: 2,
    counters: { ...base.counters, ...(raw.counters || {}) },
    learned: raw.learned && typeof raw.learned === 'object' ? raw.learned : {},
  }
}

/** 记一次事件：只加计数；醒来类事件记下时间 */
export function gain(fish, event, now = Date.now()) {
  if (!(event in COUNTER)) return fish
  const f = { ...fish, counters: { ...fish.counters } }
  f.counters[COUNTER[event]] += 1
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
  return {
    silence: silenceBand(fish, share, firstShareAt, now),
    counters: fish.counters,
    bornAt: fish.bornAt,
    ageDays: Math.floor((now - Date.parse(fish.bornAt)) / DAY),
    learnedTop: Object.entries(fish.learned).sort((a, b) => b[1] - a[1]).slice(0, 8),
  }
}
