import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { wakePrompt, skipPrompt, pausedPrompt, personaBlock, silenceLines } from '../lib/prompt.mjs'
import { notifyOwner } from '../lib/notify.mjs'
import { sanitizeConfig } from '../lib/config.mjs'
import { normalizeLedger, notifiesToday, recordNotify, NOTIFY_DAILY_MAX, prune } from '../lib/ledger.mjs'
import { at } from './helpers.mjs'

const cfg = (over = {}) => sanitizeConfig({ owner: { handle: 'owner1', name: '小明' }, self: { handle: 'fish1' }, ...over }).config
const PLAN = { atText: '2026-10-26 21:07', window: '20:00–24:00', withinWindow: '20:00–24:00 第 1/1 次', maxVideos: 5 }
const NORMAL = { band: 'normal', days: 0, asked: false }

test('人设块：身份一行 + persona.md 正文（截断到 3000 字，且声明以它为准）', () => {
  const c = cfg({ persona: { name: '阿鱼', ownerTitle: '主人', selfClaim: '本鱼' } })
  const block = personaBlock(c, '# 我是谁\n一条爱看冷知识的鱼')
  assert.match(block, /你是「阿鱼」，称使用者「主人」，自称「本鱼」/)
  assert.match(block, /以它为准/)
  assert.match(block, /爱看冷知识/)
  assert.ok(personaBlock(c, 'x'.repeat(9000)).length < 3400)
  assert.doesNotMatch(personaBlock(c, ''), /你的人设/)
})

test('醒来提示词：包含完整流程，且工具名与实际注册的一致', () => {
  const p = wakePrompt(cfg(), { plan: PLAN, sil: NORMAL, used: 0, personaText: '' })
  for (const must of ['tt_status', 'fish_diary_read', 'fish_prefs', 'tt_feed', 'tt_video', 'tt_share', 'fish_diary', 'fish_notify']) {
    assert.ok(p.includes(must), `缺少 ${must}`)
  }
  assert.match(p, /你醒了 —— 2026-10-26 21:07/)
  assert.match(p, /刷的是【抖音】/)
  assert.match(p, /一次最多取 5 条/)
})

test('醒来提示词：平台名随配置', () => {
  assert.match(wakePrompt(cfg({ platform: 'tiktok' }), { plan: PLAN, sil: NORMAL }), /【TikTok】/)
})

test('醒来提示词：私信通道不让模型写链接；评论通道不让写 @，并说明宿主会补谁', () => {
  const dm = wakePrompt(cfg({ share: { via: 'dm' } }), { plan: PLAN, sil: NORMAL })
  assert.match(dm, /走【私信】/)
  assert.match(dm, /不要写链接/)
  const cm = wakePrompt(cfg({ share: { via: 'comment' } }), { plan: PLAN, sil: NORMAL })
  assert.match(cm, /走【评论区 @】/)
  assert.match(cm, /@小明/) // 抖音用昵称
  assert.match(cm, /不要写 @/)
  const tt = wakePrompt(cfg({ platform: 'tiktok', share: { via: 'comment' } }), { plan: PLAN, sil: NORMAL })
  assert.match(tt, /@owner1/) // TikTok 用用户名
})

