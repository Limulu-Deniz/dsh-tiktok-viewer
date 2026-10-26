// 小文件读写工具：状态文件都很小，原子写（临时文件 + rename）就够了，不引入数据库。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 读 JSON；文件不存在或损坏都返回 fallback（调用方需要区分时自己用 readJsonStrict） */
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

/** 读 JSON；不存在返回 fallback，损坏则抛错——保护层这类"宁停勿错"的状态用它 */
export function readJsonStrict(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw new Error(`状态文件损坏：${file}（${e.message}）`)
  }
}

export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export function appendText(file, text) {
  ensureDir(path.dirname(file))
  fs.appendFileSync(file, text)
}

export function readText(file, fallback = '') {
  try { return fs.readFileSync(file, 'utf8') } catch { return fallback }
}

/** 本地日历日 YYYY-MM-DD */
export const dayOf = (ms = Date.now()) => new Date(ms).toLocaleDateString('sv-SE')
