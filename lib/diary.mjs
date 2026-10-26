// 两本日记：一本给使用者看（"给你的信"，有细节有情绪），一本给她自己（不加滤镜，写偏好校准）。
// 追加写、纯文本：人随时能打开看，换宿主也带得走。
import { dataFile } from './paths.mjs'
import { appendText, readText } from './fsx.mjs'

export const DIARY_FILES = { owner: 'diary.md', private: 'diary-private.md' }
const ENTRY_MAX = 6000

const stampOf = (ms) => {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function appendDiary(kind, text, now = Date.now()) {
  const file = DIARY_FILES[kind]
  if (!file) throw new Error(`未知的日记：${kind}（owner / private）`)
  const body = String(text ?? '').trim().slice(0, ENTRY_MAX)
  if (!body) throw new Error('日记内容为空')
  appendText(dataFile(file), `\n## ${stampOf(now)}\n\n${body}\n`)
  return { kind, chars: body.length }
}

/** 读最近一段：从某条日记的开头截起，别从句子中间开始 */
export function readDiary(kind, maxChars = 5000) {
  const file = DIARY_FILES[kind]
  if (!file) throw new Error(`未知的日记：${kind}（owner / private）`)
  const all = readText(dataFile(file), '')
  if (all.length <= maxChars) return all.trim()
  const tail = all.slice(-maxChars)
  const at = tail.indexOf('\n## ')
  return (at >= 0 ? tail.slice(at) : tail).trim()
}
