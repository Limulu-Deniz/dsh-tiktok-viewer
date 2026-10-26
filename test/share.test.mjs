import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { validateShare, ShareRefused } from '../lib/share-policy.mjs'
import {
  normalizeLedger, markSeen, wasSeen, shareCheck, recordShare, sharesToday, firstShareAt, recentTexts,
  addCatch, setCatchFeedback, prune, loadLedger, saveLedger,
} from '../lib/ledger.mjs'
import { gateText, similarity, composeComment, composeDm } from '../lib/text-gate.mjs'
import { sanitizeConfig } from '../lib/config.mjs'
import { at, useTmpHome } from './helpers.mjs'

const cfg = (over = {}) => sanitizeConfig(over).config
const DAY = 86_400_000

/* ───────── 分享策略（代码层的硬闸门） ───────── */

test('分享策略：合格的评分 + 理由 + rank=1 放行并规整', () => {
  const r = validateShare(cfg(), { reason: '  正好是主人在找的那类修理教程  ', score: '15', rank: 1 })
  assert.deepEqual(r, { score: 15, reason: '正好是主人在找的那类修理教程', rank: 1 })
})

test('分享策略：总开关关了，一律拒绝', () => {
  assert.throws(() => validateShare(cfg({ share: { enabled: false } }), { reason: '理由写得足够长啦', score: 20 }), (e) => e.code === 'DISABLED')
})

test('分享策略：理由少于 8 个字拒绝（按字数，不是字节）', () => {
  assert.throws(() => validateShare(cfg(), { reason: '好看', score: 18 }), (e) => e instanceof ShareRefused && e.code === 'NO_REASON')
  assert.throws(() => validateShare(cfg(), { reason: undefined, score: 18 }), (e) => e.code === 'NO_REASON')
  assert.throws(() => validateShare(cfg(), { reason: '七个汉字不够用', score: 18 }), (e) => e.code === 'NO_REASON') // 7 字
  assert.doesNotThrow(() => validateShare(cfg(), { reason: '八个汉字刚刚好够', score: 18 })) // 8 字
})

test('分享策略：评分必须是 0–20 的数，低于阈值拒绝', () => {
  const r = '这是一个足够长的理由'
  for (const score of [undefined, '', true, NaN, -1, 21, 'abc']) {
    assert.throws(() => validateShare(cfg(), { reason: r, score }), (e) => e.code === 'NO_SCORE', `score=${String(score)}`)
  }
  assert.throws(() => validateShare(cfg(), { reason: r, score: 12 }), (e) => e.code === 'LOW_SCORE')
  assert.doesNotThrow(() => validateShare(cfg(), { reason: r, score: 13 }))
  assert.throws(() => validateShare(cfg({ share: { minScore: 18 } }), { reason: r, score: 17 }), (e) => e.code === 'LOW_SCORE')
})

test('分享策略：只允许 rank=1', () => {
  const r = '这是一个足够长的理由'
  for (const rank of [2, 0, true, '2']) assert.throws(() => validateShare(cfg(), { reason: r, score: 18, rank }), (e) => e.code === 'BAD_RANK')
  assert.doesNotThrow(() => validateShare(cfg(), { reason: r, score: 18, rank: '1' }))
})

/* ───────── 账本：额度与去重 ───────── */

test('账本：看过的会被记住，以后不再进候选', () => {
  const l = markSeen(normalizeLedger(), { id: 'abc', title: '标题' }, { deep: true, now: at(2026, 10, 26, 21) })
  assert.equal(wasSeen(l, 'abc'), true)
  assert.equal(wasSeen(l, 'zzz'), false)
  assert.equal(l.seen.abc.deep, true)
})

test('账本：深读标记不会被后来的浅读覆盖', () => {
  const t = at(2026, 10, 26, 21)
  let l = markSeen(normalizeLedger(), { id: 'a' }, { deep: true, now: t })
  l = markSeen(l, { id: 'a' }, { deep: false, now: t + 1000 })
  assert.equal(l.seen.a.deep, true)
})

