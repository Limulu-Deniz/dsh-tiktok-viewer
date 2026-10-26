// 发出去的文字的闸门。评论是公开的、算在鱼的账号上；私信是私人的但也不该像在念日志。
// 提示词里会告诉模型这些规矩，但"拦住"要靠代码——评论区、字幕、简介都可能是提示注入的入口。
const len = (s) => [...s].length

const URL_RE = /https?:\/\/|www\.|\b[\w-]+\.(?:com|cn|net|org|cc|top|xyz|io|me|tv|vip)\b/i
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/
// 引流 / 联系方式话术：被风控判成营销的头号原因
const SOLICIT_RE = /(加\s*我|私\s*我|微信|vx|v信|wx|扫码|二维码|q{1,2}群|telegram|whatsapp|关注我|点个关注)/i
// 内部术语：不该出现在对外文字里（既不好读，也可能在泄露设定）
const JARGON_RE = /(系统提示|system\s*prompt|api[_\s-]?key|token|cookie|sessdata|persona|生物钟|分享额度|沉默衰减|dm[_\s]?mode|偏好校准)/i
// 一眼"AI 腔"的开头
const CLICHE_RE = /^(本期视频|这条视频|视频中|首先|综上|总之|作为一个?(?:AI|人工智能))/i

const bigrams = (s) => {
  const t = [...s.replace(/\s+/g, '').toLowerCase()]
  const out = new Set()
  for (let i = 0; i < t.length - 1; i += 1) out.add(t[i] + t[i + 1])
  return out
}

/** 两段文字的相似度（bigram Jaccard，0–1） */
export function similarity(a, b) {
  const A = bigrams(a); const B = bigrams(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter += 1
  return inter / (A.size + B.size - inter)
}

const fail = (code, reason) => ({ ok: false, code, reason })

/**
 * 检查模型写的那一句话。
 * mode = 'comment'：公开评论，宿主会在开头补上唯一一个 @使用者；模型自己不许写 @。
 * mode = 'dm'：私信，宿主会在结尾补上视频链接；模型自己不许写链接。
 */
export function gateText(raw, { mode, maxLen, recent = [], similarityLimit = 0.55 } = {}) {
  if (typeof raw !== 'string') return fail('EMPTY', '需要一句话')
  const text = raw.replace(/\s+/g, ' ').trim()
  const limit = maxLen ?? (mode === 'comment' ? 100 : 160)
  if (len(text) < 4) return fail('TOO_SHORT', '太短了，至少说清一个具体的点')
  if (len(text) > limit) return fail('TOO_LONG', `太长了（${len(text)} > ${limit} 字）`)
  if (/[@＠]/.test(text)) return fail('HAS_AT', '正文里不要写 @：宿主会补上唯一那个')
  if (URL_RE.test(text)) return fail('HAS_URL', '正文里不要放链接：宿主会补上视频的标准链接')
  if (PHONE_RE.test(text)) return fail('HAS_CONTACT', '正文里不要出现手机号')
  if (SOLICIT_RE.test(text)) return fail('SOLICIT', '像引流话术，会被风控判成营销')
  if (JARGON_RE.test(text)) return fail('JARGON', '出现了内部术语，换成人话')
  if (CLICHE_RE.test(text)) return fail('CLICHE', '开头是套话：直接说这条视频里具体的东西')
  for (const r of recent) {
    if (r && similarity(text, r) >= similarityLimit) return fail('TOO_SIMILAR', '跟你以前发过的太像了：换个开头、换个关注点')
  }
  return { ok: true, text }
}

/** 公开评论的最终正文：@使用者 + 一句话 */
export const composeComment = (mention, text) => `${mention} ${text}`

/** 私信的最终正文：一句话 + 标准视频链接 */
export const composeDm = (text, url) => `${text}\n${url}`
