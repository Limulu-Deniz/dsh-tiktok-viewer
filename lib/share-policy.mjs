// 分享的"硬闸门"。私信和评论两条通道共用，关掉总开关两条都发不出去。
// 这些判断写在代码里而不是提示词里：提示词是建议，代码才是边界。
export class ShareRefused extends Error {
  constructor(message, code = 'SHARE_REFUSED') {
    super(message)
    this.name = 'ShareRefused'
    this.code = code
  }
}

/**
 * 校验模型给出的 reason / score / rank。通过则返回规整后的值，否则抛 ShareRefused。
 * 只允许分享第一名：同一轮里"挑一条最值得的"，而不是撒网。
 */
export function validateShare(cfg, { reason, score, rank = 1 }) {
  if (cfg.share?.enabled === false) throw new ShareRefused('分享已关闭（share.enabled=false）', 'DISABLED')
  if (typeof reason !== 'string' || [...reason.trim()].length < 8) {
    throw new ShareRefused('分享需要 reason（至少 8 个字）：说不清为什么值得，就不要发', 'NO_REASON')
  }
  const n = Number(score)
  const threshold = Number(cfg.share?.minScore ?? 13)
  if (score === undefined || score === '' || typeof score === 'boolean' || !Number.isFinite(n) || n < 0 || n > 20) {
    throw new ShareRefused('分享需要 score（0–20 的数）', 'NO_SCORE')
  }
  if (n < threshold) throw new ShareRefused(`评分 ${n} 未达到阈值 ${threshold}：今天没有值得发的，是合法结果`, 'LOW_SCORE')
  if (typeof rank === 'boolean' || Number(rank) !== 1) throw new ShareRefused('分享只允许 rank=1（只考虑最值得的那一条）', 'BAD_RANK')
  return { score: n, reason: reason.trim(), rank: 1 }
}