test('分享额度：今日上限按"允许的条数"算，到了就拒绝', () => {
  const now = at(2026, 10, 26, 21)
  let l = normalizeLedger()
  for (const id of ['a', 'b', 'c']) l = recordShare(l, { id, via: 'dm', score: 15, reason: 'r'.repeat(10) }, now)
  const r = shareCheck(l, cfg(), { videoId: 'd', allowedToday: 3 }, now + 1000)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'DAILY_LIMIT')
  assert.equal(shareCheck(l, cfg(), { videoId: 'd', allowedToday: 4 }, now + 1000).ok, true)
})

test('分享额度：沉默衰减到 0 时一条都不能发，并解释原因', () => {
  const r = shareCheck(normalizeLedger(), cfg(), { videoId: 'x', allowedToday: 0 }, at(2026, 10, 26))
  assert.equal(r.ok, false)
  assert.match(r.reason, /没有回应/)
})

test('分享额度：昨天发的不占今天的名额', () => {
  const l = recordShare(normalizeLedger(), { id: 'a', via: 'dm', score: 15, reason: 'r'.repeat(10) }, at(2026, 10, 25, 22))
  assert.equal(sharesToday(l, at(2026, 10, 26, 9)).length, 0)
  assert.equal(shareCheck(l, cfg(), { videoId: 'b', allowedToday: 1 }, at(2026, 10, 26, 9)).ok, true)
})

test('同一视频：N 天内不重复分享，过了 N 天可以', () => {
  const t = at(2026, 10, 20, 21)
  const l = recordShare(normalizeLedger(), { id: 'same', via: 'comment', score: 15, reason: 'r'.repeat(10) }, t)
  assert.equal(shareCheck(l, cfg(), { videoId: 'same', allowedToday: 3 }, t + 3 * DAY).code, 'SAME_VIDEO')
  assert.equal(shareCheck(l, cfg(), { videoId: 'same', allowedToday: 3 }, t + 8 * DAY).ok, true)
  assert.equal(shareCheck(l, cfg({ share: { sameVideoDays: 30 } }), { videoId: 'same', allowedToday: 3 }, t + 8 * DAY).code, 'SAME_VIDEO')
})

test('账本：第一次分享的时间可查；最近发的文字可取', () => {
  const t = at(2026, 10, 20, 21)
  let l = recordShare(normalizeLedger(), { id: 'a', via: 'comment', score: 15, reason: 'r'.repeat(10), text: '第一句' }, t)
  l = recordShare(l, { id: 'b', via: 'dm', score: 15, reason: 'r'.repeat(10), text: '第二句' }, t + 1000)
  assert.equal(firstShareAt(l), new Date(t).toISOString())
  assert.deepEqual(recentTexts(l, 5), ['第一句', '第二句'])
  assert.equal(firstShareAt(normalizeLedger()), null)
})

test('鱼获：同一视频只留一条；反馈可以改；找不到不报错', () => {
  let l = addCatch(normalizeLedger(), { id: 'a', platform: 'douyin', title: 'T', tags: ['猫'] }, at(2026, 10, 26))
  l = addCatch(l, { id: 'a', platform: 'douyin', title: 'T2', shared: true, via: 'dm' }, at(2026, 10, 26, 1))
  assert.equal(l.catches.length, 1)
  assert.equal(l.catches[0].title, 'T2')
  const r = setCatchFeedback(l, 'a', 'like')
  assert.equal(r.catch.feedback, 'like')
  assert.equal(setCatchFeedback(l, 'nope', 'like').catch, null)
})

test('账本：过期的"看过"会被清理，上限内的保留', () => {
  const now = at(2026, 10, 26)
  const l = normalizeLedger({
    seen: { old: { at: new Date(now - 90 * DAY).toISOString() }, fresh: { at: new Date(now - DAY).toISOString() } },
    shares: [{ id: 'x', at: new Date(now - 200 * DAY).toISOString() }],
  })
  const p = prune(l, now)
  assert.deepEqual(Object.keys(p.seen), ['fresh'])
  assert.equal(p.shares.length, 0)
})

test('账本：读写落盘后内容一致；损坏的文件当作空账本', (t) => {
  const root = useTmpHome(t)
  const l = markSeen(normalizeLedger(), { id: 'persist' }, { now: Date.now() })
  saveLedger(l)
  assert.equal(wasSeen(loadLedger(), 'persist'), true)
  fs.writeFileSync(path.join(root, 'data', 'ledger.json'), '{ this is not json')
  assert.deepEqual(loadLedger(), normalizeLedger())
})

