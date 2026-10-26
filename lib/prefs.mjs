// 候选视频排序。"爱看什么"由使用者决定——偏好命中权重最高，播放量/点赞数几乎不看：
// 它刷视频不是为了追热门，而是替使用者筛。
const DAY = 86_400_000

/** "AI 工具与插件" → ["ai","工具","插件"]：把偏好短语拆成可匹配的词 */
export function tokensOf(phrase) {
  return String(phrase)
    .toLowerCase()
    .split(/[\s/、,，;；·|]+|与|和|及/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
}

/** 一个偏好短语是否命中文本：整句出现，或拆开后至少一半的词出现 */
export function phraseHits(phrase, haystack) {
  const p = String(phrase).trim().toLowerCase()
  if (!p) return false
  if (haystack.includes(p)) return true
  const tokens = tokensOf(p)
  if (!tokens.length) return false
  const need = tokens.length === 1 ? 1 : Math.ceil(tokens.length / 2)
  return tokens.filter((t) => haystack.includes(t)).length >= need
}

const textOf = (v) => [v.desc, v.title, v.author, ...(v.tags || [])].filter(Boolean).join(' ').toLowerCase()

/**
 * 给一条候选打排序分（不是 0–20 的分享评分，那是模型读完视频后给的）。
 * 广告 / 直播直接压到底：不是替人筛的对象。
 */
export function scoreVideo(v, prefs, learned = {}, now = Date.now()) {
  const text = textOf(v)
  const hits = { like: [], dislike: [], keyword: [], learned: [] }
  for (const p of prefs.like || []) if (phraseHits(p, text)) hits.like.push(p)
  for (const p of prefs.dislike || []) if (phraseHits(p, text)) hits.dislike.push(p)
  for (const p of prefs.keywords || []) if (phraseHits(p, text)) hits.keyword.push(p)
  let learnedSum = 0
  for (const [tag, w] of Object.entries(learned)) {
    if (text.includes(tag)) { hits.learned.push(tag); learnedSum += w }
  }
  let score = 3 * Math.min(hits.like.length, 3) - 5 * Math.min(hits.dislike.length, 2) + 2 * Math.min(hits.keyword.length, 3)
  score += Math.max(-6, Math.min(6, learnedSum))
  // 评论数当"有人在认真聊"的弱信号（对数，封顶），不当热度
  score += Math.min(1.5, Math.log10(1 + Math.max(0, Number(v.commentCount) || 0)) / 2)
  if (v.createTime) {
    const ageDays = (now - Number(v.createTime) * 1000) / DAY
    if (ageDays >= 0 && ageDays <= 3) score += 1
    else if (ageDays <= 14) score += 0.5
  }
  if (v.isAd) score -= 10
  if (v.isLive) score -= 3
  return { score: Math.round(score * 10) / 10, hits }
}

/** 排序候选：去掉看过的和广告，按分数降序；分数相同保持原顺序（平台的推荐顺序也是信息） */
export function rankCandidates(videos, prefs, learned, isSeen = () => false, now = Date.now()) {
  return videos
    .filter((v) => v && v.id && !isSeen(v.id) && !v.isAd)
    .map((v, i) => ({ v, i, ...scoreVideo(v, prefs, learned, now) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ v, score, hits }) => ({ ...v, score, hits }))
}
