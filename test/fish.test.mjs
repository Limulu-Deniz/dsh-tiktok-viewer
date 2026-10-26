import test from 'node:test'
import assert from 'node:assert/strict'
import {
  newFish, normalizeFish, stageOf, nextStage, gain, react, applyLearned, hungerOf,
  silenceDays, silenceBand, sharesAllowed, view, XP,
} from '../lib/fish.mjs'
import { tokensOf, phraseHits, scoreVideo, rankCandidates } from '../lib/prefs.mjs'
import { appendDiary, readDiary } from '../lib/diary.mjs'
import { at, useTmpHome } from './helpers.mjs'

const DAY = 86_400_000
const SHARE = { silentAfterDays: 3, silentStopDays: 7 }

/* ───────── 鱼：成长与反应 ───────── */

test('成长阶段：按经验阈值升级，并给出离下一阶段还差多少', () => {
  assert.equal(stageOf(0).label, '鱼苗')
  assert.equal(stageOf(29).label, '鱼苗')
  assert.equal(stageOf(30).label, '小鱼')
  assert.equal(stageOf(120).label, '大肥鱼')
  assert.equal(stageOf(9999).label, '鲸鱼')
  assert.deepEqual({ l: nextStage(10).label, n: nextStage(10).need }, { l: '小鱼', n: 20 })
  assert.equal(nextStage(500), null)
})

test('事件：加经验、加计数；醒来类事件记下时间；未知事件不动', () => {
  const t = at(2026, 10, 26, 21)
  let f = newFish('阿鱼', t)
  f = gain(f, 'wake', t)
  f = gain(f, 'share', t)
  assert.equal(f.xp, XP.wake + XP.share)
  assert.equal(f.counters.wakes, 1)
  assert.equal(f.counters.shares, 1)
  assert.equal(f.lastWakeAt, new Date(t).toISOString())
  assert.equal(gain(f, 'fly-away', t), f)
})

test('反应：👍 加经验并强化标签；👎 削弱标签但也算长大；聊天不改偏好', () => {
  const t = at(2026, 10, 26, 21)
  let f = newFish('阿鱼', t)
  f = react(f, { kind: 'like', tags: ['猫咪', '修理'], now: t })
  assert.equal(f.xp, XP.like)
  assert.deepEqual(f.learned, { 猫咪: 1, 修理: 1 })
  f = react(f, { kind: 'dislike', tags: ['猫咪'], now: t })
  assert.equal(f.learned.猫咪, -0.5)
  assert.equal(f.xp, XP.like + XP.dislike)
  const chatted = react(f, { kind: 'chat', tags: ['猫咪'], now: t })
  assert.deepEqual(chatted.learned, f.learned)
  assert.equal(chatted.lastReactionAt, new Date(t).toISOString())
  assert.throws(() => react(f, { kind: 'shrug' }))
})

test('偏好权重：夹在 [-6,6]，归零就删掉，最多 60 个', () => {
  let l = {}
  for (let i = 0; i < 20; i += 1) l = applyLearned(l, ['a'], 1)
  assert.equal(l.a, 6)
  l = applyLearned({ a: 1 }, ['a'], -1)
  assert.deepEqual(l, {})
  let many = {}
  for (let i = 0; i < 80; i += 1) many = applyLearned(many, [`t${i}`], 1)
  assert.equal(Object.keys(many).length, 60)
  assert.deepEqual(applyLearned({}, ['', '  '], 1), {})
})

test('标签归一：大小写、空白不影响', () => {
  assert.deepEqual(applyLearned({}, ['  Cat '], 1), { cat: 1 })
  assert.deepEqual(applyLearned({ cat: 1 }, ['CAT'], 1), { cat: 2 })
})

test('损坏 / 缺字段的鱼状态会被补全而不是崩溃', () => {
  assert.equal(normalizeFish(null).name, '小鱼')
  const f = normalizeFish({ xp: 50, counters: { wakes: 3 }, learned: 'oops' }, '阿鱼')
  assert.equal(f.xp, 50)
  assert.equal(f.counters.shares, 0)
  assert.deepEqual(f.learned, {})
})

test('饥饿度：只是心情，按多久没出去游算', () => {
  const t = at(2026, 10, 26, 21)
  assert.equal(hungerOf(newFish('x', t), t).level, 'hungry') // 从没出去过
  const f = gain(newFish('x', t), 'wake', t)
  assert.equal(hungerOf(f, t + 5 * 3_600_000).level, 'full')
  assert.equal(hungerOf(f, t + 20 * 3_600_000).level, 'peckish')
  assert.equal(hungerOf(f, t + 40 * 3_600_000).level, 'hungry')
})