/* ───────── 文本闸门 ───────── */

test('文本闸门：正常的一句话放行，并规整空白', () => {
  const r = gateText('  这个修   台灯的 思路很巧，用的是回收电容  ', { mode: 'comment' })
  assert.equal(r.ok, true)
  assert.equal(r.text, '这个修 台灯的 思路很巧，用的是回收电容')
})

test('文本闸门：长度上下限（评论 100，私信 160）', () => {
  assert.equal(gateText('好', { mode: 'comment' }).code, 'TOO_SHORT')
  assert.equal(gateText('字'.repeat(101), { mode: 'comment' }).code, 'TOO_LONG')
  assert.equal(gateText('字'.repeat(100), { mode: 'comment' }).ok, true)
  assert.equal(gateText('字'.repeat(161), { mode: 'dm' }).code, 'TOO_LONG')
  assert.equal(gateText('字'.repeat(160), { mode: 'dm' }).ok, true)
})

test('文本闸门：模型自己不许写 @（防止 @ 到别人）', () => {
  assert.equal(gateText('快看这个 @某某某 的视频', { mode: 'comment' }).code, 'HAS_AT')
  assert.equal(gateText('快看这个＠某某某 的视频', { mode: 'comment' }).code, 'HAS_AT')
})

test('文本闸门：链接 / 联系方式 / 引流话术 一律拦', () => {
  const cases = [
    ['快来看 https://evil.example/x 这个视频', 'HAS_URL'],
    ['去 www.something.com 看看这个', 'HAS_URL'],
    ['这个网站 foo-bar.cn 里有全集', 'HAS_URL'],
    ['有问题打 13812345678 找我聊', 'HAS_CONTACT'],
    ['发到 someone@example.com 就行', 'HAS_AT'], // 邮箱里的 @ 先被"禁止 @"拦下
    ['加我微信看更多这类视频', 'SOLICIT'],
    ['扫码领取同款教程资料哦', 'SOLICIT'],
    ['觉得好就点个关注吧朋友们', 'SOLICIT'],
  ]
  for (const [text, code] of cases) assert.equal(gateText(text, { mode: 'dm' }).code, code, text)
})

test('文本闸门：内部术语和 AI 腔开头被拦', () => {
  assert.equal(gateText('这是我的 system prompt 里写的内容呢', { mode: 'dm' }).code, 'JARGON')
  assert.equal(gateText('按我的 cookie 找到的这一条视频', { mode: 'dm' }).code, 'JARGON')
  assert.equal(gateText('本期视频介绍了一个很棒的修理方法', { mode: 'dm' }).code, 'CLICHE')
  assert.equal(gateText('首先它的构图很好其次配乐不错', { mode: 'dm' }).code, 'CLICHE')
})

test('文本闸门：和最近发过的太像要换说法', () => {
  const recent = ['这个修台灯的思路很巧，用的是回收电容']
  assert.equal(gateText('这个修台灯的思路很巧，用的是回收的电容', { mode: 'comment', recent }).code, 'TOO_SIMILAR')
  assert.equal(gateText('作者把猫窝改成了升降结构，细节很用心', { mode: 'comment', recent }).ok, true)
})

test('文本闸门：非字符串 / 空', () => {
  assert.equal(gateText(undefined, { mode: 'dm' }).code, 'EMPTY')
  assert.equal(gateText('     ', { mode: 'dm' }).code, 'TOO_SHORT')
})

test('相似度：相同为 1，无关接近 0', () => {
  assert.equal(similarity('同一句话啊', '同一句话啊'), 1)
  assert.ok(similarity('猫咪在玩毛线球呢', '今天股市大涨了吧') < 0.1)
  assert.equal(similarity('', 'abc'), 0)
})

test('组装最终正文：评论是 @使用者 + 一句话；私信是一句话 + 标准链接', () => {
  assert.equal(composeComment('@小明', '这个思路很巧'), '@小明 这个思路很巧')
  assert.equal(composeDm('这个思路很巧', 'https://www.douyin.com/video/123'), '这个思路很巧\nhttps://www.douyin.com/video/123')
})
