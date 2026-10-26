// 两个平台适配器共用的小工具：数字、标签、字幕（WebVTT）解析。
// 平台返回的字段名和类型常常不稳（数字有时是字符串，作者有时是对象有时是字符串），
// 所以解析一律"宽进严出"：缺什么就给安全的空值，绝不抛错——一条脏数据不该让整轮没法刷。

export const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))

/** 取第一个非空的候选值 */
export const pick = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '')

export const firstLine = (s, max = 60) => str(s).split(/\r?\n/)[0].trim().slice(0, max)

/** 去重并保持顺序，丢掉空串 */
export const uniq = (arr) => [...new Set(arr.map((x) => str(x).trim()).filter(Boolean))]

/**
 * WebVTT → 纯文本：去掉头、序号、时间轴和样式标签，合并重复行。
 * 字幕文本只拿来给模型读，时间戳没用，还费 token。
 * 自动字幕常"滚动重复"——后一句只是前一句的尾巴——所以前一句以它结尾也算重复。
 */
export function vttToText(vtt, maxChars = 6000) {
  const out = []
  let last = ''
  for (const raw of str(vtt).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^WEBVTT/i.test(line) || /^NOTE\b/.test(line)) continue
    if (/^\d+$/.test(line)) continue
    if (/-->/.test(line)) continue
    const text = line.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim()
    if (!text || last.endsWith(text)) continue
    out.push(text)
    last = text
  }
  return out.join(' ').slice(0, maxChars)
}

/** 评论：按点赞降序，截取前 n 条，文字截短 */
export function topComments(list, n = 8) {
  return [...list]
    .sort((a, b) => b.likes - a.likes)
    .slice(0, n)
    .map((c) => ({ ...c, text: c.text.slice(0, 200) }))
}

/** 去重（按 id）保持顺序 */
export function dedupeById(items) {
  const seen = new Set()
  return items.filter((v) => v && v.id && !seen.has(v.id) && seen.add(v.id))
}
