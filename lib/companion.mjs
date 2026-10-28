// 「养鱼」同伴：DSH 里已经装了另一个"养鱼"插件（目前认 dsh-bili-whale）时，
// 这条抖音 / TikTok 的设置并进它那个「养鱼」设置页（见 client.js），人设 / 口味 / 作息 / 日记推送也跟它共用——
// 在那一页里改一处，两边都生效，不用在两个地方各填一遍。
//
// 这里只做"读"：绝不写对方的配置文件（对方保存时提交的是它自己读到的整份配置，我们写进去的东西会被覆盖，
// 还可能和它的保存抢写）。每个字段都按"脏数据"对待——读不出来就当没有，不影响自己的默认值。
import os from 'node:os'
import path from 'node:path'
import { dshHome } from './paths.mjs'
import { readJsonStrict, readText } from './fsx.mjs'

const HOME = () => process.env.USERPROFILE || process.env.HOME || os.homedir() || '.'

/** 认得的同伴。configFile / personaFile 的位置跟它自己的解析顺序保持一致。 */
export const COMPANIONS = [
  {
    id: 'dsh-bili-whale',
    label: 'B 站「养鱼」（dsh-bili-whale）',
    configFile: () => process.env.BILI_WHALE_CONFIG || path.join(dshHome(), 'bili-whale.config.json'),
    personaFile: () => path.join(HOME(), '.bili-ai', 'persona.md'),
  },
]

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : undefined)
// 对方的默认角色名是个占位符 "<角色名>"，那不是使用者填的名字
const realName = (v) => { const s = str(v); return s && !/^<.*>$/.test(s) ? s : undefined }
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/** 只挑"两边共用"的那几组字段，类型不对的字段丢掉 */
export function pickShared(raw) {
  if (!isObj(raw)) return {}
  const out = {}
  if (isObj(raw.persona)) {
    const persona = compact({ name: realName(raw.persona.name), ownerTitle: str(raw.persona.ownerTitle), selfClaim: str(raw.persona.selfClaim) })
    if (Object.keys(persona).length) out.persona = persona
  }
  if (isObj(raw.preferences)) {
    const preferences = compact({ like: strList(raw.preferences.like), dislike: strList(raw.preferences.dislike) })
    if (Object.keys(preferences).length) out.preferences = preferences
  }
  if (isObj(raw.night)) {
    const windows = Array.isArray(raw.night.windows)
      ? raw.night.windows.filter((w) => isObj(w) && str(w.start) && str(w.end)).map((w) => compact({ start: str(w.start), end: str(w.end), wakes: num(w.wakes) }))
      : undefined
    const night = compact({ windows: windows?.length ? windows : undefined, skipChance: num(raw.night.skipChance), minGapMin: num(raw.night.minGapMin), maxVideos: num(raw.night.maxVideos) })
    if (Object.keys(night).length) out.night = night
  }
  if (isObj(raw.diary) && typeof raw.diary.push === 'boolean') out.diary = { push: raw.diary.push }
  return out
}

/**
 * 读同伴的共用设置。文件不存在 / 坏了 / 不是对象 → { found: false }（当它没有）。
 * 返回 { found, id, label, file, shared, personaText }
 */
export function readCompanion() {
  for (const c of COMPANIONS) {
    const file = c.configFile()
    let raw
    try { raw = readJsonStrict(file, null) } catch { raw = null }
    if (!isObj(raw)) continue
    return { found: true, id: c.id, label: c.label, file, shared: pickShared(raw), personaText: readText(c.personaFile(), '') }
  }
  return { found: false }
}
