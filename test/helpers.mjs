// 测试公用：每个用例一个临时数据目录，互不污染；绝不碰真实的 ~/.dsh。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ENV_KEYS = ['TT_FISH_HOME', 'TT_FISH_CONFIG', 'DSH_HOME']
// 只在模块加载时记一次：还原时回到"最初"的值，而不是"调用时"的值——
// 一个用例里调用两次 useTmpHome 时，后者不会把前者留下的临时路径当成"原始值"带回去。
const ORIGINAL = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (ORIGINAL[k] === undefined) delete process.env[k]
    else process.env[k] = ORIGINAL[k]
  }
}

/** 删目录：Chromium 还在收尾写文件时会 ENOTEMPTY，所以带重试，而且绝不抛错（清理失败不该让用例失败） */
export function removeDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch { /* 留给系统临时目录清理 */ }
}

/**
 * 建一个临时家目录并把环境变量指过去。
 * 默认在用例结束时自动清理；传 { manual: true } 则只返回 { root, dispose }，由调用方在自己的有序清理里调用
 * （起了浏览器的用例必须先关浏览器再删目录，所以要手动）。
 */
export function useTmpHome(t, { manual = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-fish-test-'))
  process.env.TT_FISH_HOME = path.join(root, 'data')
  process.env.TT_FISH_CONFIG = path.join(root, 'tt-fish.config.json')
  process.env.DSH_HOME = root
  const dispose = () => { restoreEnv(); removeDir(root) }
  if (manual) return { root, dispose }
  t.after(dispose)
  return root
}

/** 本地时间的时间戳：测试里写 at(2026, 10, 26, 21, 5) 比手算毫秒可读 */
export const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()

/** 可控的随机数：依次吐出给定的值，用完循环 */
export function seq(...values) {
  let i = 0
  return () => values[i++ % values.length]
}
