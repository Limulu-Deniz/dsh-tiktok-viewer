// 平台注册表 + 使用者覆盖。
// 平台网页版改版时，使用者（或社区）只需要往 platform-overrides.json 里写几行，不用改插件代码：
//
//   { "douyin": { "selectors": { "profileMessage": ["button.new-dm-btn"] },
//                 "api": { "feed": "/aweme/v1/web/new/feed/" } } }
//
// selectors 里的候选会插到最前面；api 的值当正则源码（不带斜杠）。
import douyin from './douyin.mjs'
import tiktok from './tiktok.mjs'

const REGISTRY = { douyin, tiktok }

export const platformIds = () => Object.keys(REGISTRY)

/** 把覆盖合进适配器，返回一个新对象（不改原始适配器）。非法覆盖忽略并记入 warnings。 */
export function applyOverrides(base, over = {}, warnings = []) {
  const out = { ...base, selectors: { ...base.selectors }, api: { ...base.api } }
  const sel = over && typeof over === 'object' ? over.selectors : null
  if (sel && typeof sel === 'object') {
    for (const [k, v] of Object.entries(sel)) {
      if (!(k in base.selectors)) { warnings.push(`覆盖里有未知的选择器名：${k}`); continue }
      const cands = Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []
      if (!cands.length) { warnings.push(`选择器 ${k} 的覆盖不是非空字符串数组，已忽略`); continue }
      out.selectors[k] = [...cands, ...base.selectors[k].filter((x) => !cands.includes(x))]
    }
  }
  const api = over && typeof over === 'object' ? over.api : null
  if (api && typeof api === 'object') {
    for (const [k, v] of Object.entries(api)) {
      if (!(k in base.api)) { warnings.push(`覆盖里有未知的接口名：${k}`); continue }
      try { out.api[k] = new RegExp(String(v)) } catch { warnings.push(`接口 ${k} 的覆盖不是合法正则，已忽略`) }
    }
  }
  return out
}

export function getPlatform(id, overrides = {}) {
  const base = REGISTRY[id]
  if (!base) throw new Error(`不支持的平台：${id}（可选：${platformIds().join(' / ')}）`)
  const warnings = []
  return { adapter: applyOverrides(base, overrides?.[id], warnings), warnings }
}
