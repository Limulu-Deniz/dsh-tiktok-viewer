import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pickShared, readCompanion, COMPANIONS } from '../lib/companion.mjs'
import { writeConfig, readConfig, effectiveConfig, readEffectiveConfig } from '../lib/config.mjs'
import { writePersona, readPersona, readEffectivePersona, loadPlan } from '../lib/state.mjs'
import { createScheduler } from '../lib/scheduler.mjs'
import { createRoutes } from '../lib/routes.mjs'
import { useTmpHome, at } from './helpers.mjs'

/** 同伴（dsh-bili-whale）的配置在 <DSH_HOME>/bili-whale.config.json；人设在 ~/.bili-ai/persona.md（测试里指到临时目录） */
function withCompanion(t, cfg, personaText) {
  const root = useTmpHome(t)
  const personaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-fish-bili-'))
  const prevHome = process.env.HOME
  const prevProfile = process.env.USERPROFILE
  process.env.HOME = personaDir
  delete process.env.USERPROFILE
  delete process.env.BILI_WHALE_CONFIG
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile
    fs.rmSync(personaDir, { recursive: true, force: true })
  })
  if (cfg !== undefined) fs.writeFileSync(path.join(root, 'bili-whale.config.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg))
  if (personaText !== undefined) {
    fs.mkdirSync(path.join(personaDir, '.bili-ai'), { recursive: true })
    fs.writeFileSync(path.join(personaDir, '.bili-ai', 'persona.md'), personaText)
  }
  return { root, personaDir }
}

const BILI = {
  persona: { name: '阿鲸', ownerTitle: '主人', selfClaim: '人家' },
  preferences: { like: ['猫咪', '修理'], dislike: ['带货'] },
  night: { windows: [{ start: '21:00', end: '23:00', wakes: 2 }], skipChance: 0.1, minGapMin: 30, maxVideos: 4 },
  diary: { push: false },
  owner: { mid: '123', name: 'B站昵称' }, // 平台相关的字段不共用
  listen: { dm: true },
}

test('认得的同伴：dsh-bili-whale', () => {
  assert.deepEqual(COMPANIONS.map((c) => c.id), ['dsh-bili-whale'])
})

test('读同伴：只挑共用的几组（人设 / 口味 / 作息 / 日记推送），平台相关的（owner / listen …）不碰', (t) => {
  withCompanion(t, BILI, '她叫阿鲸，爱冷知识。')
  const c = readCompanion()
  assert.equal(c.found, true)
  assert.equal(c.id, 'dsh-bili-whale')
  assert.deepEqual(Object.keys(c.shared).sort(), ['diary', 'night', 'persona', 'preferences'])
  assert.equal(c.shared.persona.name, '阿鲸')
  assert.deepEqual(c.shared.preferences, { like: ['猫咪', '修理'], dislike: ['带货'] })
  assert.equal(c.shared.night.windows[0].wakes, 2)
  assert.equal(c.shared.diary.push, false)
  assert.equal(c.personaText, '她叫阿鲸，爱冷知识。')
  assert.ok(c.file.endsWith('bili-whale.config.json'))
})

test('没有同伴 / 文件坏了 / 不是对象：都当"没有"，不抛错', (t) => {
  withCompanion(t)
  assert.deepEqual(readCompanion(), { found: false })
  for (const bad of ['{ not json', '[]', '"str"', 'null']) {
    const f = withCompanion(t, bad)
    assert.equal(readCompanion().found, false, bad)
    fs.rmSync(path.join(f.root, 'bili-whale.config.json'))
  }
})

test('BILI_WHALE_CONFIG 环境变量优先（跟对方自己的查找顺序一致）', (t) => {
  withCompanion(t)
  const other = path.join(os.tmpdir(), `bw-${process.pid}.json`)
  fs.writeFileSync(other, JSON.stringify({ persona: { name: '来自环境变量' } }))
  process.env.BILI_WHALE_CONFIG = other
  t.after(() => { delete process.env.BILI_WHALE_CONFIG; fs.rmSync(other, { force: true }) })
  assert.equal(readCompanion().shared.persona.name, '来自环境变量')
})

test('脏数据：类型不对的字段被丢掉；占位符角色名 <角色名> 不算名字；空窗口列表不覆盖', () => {
  const s = pickShared({
    persona: { name: '<角色名>', ownerTitle: 5, selfClaim: '  ' },
    preferences: { like: ['a', 3, '', ' b '], dislike: 'x' },
    night: { windows: [{ start: '20:00' }, 'x', null], skipChance: '0.3', minGapMin: 20 },
    diary: { push: 'yes' },
  })
  assert.deepEqual(s, { preferences: { like: ['a', 'b'] }, night: { minGapMin: 20 } })
  assert.deepEqual(pickShared(null), {})
  assert.deepEqual(pickShared([]), {})
})

test('生效配置：同伴的人设 / 口味 / 作息 / 日记推送盖过自己的；平台相关的（owner / share / risk）仍是自己的', (t) => {
  withCompanion(t, BILI)
  writeConfig({ owner: { handle: 'dy_owner', name: '抖音昵称' }, self: { handle: 'fish1' }, share: { dailyMax: 2 }, preferences: { like: ['自己的'], keywords: ['台灯'] } })
  const eff = readEffectiveConfig()
  assert.equal(eff.persona.name, '阿鲸')
  assert.equal(eff.persona.ownerTitle, '主人')
  assert.deepEqual(eff.preferences.like, ['猫咪', '修理'])
  assert.deepEqual(eff.preferences.keywords, ['台灯'], '抖音自己的搜索关键词保留')
  assert.equal(eff.night.windows[0].start, '21:00')
  assert.equal(eff.diary.push, false)
  assert.equal(eff.owner.handle, 'dy_owner')
  assert.equal(eff.share.dailyMax, 2)
  // 原始的（设置页编辑的那份）不被改写
  assert.deepEqual(readConfig().preferences.like, ['自己的'])
  assert.equal(readConfig().persona.name, '')
})

test('生效配置：同伴填的值同样被夹在我们的范围里（醒来间隔有下限、分享额度不受它影响）', (t) => {
  withCompanion(t, { night: { windows: [{ start: '20:00', end: '24:00', wakes: 99 }], skipChance: 5, minGapMin: 1, maxVideos: 999 }, quota: { shareDaily: 50 } })
  const { night, share } = readEffectiveConfig()
  assert.ok(night.minGapMin >= 5)
  assert.ok(night.skipChance <= 0.95)
  assert.ok(night.maxVideos <= 10)
  assert.ok(night.windows[0].wakes <= 4)
  assert.equal(share.dailyMax, 3, '分享额度只看自己的设置')
})

test('关掉「沿用」/ 没有同伴：生效配置就是自己的', (t) => {
  withCompanion(t, BILI)
  writeConfig({ persona: { name: '自己的名字' }, companion: { useShared: false } })
  assert.equal(readEffectiveConfig().persona.name, '自己的名字')
  assert.equal(effectiveConfig(readConfig(), { found: false }).persona.name, '自己的名字')
  writeConfig({ persona: { name: '自己的名字' } })
  assert.equal(readEffectiveConfig().persona.name, '阿鲸', '默认沿用')
})

test('人设正文：沿用同伴的 persona.md；同伴那边是空的 / 关了沿用 → 用自己的', (t) => {
  withCompanion(t, BILI, '同伴的人设')
  writePersona('自己的人设')
  assert.equal(readEffectivePersona(readConfig()), '同伴的人设')
  assert.equal(readEffectivePersona({ ...readConfig(), companion: { useShared: false } }), '自己的人设')
  fs.writeFileSync(path.join(process.env.HOME, '.bili-ai', 'persona.md'), '   \n')
  assert.equal(readEffectivePersona(readConfig()), '自己的人设')
  assert.equal(readPersona(), '自己的人设', '自己的那份不会被改')
})

test('生物钟：同伴那边改了作息 → 丢掉还没执行的旧计划重排；没变就不动', async (t) => {
  const { root } = withCompanion(t, { night: { windows: [{ start: '22:00', end: '23:00', wakes: 1 }], skipChance: 0 } })
  writeConfig({ enabled: true, owner: { handle: 'o' }, self: { handle: 'f' } })
  const clock = { t: at(2026, 10, 26, 20, 30) }
  const s = createScheduler({ delivery: { send: async () => {} }, now: () => clock.t, random: () => 0.5, cooldownMs: 0 })
  await s.tick()
  const first = loadPlan().plan
  assert.ok(first.atMs >= at(2026, 10, 26, 22, 0) && first.atMs < at(2026, 10, 26, 23, 0))
  await s.tick()
  assert.equal(loadPlan().plan.atMs, first.atMs, '作息没变：计划不动')
  fs.writeFileSync(path.join(root, 'bili-whale.config.json'), JSON.stringify({ night: { windows: [{ start: '21:00', end: '21:30', wakes: 1 }], skipChance: 0 } }))
  await s.tick()
  const second = loadPlan().plan
  assert.ok(second.atMs >= at(2026, 10, 26, 21, 0) && second.atMs < at(2026, 10, 26, 21, 30), '按新作息重排')
})

/* ───────── 设置页接口：/state 里的 companion ───────── */

async function stateOf(t) {
  const routes = createRoutes({
    scheduler: { status: () => ({}), invalidate() {}, wakeNow: async () => ({ ok: true }) },
    rpc: { running: false, call: async () => ({ ok: true }) },
    guard: { status: () => ({ paused: false }) },
    now: () => at(2026, 10, 26, 21),
  })
  const srv = http.createServer((req, res) => routes.handle(req, res, new URL(req.url, 'http://x'), '/state'))
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => { srv.closeAllConnections?.(); srv.close() })
  return (await fetch(`http://127.0.0.1:${srv.address().port}/dsh-tt/api/state`)).json()
}

test('/state：有同伴 → 告诉设置页"并进去"所需的信息和实际共用的值；自己的配置原样返回', async (t) => {
  withCompanion(t, BILI, '同伴的人设')
  writeConfig({ owner: { handle: 'dy' } })
  const s = await stateOf(t)
  assert.equal(s.companion.found, true)
  assert.equal(s.companion.id, 'dsh-bili-whale')
  assert.equal(s.companion.active, true)
  assert.equal(s.companion.shared.persona.name, '阿鲸')
  assert.deepEqual(s.companion.shared.like, ['猫咪', '修理'])
  assert.equal(s.companion.shared.night.windows[0].start, '21:00')
  assert.equal(s.companion.shared.diaryPush, false)
  assert.equal(s.companion.shared.personaChars, '同伴的人设'.length)
  assert.equal(s.config.persona.name, '', '设置页编辑的仍是自己的那份')
  assert.ok(s.companion.file.endsWith('bili-whale.config.json'))
})

test('/state：没有同伴 → found:false', async (t) => {
  withCompanion(t)
  const s = await stateOf(t)
  assert.deepEqual(s.companion, { found: false })
})
