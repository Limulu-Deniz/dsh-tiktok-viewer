// 账本：看过什么、分享过什么、鱼获（带使用者的反馈）、最近发过的评论。
// 只有宿主进程写它，原子写文件就够；判重按"视频 id"算，不按"发给谁"算。
import { dataFile } from './paths.mjs'
import { readJson, writeJsonAtomic, dayOf } from './fsx.mjs'

const DAY = 86_400_000
const FILE = 'ledger.json'
const LIMITS = { seen: 2000, shares: 400, catches: 200, comments: 30, notifies: 30 }

export function normalizeLedger(raw) {
  const l = raw && typeof raw === 'object' ? raw : {}
  return {
    seen: l.seen && typeof l.seen === 'object' ? l.seen : {},
    shares: Array.isArray(l.shares) ? l.shares : [],
    catches: Array.isArray(l.catches) ? l.catches : [],
    comments: Array.isArray(l.comments) ? l.comments : [],
    notifies: Array.isArray(l.notifies) ? l.notifies : [],
  }
}

export const loadLedger = () => normalizeLedger(readJson(dataFile(FILE), {}))

export function saveLedger(l, now = Date.now()) {
  writeJsonAtomic(dataFile(FILE), prune(l, now))
}

export function prune(l, now = Date.now()) {
  const seenEntries = Object.entries(l.seen)
    .filter(([, v]) => now - Date.parse(v.at) < 60 * DAY)
    .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
    .slice(0, LIMITS.seen)
  return {
    seen: Object.fromEntries(seenEntries),
    shares: l.shares.filter((s) => now - Date.parse(s.at) < 180 * DAY).slice(-LIMITS.shares),
    catches: l.catches.slice(-LIMITS.catches),
    comments: l.comments.slice(-LIMITS.comments),
    notifies: l.notifies.slice(-LIMITS.notifies),
  }
}

/** 每天最多推几次：模型循环出错时不会把使用者刷屏 */
export const NOTIFY_DAILY_MAX = 3
export const notifiesToday = (l, now = Date.now()) => l.notifies.filter((at) => dayOf(Date.parse(at)) === dayOf(now)).length
export const recordNotify = (l, now = Date.now()) => ({ ...l, notifies: [...l.notifies, new Date(now).toISOString()] })

export const wasSeen = (l, id) => Object.prototype.hasOwnProperty.call(l.seen, id)

/** 看过就记一笔（deep = 读得很细）。看过的以后不再进候选 */
export function markSeen(l, v, { deep = false, now = Date.now() } = {}) {
  const prev = l.seen[v.id]
  return {
    ...l,
    seen: { ...l.seen, [v.id]: { at: new Date(now).toISOString(), title: String(v.title || v.desc || '').slice(0, 80), deep: deep || Boolean(prev?.deep) } },
  }
}

export const sharesToday = (l, now = Date.now()) => l.shares.filter((s) => dayOf(Date.parse(s.at)) === dayOf(now))

export const firstShareAt = (l) => (l.shares.length ? l.shares[0].at : null)

/**
 * 分享前的额度检查（今日上限 + 同一视频 N 天内只发一次）。
 * allowedToday 由沉默衰减决定，调用方算好传进来。
 */
export function shareCheck(l, cfg, { videoId, allowedToday }, now = Date.now()) {
  const used = sharesToday(l, now).length
  if (used >= allowedToday) {
    return { ok: false, code: 'DAILY_LIMIT', reason: allowedToday === 0 ? '这阵子使用者一直没有回应，今天不分享' : `今天已经分享了 ${used} 条（上限 ${allowedToday}）`, used }
  }
  const days = Number(cfg.share.sameVideoDays) || 7
  const dup = l.shares.find((s) => s.id === videoId && now - Date.parse(s.at) < days * DAY)
  if (dup) return { ok: false, code: 'SAME_VIDEO', reason: `这条视频 ${days} 天内已经分享过了`, used }
  return { ok: true, used }
}

export function recordShare(l, s, now = Date.now()) {
  const at = new Date(now).toISOString()
  return {
    ...l,
    shares: [...l.shares, { id: s.id, at, via: s.via, score: s.score, reason: String(s.reason).slice(0, 200), title: String(s.title || '').slice(0, 80) }],
    comments: s.via === 'comment' || s.text ? [...l.comments, { at, id: s.id, text: String(s.text || '').slice(0, 200) }] : l.comments,
  }
}

export const recentTexts = (l, n = 10) => l.comments.slice(-n).map((c) => c.text).filter(Boolean)

/** 鱼获：读得细 / 分享了的视频，设置页据此展示，使用者可以点 👍/👎 */
export function addCatch(l, c, now = Date.now()) {
  const rest = l.catches.filter((x) => x.id !== c.id)
  return {
    ...l,
    catches: [...rest, {
      id: c.id,
      at: new Date(now).toISOString(),
      platform: c.platform,
      title: String(c.title || '').slice(0, 100),
      author: String(c.author || '').slice(0, 40),
      url: c.url || '',
      cover: c.cover || '',
      tags: (c.tags || []).slice(0, 8),
      score: c.score ?? null,
      reason: String(c.reason || '').slice(0, 200),
      shared: Boolean(c.shared),
      dry: Boolean(c.dry), // 试运行：走完了全部判断，但没有真的发出去
      via: c.via || '',
      feedback: c.feedback || '',
    }].slice(-LIMITS.catches),
  }
}

export function setCatchFeedback(l, id, kind) {
  let hit = null
  const catches = l.catches.map((c) => {
    if (c.id !== id) return c
    hit = { ...c, feedback: kind }
    return hit
  })
  return { ledger: { ...l, catches }, catch: hit }
}