/* ───────── 沉默衰减（代码强制的额度） ───────── */

test('沉默：从没有任何反应也没分享过 → 0 天、normal', () => {
  const f = newFish('x', at(2026, 10, 1))
  assert.deepEqual(silenceBand(f, SHARE, null, at(2026, 10, 26)).band, 'normal')
  assert.equal(silenceDays(f, null, at(2026, 10, 26)), 0)
})

test('沉默：从第一次分享起算；有反应就以最近一次反应为准', () => {
  const now = at(2026, 10, 26, 12)
  const f = newFish('x', now - 30 * DAY)
  assert.equal(silenceDays(f, new Date(now - 4 * DAY).toISOString(), now), 4)
  const reacted = { ...f, lastReactionAt: new Date(now - DAY).toISOString() }
  assert.equal(silenceDays(reacted, new Date(now - 10 * DAY).toISOString(), now), 1)
})

test('沉默：3 天起 quiet，7 天起 faint；回来一次就恢复', () => {
  const now = at(2026, 10, 26, 12)
  const first = new Date(now - 30 * DAY).toISOString()
  const base = newFish('x', now - 60 * DAY)
  const band = (days) => silenceBand({ ...base, lastReactionAt: new Date(now - days * DAY).toISOString() }, SHARE, first, now).band
  assert.equal(band(2), 'normal')
  assert.equal(band(3), 'quiet')
  assert.equal(band(6), 'quiet')
  assert.equal(band(7), 'faint')
  assert.equal(band(0), 'normal')
})

test('沉默：问过一次"在忙吗"后不再问，直到他有新反应', () => {
  const now = at(2026, 10, 26, 12)
  const base = { ...newFish('x', now - 60 * DAY), lastReactionAt: new Date(now - 5 * DAY).toISOString() }
  assert.equal(silenceBand(base, SHARE, null, now).asked, false)
  const asked = { ...base, askedAt: new Date(now - 2 * DAY).toISOString() }
  assert.equal(silenceBand(asked, SHARE, null, now).asked, true)
  const replied = { ...asked, lastReactionAt: new Date(now - DAY).toISOString() }
  assert.equal(silenceBand(replied, SHARE, null, now).asked, false)
})

test('额度随沉默档位衰减：normal 全额、quiet 最多 1、faint 为 0', () => {
  assert.equal(sharesAllowed('normal', 3), 3)
  assert.equal(sharesAllowed('quiet', 3), 1)
  assert.equal(sharesAllowed('quiet', 0), 0)
  assert.equal(sharesAllowed('faint', 3), 0)
})

test('界面快照：心情随档位变化，沉默优先于饥饿', () => {
  const now = at(2026, 10, 26, 12)
  const base = gain(newFish('阿鱼', now - 10 * DAY), 'wake', now - 100 * 3_600_000)
  assert.equal(view(base, SHARE, null, now).mood, 'hungry')
  const lonely = { ...base, lastReactionAt: new Date(now - 9 * DAY).toISOString() }
  assert.equal(view(lonely, SHARE, null, now).mood, 'lonely')
  const v = view({ ...base, learned: { 猫: 3, 狗: -2 } }, SHARE, null, now)
  assert.equal(v.learnedTop[0][0], '猫')
  assert.equal(v.stage.label, '鱼苗')
})

/* ───────── 偏好打分 ───────── */

test('偏好短语拆词：保留 ≥2 字的词，按"与 / 和 / 及 / 空格"切', () => {
  assert.deepEqual(tokensOf('AI 工具与插件'), ['ai', '工具', '插件'])
  assert.deepEqual(tokensOf('猫咪'), ['猫咪'])
  assert.deepEqual(tokensOf('a/b 的'), [])
})

test('短语命中：整句出现，或拆开后至少一半的词出现', () => {
  assert.equal(phraseHits('AI 工具与插件', '今天分享一个ai插件的用法'), true) // ai + 插件 = 2/3
  assert.equal(phraseHits('AI 工具与插件', '今天的午饭很好吃'), false)
  assert.equal(phraseHits('猫咪', '一只猫咪在睡觉'), true)
  assert.equal(phraseHits('', 'anything'), false)
})

const PREFS = { like: ['猫咪', '手作与修理'], dislike: ['带货'], keywords: ['台灯'] }

