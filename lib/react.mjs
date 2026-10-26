// 使用者的反应怎么落到鱼身上。两个入口共用：
//  · 鱼在会话里听见他说了什么，调用 fish_react 工具；
//  · 他在设置页的鱼获列表里点 👍 / 👎。
import { loadFish, saveFish } from './state.mjs'
import { loadLedger, saveLedger, setCatchFeedback } from './ledger.mjs'
import { react } from './fish.mjs'

export const REACTION_KINDS = ['like', 'dislike', 'chat', 'asked']

/** 成功返回 { ok: true }；kind 不对返回 { ok: false, code, error } */
export function applyReaction({ kind, videoId, name, now = Date.now() }) {
  let fish = loadFish(name)
  if (kind === 'asked') {
    saveFish({ ...fish, askedAt: new Date(now).toISOString() })
    return { ok: true }
  }
  if (!['like', 'dislike', 'chat'].includes(kind)) return { ok: false, code: 'BAD_KIND', error: 'kind 只能是 like / dislike / chat / asked' }
  const ledger = loadLedger()
  const tags = videoId ? ledger.catches.find((c) => c.id === videoId)?.tags ?? [] : []
  fish = react(fish, { kind, tags, now })
  saveFish(fish)
  if (videoId && kind !== 'chat') saveLedger(setCatchFeedback(ledger, videoId, kind).ledger, now)
  return { ok: true }
}
