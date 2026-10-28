// 鱼的几份小状态文件：鱼自己、生物钟计划、人设。账本在 ledger.mjs，日记在 diary.mjs。
import fs from 'node:fs'
import { dataFile } from './paths.mjs'
import { readJson, writeJsonAtomic, readText, ensureDir } from './fsx.mjs'
import { normalizeFish } from './fish.mjs'
import { readCompanion } from './companion.mjs'

export const PERSONA_MAX = 20_000

export const loadFish = () => normalizeFish(readJson(dataFile('fish.json'), null))
export const saveFish = (fish) => writeJsonAtomic(dataFile('fish.json'), fish)

export const loadPlan = () => readJson(dataFile('plan.json'), {})
export const savePlan = (plan) => writeJsonAtomic(dataFile('plan.json'), plan)

export const readPersona = () => readText(dataFile('persona.md'), '').slice(0, PERSONA_MAX)

/**
 * 实际用的人设正文：沿用同伴「养鱼」的 persona.md（它那边写了内容、并且没关「沿用」）就用它的，否则用自己的。
 * cfg 传生效前的（自己的）配置即可，只看 companion.useShared。
 */
export function readEffectivePersona(cfg, companion = readCompanion()) {
  if (companion.found && cfg?.companion?.useShared !== false && companion.personaText.trim()) return companion.personaText.slice(0, PERSONA_MAX)
  return readPersona()
}
export function writePersona(text) {
  const body = String(text ?? '').slice(0, PERSONA_MAX)
  ensureDir(dataFile('.'))
  if (!body.trim()) fs.rmSync(dataFile('persona.md'), { force: true })
  else fs.writeFileSync(dataFile('persona.md'), body)
  return body.length
}

/** 紧急停手：数据目录里放一个名叫 STOP 的文件，生物钟立刻不再叫醒鱼（不用进设置页，不用重启） */
export const stopFile = () => dataFile('STOP')
export const isStopped = () => fs.existsSync(stopFile())

/** 鱼会话的工作目录：一个专用的空目录，别用用户主目录 */
export const workDir = () => ensureDir(dataFile('work'))