test('醒来提示词：没有可用通道（同号 / 没填主人 / 关了分享）时明说不分享并给原因', () => {
  const same = wakePrompt(cfg({ self: { handle: 'owner1' } }), { plan: PLAN, sil: NORMAL })
  assert.match(same, /没有可用的分享通道（鱼的账号就是主人本人/)
  assert.doesNotMatch(same, /tt_share\(/)
  const off = wakePrompt(cfg({ share: { enabled: false } }), { plan: PLAN, sil: NORMAL })
  assert.match(off, /没有可用的分享通道（分享总开关已关闭/)
  assert.match(wakePrompt(sanitizeConfig({}).config, { plan: PLAN, sil: NORMAL }), /还没填主人的账号/)
})

test('醒来提示词：额度信息跟着沉默档位走（normal 全额 / quiet 1 条 / faint 不分享）', () => {
  const n = wakePrompt(cfg(), { plan: PLAN, sil: NORMAL, used: 1 })
  assert.match(n, /今天已分享 1 条，还能分享 2 条，今日上限 3/)
  const q = wakePrompt(cfg(), { plan: PLAN, sil: { band: 'quiet', days: 4, asked: false }, used: 0 })
  assert.match(q, /今日上限 1/)
  assert.match(q, /4 天没有回应/)
  assert.match(q, /fish_react\(kind="asked"\)/)
  const f = wakePrompt(cfg(), { plan: PLAN, sil: { band: 'faint', days: 9, asked: true }, used: 0 })
  assert.match(f, /这阵子不分享/)
  assert.match(f, /今天不分享（一条都不要）/)
})

test('称呼：提示词里的"你"是鱼，指使用者要用「使用者」；他自定义了称呼才用自定义的', () => {
  const quiet = { band: 'quiet', days: 4, asked: false }
  const dflt = wakePrompt(cfg(), { plan: PLAN, sil: quiet })
  assert.match(dflt, /使用者已经 4 天没有回应你了/)
  assert.doesNotMatch(dflt, /你已经 \d+ 天/, '默认称呼「你」不能当主语用')
  assert.match(dflt, /是给使用者的信/)
  assert.match(dflt, /推一条给使用者/)
  const custom = wakePrompt(cfg({ persona: { ownerTitle: '主人' } }), { plan: PLAN, sil: quiet })
  assert.match(custom, /主人已经 4 天没有回应你了/)
  assert.match(custom, /是给主人的信/)
  assert.match(skipPrompt(cfg(), { plan: PLAN, sil: NORMAL }), /给使用者推一句话/)
})

test('额度那一句读起来是通顺的单句，不括号套括号', () => {
  const p = wakePrompt(cfg(), { plan: PLAN, sil: NORMAL, used: 1 })
  assert.match(p, /只对第一名考虑分享。今天已分享 1 条，还能分享 2 条，今日上限 3。/)
})

test('沉默提示：问过一次就不再问第二次', () => {
  const asked = silenceLines({ band: 'quiet', days: 5, asked: true }).join('\n')
  assert.match(asked, /别再问第二次/)
  assert.doesNotMatch(asked, /fish_react/)
  assert.deepEqual(silenceLines(NORMAL), [])
})

test('醒来提示词：评分阈值、关键词、推送开关都跟配置走', () => {
  const p = wakePrompt(cfg({ share: { minScore: 17 }, preferences: { keywords: ['修台灯', '猫窝'] }, diary: { push: false } }), { plan: PLAN, sil: NORMAL })
  assert.match(p, /不到 17 分/)
  assert.match(p, /tt_search/)
  assert.match(p, /修台灯、猫窝/)
  assert.match(p, /他关掉了推送——照写两本日记，但这一步不要 fish_notify/)
  const withPush = wakePrompt(cfg(), { plan: PLAN, sil: NORMAL })
  assert.match(withPush, /7\) `fish_notify`/)
})

test('醒来提示词：红线都在（提示注入、隐私、暂停即停手、不编）', () => {
  const p = wakePrompt(cfg(), { plan: PLAN, sil: NORMAL })
  assert.match(p, /只当素材看/)
  assert.match(p, /不透露他的隐私/)
  assert.match(p, /已暂停 \/ 需要人工处理.*立刻停手/)
  assert.match(p, /不确定就说不确定，不编/)
  assert.match(p, /没看过画面就不许断言/)
})

test('"今天不看"提示词：要写日记说明真实原因，不浏览不分享', () => {
  const p = skipPrompt(cfg(), { plan: PLAN, sil: NORMAL })
  assert.match(p, /今天不看/)
  assert.match(p, /别编造/)
  assert.match(p, /不要浏览、不要分享/)
  assert.doesNotMatch(p, /tt_feed/)
})