test('打分：喜欢加分、不喜欢重扣、关键词加分；广告 / 直播压到底', () => {
  const now = at(2026, 10, 26)
  const good = scoreVideo({ id: 'a', desc: '猫咪的手作猫窝，顺便修了台灯' }, PREFS, {}, now)
  const bad = scoreVideo({ id: 'b', desc: '猫咪粮食带货链接在评论区' }, PREFS, {}, now)
  assert.ok(good.score > bad.score)
  assert.deepEqual(good.hits.like.sort(), ['手作与修理', '猫咪'].sort())
  assert.deepEqual(bad.hits.dislike, ['带货'])
  assert.ok(scoreVideo({ id: 'c', desc: '猫咪', isAd: true }, PREFS, {}, now).score < 0)
  assert.ok(scoreVideo({ id: 'd', desc: '猫咪', isLive: true }, PREFS, {}, now).score < scoreVideo({ id: 'd', desc: '猫咪' }, PREFS, {}, now).score)
})

test('打分：学到的偏好起作用（被赞的标签加分、被否的减分），并有上限', () => {
  const now = at(2026, 10, 26)
  const v = { id: 'a', desc: '一个关于咖啡的视频', tags: ['咖啡'] }
  const base = scoreVideo(v, PREFS, {}, now).score
  assert.ok(scoreVideo(v, PREFS, { 咖啡: 3 }, now).score > base)
  assert.ok(scoreVideo(v, PREFS, { 咖啡: -3 }, now).score < base)
  assert.ok(scoreVideo(v, PREFS, { 咖啡: 6, 视频: 6, 关于: 6 }, now).score - base <= 6)
})

test('打分：评论数只是弱信号（封顶），新视频略加分', () => {
  const now = at(2026, 10, 26)
  const quiet = scoreVideo({ id: 'a', desc: 'x', commentCount: 0 }, PREFS, {}, now).score
  const loud = scoreVideo({ id: 'a', desc: 'x', commentCount: 10_000_000 }, PREFS, {}, now).score
  assert.ok(loud - quiet <= 1.5)
  const fresh = scoreVideo({ id: 'a', desc: 'x', createTime: Math.floor((now - DAY) / 1000) }, PREFS, {}, now).score
  assert.ok(fresh > quiet)
})

test('排序：去掉看过的和广告；同分保持平台原顺序', () => {
  const now = at(2026, 10, 26)
  const vids = [
    { id: '1', desc: '无关内容' },
    { id: '2', desc: '猫咪' },
    { id: '3', desc: '无关内容二' },
    { id: '4', desc: '猫咪', isAd: true },
    { id: '5', desc: '猫咪' },
  ]
  const ranked = rankCandidates(vids, PREFS, {}, (id) => id === '5', now)
  assert.deepEqual(ranked.map((v) => v.id), ['2', '1', '3'])
  assert.deepEqual(rankCandidates([null, {}, { id: '' }], PREFS, {}, () => false, now), [])
})

/* ───────── 日记 ───────── */

test('日记：追加写，两本分开；读最近一段时从条目开头截起', (t) => {
  useTmpHome(t)
  appendDiary('owner', '第一天，看了三条。', at(2026, 10, 25, 21, 5))
  appendDiary('owner', '第二天，什么都没发。', at(2026, 10, 26, 21, 7))
  appendDiary('private', '偏好校准：他好像不爱看美食。', at(2026, 10, 26, 21, 8))
  const owner = readDiary('owner')
  assert.match(owner, /## 2026-10-25 21:05/)
  assert.match(owner, /第二天/)
  assert.doesNotMatch(owner, /偏好校准/)
  assert.match(readDiary('private'), /不爱看美食/)
})

test('日记：读的时候截尾，并且从完整的一条开始', (t) => {
  useTmpHome(t)
  for (let i = 0; i < 40; i += 1) appendDiary('owner', `第 ${i} 条：` + '字'.repeat(100), at(2026, 10, 1, 8, i))
  const tail = readDiary('owner', 1000)
  assert.ok(tail.length <= 1000)
  assert.ok(tail.startsWith('## '), '应从某条日记的标题开始')
  assert.match(tail, /第 39 条/)
})

test('日记：空内容、未知种类都拒绝；超长内容被截断；没写过读出来是空串', (t) => {
  useTmpHome(t)
  assert.equal(readDiary('owner'), '')
  assert.throws(() => appendDiary('owner', '   '))
  assert.throws(() => appendDiary('secret', 'x'))
  assert.throws(() => readDiary('secret'))
  assert.equal(appendDiary('owner', 'x'.repeat(9000)).chars, 6000)
})