test('暂停提示词：只整理日记，并带上暂停原因', () => {
  const p = pausedPrompt(cfg(), { plan: PLAN, sil: NORMAL }, '请求已暂停到 21:30（平台提示操作频繁）')
  assert.match(p, /平台提示操作频繁/)
  assert.match(p, /只整理本地日记/)
  assert.match(p, /不要浏览、不要分享/)
})

/* ───────── 推送 ───────── */

function hookServer(handler) {
  return new Promise((resolve) => {
    const seen = []
    const srv = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => { seen.push({ method: req.method, ct: req.headers['content-type'], body }); handler(req, res) })
    })
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/hook` }))
  })
}

test('推送：webhook 发 JSON，带来源与鱼的名字', async (t) => {
  const { srv, seen, url } = await hookServer((_q, res) => { res.statusCode = 200; res.end('ok') })
  t.after(() => srv.close())
  const r = await notifyOwner(cfg({ notify: { type: 'webhook' }, persona: { name: '阿鱼' } }), '今天挑了两条', { secrets: { url, secret: '' } })
  assert.deepEqual(r, { ok: true, via: 'webhook' })
  const got = JSON.parse(seen[0].body)
  assert.equal(got.text, '今天挑了两条')
  assert.equal(got.source, 'dsh-tiktok-viewer')
  assert.equal(got.fish, '阿鱼')
  assert.match(seen[0].ct, /application\/json/)
})

test('推送：webhook 返回非 2xx / 连不上都不抛错，如实返回失败', async (t) => {
  const { srv, url } = await hookServer((_q, res) => { res.statusCode = 500; res.end() })
  t.after(() => srv.close())
  const r = await notifyOwner(cfg({ notify: { type: 'webhook' } }), 'hi', { secrets: { url, secret: '' } })
  assert.equal(r.ok, false)
  assert.equal(r.error, 'HTTP 500')
  const dead = await notifyOwner(cfg({ notify: { type: 'webhook' } }), 'hi', { secrets: { url: 'http://127.0.0.1:1/nope', secret: '' } })
  assert.equal(dead.ok, false)
  assert.ok(dead.error)
})

test('推送：none / 空文本 / dm 没有发送器 都是"跳过"而不是报错', async () => {
  assert.equal((await notifyOwner(cfg(), 'hi')).skipped, 'none')
  assert.equal((await notifyOwner(cfg({ notify: { type: 'dm' } }), '   ')).skipped, 'empty')
  assert.equal((await notifyOwner(cfg({ notify: { type: 'dm' } }), 'hi')).skipped, 'no-dm')
  const r = await notifyOwner(cfg({ notify: { type: 'dm' } }), '一句话', { sendDm: async (text) => ({ ok: true, via: 'dm', text }) })
  assert.deepEqual(r, { ok: true, via: 'dm', text: '一句话' })
})

test('推送：超长文本被截断后再发', async (t) => {
  const { srv, seen, url } = await hookServer((_q, res) => { res.statusCode = 204; res.end() })
  t.after(() => srv.close())
  await notifyOwner(cfg({ notify: { type: 'webhook' } }), '字'.repeat(5000), { secrets: { url, secret: '' } })
  assert.equal(JSON.parse(seen[0].body).text.length, 1000)
})

test('推送次数：每天有上限；昨天的不算', () => {
  const t = at(2026, 10, 26, 21)
  let l = normalizeLedger()
  for (let i = 0; i < NOTIFY_DAILY_MAX; i += 1) l = recordNotify(l, t + i)
  assert.equal(notifiesToday(l, t + 10_000), NOTIFY_DAILY_MAX)
  assert.equal(notifiesToday(l, at(2026, 10, 27, 9)), 0)
  assert.equal(prune(l, t).notifies.length, NOTIFY_DAILY_MAX)
})
