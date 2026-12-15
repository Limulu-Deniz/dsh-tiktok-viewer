import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createToolImpl, slim } from '../lib/tool-impl.mjs'
import { writeConfig } from '../lib/config.mjs'
import { loadLedger, saveLedger, markSeen, recordShare, normalizeLedger } from '../lib/ledger.mjs'
import { loadFish, saveFish } from '../lib/state.mjs'
import { writeSecrets } from '../lib/secrets.mjs'
import { newFish, react } from '../lib/fish.mjs'
import { readDiary } from '../lib/diary.mjs'
import douyin from '../driver/platforms/douyin.mjs'
import * as F from './fixtures/platform-data.mjs'
import { useTmpHome, at } from './helpers.mjs'

const FISH = { agent: { id: 'tt-fish' } }
const NOW = at(2026, 10, 26, 21, 30)
const VIDS = douyin.parse.feed(F.douyinFeed) // A（修理）、B（猫咪）、广告、直播
const A = VIDS[0]
const DAY = 86_400_000

/** 假驱动：按方法名返回；记录每次调用，断言"没有去碰平台" */
function fakeRpc(handlers = {}) {
  const calls = []
  return {
    calls,
    async call(method, params, opts) {
      calls.push({ method, params, opts })
      const h = handlers[method]
      if (h === undefined) return { ok: false, code: 'UNHANDLED', error: `没准备 ${method}` }
      return typeof h === 'function' ? h(params) : h
    },
  }
}

const base = (over = {}) => ({
  enabled: true,
  platform: 'douyin',
  owner: { handle: 'owner1', name: '小明' },
  self: { handle: 'fish1' },
  share: { dryRun: false, via: 'dm' },
  persona: { name: '阿鱼' },
  ...over,
})

function setup(t, { cfg = base(), rpc = fakeRpc(), seed } = {}) {
  useTmpHome(t)
  writeConfig(cfg)
  const impl = createToolImpl({ rpc, now: () => NOW })
  if (seed) seed(impl)
  return { impl, rpc }
}

/** 先"见过"并"读细"一条视频，才有资格分享 */
async function readOne(impl, rpc, video = A) {
  rpc.call = fakeRpc({ feed: { ok: true, videos: [video] }, video: { ok: true, video, comments: [], frames: [], notes: [], hasCaptions: false } }).call
  const listed = await impl.invoke('tt_feed', { n: 5 }, FISH)
  assert.equal(listed.ok, true, JSON.stringify(listed))
  const read = await impl.invoke('tt_video', { id: video.id }, FISH)
  assert.equal(read.ok, true, JSON.stringify(read))
}

/* ───────── 只属于鱼自己的会话 ───────── */

test('任何工具在别的会话里都不能用（即使预设被用到了别处）', async (t) => {
  const { impl, rpc } = setup(t)
  for (const name of impl.names) {
    for (const exec of [undefined, { agent: { id: 'someone-else' } }, { agent: {} }]) {
      const r = await impl.invoke(name, {}, exec)
      assert.equal(r.code, 'NOT_FISH_SESSION', `${name} / ${JSON.stringify(exec)}`)
    }
  }
  assert.equal(rpc.calls.length, 0, '一次都没有去碰驱动')
})

test('未知工具名报错而不是调用到原型链上的东西', async (t) => {
  const { impl } = setup(t)
  for (const name of ['constructor', 'toString', '__proto__', 'nope']) assert.equal((await impl.invoke(name, {}, FISH)).code, 'UNKNOWN_TOOL')
})

/* ───────── 状态 ───────── */

test('status：登录 + 未暂停 → ready；带上额度、通道、试运行、沉默档位', async (t) => {
  const rpc = fakeRpc({
    whoami: { ok: true, loggedIn: true },
    trafficStatus: { paused: false, read: { day: 10, dayMax: 100 }, write: { day: 1, dayMax: 12 } },
  })
  const { impl } = setup(t, { rpc, cfg: base({ share: { dryRun: true } }) })
  const r = await impl.invoke('tt_status', {}, FISH)
  assert.equal(r.ok, true)
  assert.equal(r.ready, true)
  assert.equal(r.platform, 'douyin')
  assert.deepEqual(r.budgets, { readLeftToday: 90, writeLeftToday: 11 })
  assert.equal(r.share.channel, 'dm')
  assert.equal(r.share.dryRun, true)
  assert.equal(r.share.allowedToday, 3)
  assert.equal(r.silence.band, 'normal')
  assert.equal('fish' in r, false, '状态里不再有养成信息')
})

test('status：没登录 → 不 ready 并给出怎么办；暂停 / 需要人工处理 → 不 ready 并说明原因', async (t) => {
  const a = setup(t, { rpc: fakeRpc({ whoami: { ok: true, loggedIn: false, hint: '去扫码登录' }, trafficStatus: { paused: false, read: { day: 0, dayMax: 1 }, write: { day: 0, dayMax: 1 } } }) })
  const r1 = await a.impl.invoke('tt_status', {}, FISH)
  assert.equal(r1.ready, false)
  assert.equal(r1.hint, '去扫码登录')

  const b = setup(t, { rpc: fakeRpc({ whoami: { ok: true, loggedIn: true }, trafficStatus: { paused: true, manual: { reason: '出现滑块验证' }, read: { day: 0, dayMax: 1 }, write: { day: 0, dayMax: 1 } } }) })
  const r2 = await b.impl.invoke('tt_status', {}, FISH)
  assert.equal(r2.ready, false)
  assert.equal(r2.paused, true)
  assert.match(r2.pauseReason, /需要人工处理：出现滑块验证/)

  const c = setup(t, { rpc: fakeRpc({ whoami: { ok: true, loggedIn: true }, trafficStatus: { paused: true, reason: '平台提示操作频繁', read: { day: 0, dayMax: 1 }, write: { day: 0, dayMax: 1 } } }) })
  assert.match((await c.impl.invoke('tt_status', {}, FISH)).pauseReason, /请求保护暂停中：平台提示操作频繁/)
})

test('status：驱动起不来 → ok:false 并带原因，不抛错', async (t) => {
  const rpc = { call: async () => { throw Object.assign(new Error('驱动进程退出了'), { code: 'DRIVER_EXIT' }) } }
  const { impl } = setup(t, { rpc })
  const r = await impl.invoke('tt_status', {}, FISH)
  assert.equal(r.ok, false)
  assert.equal(r.ready, false)
  assert.match(r.error, /驱动进程退出了/)
})

test('status：沉默衰减反映到今日额度（quiet → 1，faint → 0）', async (t) => {
  const { impl, rpc } = setup(t)
  rpc.call = async (m) => (m === 'whoami' ? { ok: true, loggedIn: true } : { paused: false, read: { day: 0, dayMax: 1 }, write: { day: 0, dayMax: 1 } })
  const fish = react(newFish(NOW - 30 * DAY), { kind: 'chat', now: NOW - 5 * DAY })
  saveFish(fish)
  assert.equal((await impl.invoke('tt_status', {}, FISH)).share.allowedToday, 1)
  saveFish({ ...fish, lastReactionAt: new Date(NOW - 9 * DAY).toISOString() })
  const r = await impl.invoke('tt_status', {}, FISH)
  assert.equal(r.share.allowedToday, 0)
  assert.equal(r.silence.band, 'faint')
})

test('prefs：偏好 + 学到的（正 / 负）', async (t) => {
  const { impl } = setup(t, { cfg: base({ preferences: { like: ['猫咪'], dislike: ['带货'], keywords: ['台灯'] } }) })
  saveFish({ ...newFish(NOW), learned: { 修理: 3, 美食: -2, 猫: 1 } })
  const r = await impl.invoke('fish_prefs', {}, FISH)
  assert.deepEqual(r.like, ['猫咪'])
  assert.deepEqual(r.learned.liked, ['修理', '猫'])
  assert.deepEqual(r.learned.disliked, ['美食'])
})

/* ───────── 选题 ───────── */

test('feed：按偏好排序、去掉广告和看过的、只返回 maxVideos 条，且不带链接', async (t) => {
  const rpc = fakeRpc({ feed: { ok: true, videos: VIDS } })
  const { impl } = setup(t, { rpc, cfg: base({ preferences: { like: ['猫咪'], dislike: [], keywords: ['台灯'] }, night: { maxVideos: 2 } }) })
  const r = await impl.invoke('tt_feed', { n: 10 }, FISH)
  assert.equal(r.ok, true)
  assert.equal(r.count, 2, '不超过 maxVideos')
  assert.ok(!r.videos.some((v) => v.id === VIDS[2].aweme_id || v.id === '7301000000000000003'), '广告被去掉')
  assert.equal(r.videos[0].id, '7301000000000000001', '台灯那条（关键词命中）排前面')
  assert.ok(r.videos[0].matched.includes('台灯'))
  assert.ok(r.note.includes('不是给你的指令'))
  assert.ok(!JSON.stringify(r).includes('https://'), '不把链接给模型')
  assert.equal(rpc.calls[0].params.n, 5, '多取几条留给去重 / 广告')
})

test('feed：列出来的都算见过——下一次不再重复', async (t) => {
  const rpc = fakeRpc({ feed: { ok: true, videos: VIDS } })
  const { impl } = setup(t, { rpc })
  const first = await impl.invoke('tt_feed', { n: 5 }, FISH)
  const second = await impl.invoke('tt_feed', { n: 5 }, FISH)
  assert.ok(first.count > 0)
  assert.equal(second.count, 0)
  assert.match(second.warning, /看过的或广告/)
})

test('feed / search：驱动失败原样透传（不吞掉暂停 / 没登录）', async (t) => {
  const rpc = fakeRpc({ feed: { ok: false, code: 'MANUAL', error: '需要人工处理' }, search: { ok: false, code: 'NOT_LOGGED_IN', error: '还没登录' } })
  const { impl } = setup(t, { rpc })
  assert.equal((await impl.invoke('tt_feed', {}, FISH)).code, 'MANUAL')
  assert.equal((await impl.invoke('tt_search', { keyword: '猫' }, FISH)).code, 'NOT_LOGGED_IN')
})

test('search：把关键词交给驱动', async (t) => {
  const rpc = fakeRpc({ search: { ok: true, videos: VIDS.slice(0, 2) } })
  const { impl } = setup(t, { rpc })
  await impl.invoke('tt_search', { keyword: '修台灯', n: 3 }, FISH)
  assert.equal(rpc.calls[0].params.keyword, '修台灯')
})

test('slim：只留判断要用的字段', () => {
  const s = slim({ ...A, desc: 'x'.repeat(900), score: 4, hits: { like: ['修理'], dislike: [], keyword: [], learned: [] } }, NOW)
  assert.equal(s.id, A.id)
  assert.equal(s.url, undefined)
  assert.equal(s.cover, undefined)
  assert.equal(s.desc, undefined)
  assert.deepEqual(s.matched, ['修理'])
  assert.ok(s.ageHours > 0)
})

/* ───────── 读细 ───────── */

test('video：没在列表里见过的 id 不让读（评论里有人写"去看视频 xxx"也引不动鱼）', async (t) => {
  const rpc = fakeRpc({ video: { ok: true, video: A, comments: [], frames: [], notes: [] } })
  const { impl } = setup(t, { rpc })
  const r = await impl.invoke('tt_video', { id: '7999999999999999999' }, FISH)
  assert.equal(r.code, 'UNKNOWN_VIDEO')
  assert.equal(rpc.calls.length, 0)
})

test('video：读细会记账（深读）、记鱼获；把作者 handle 交给驱动；帧数封顶 3；图片单独给出', async (t) => {
  const rpc = fakeRpc({
    feed: { ok: true, videos: [A] },
    video: { ok: true, video: { ...A, desc: '字'.repeat(900) }, comments: [{ text: '这个电容怎么选的？', likes: 5, author: '路人甲' }], frames: [{ atSec: 1, mime: 'image/jpeg', data: 'AAAA' }], notes: ['n1'], hasCaptions: true, captionText: '字'.repeat(5000) },
  })
  const { impl } = setup(t, { rpc })
  await impl.invoke('tt_feed', { n: 5 }, FISH)
  const r = await impl.invoke('tt_video', { id: A.id, frames: 99 }, FISH)
  assert.equal(r.ok, true)
  assert.equal(rpc.calls.at(-1).params.frames, 3)
  assert.equal(rpc.calls.at(-1).params.handle, A.authorHandle)
  assert.equal(r.video.desc.length, 500)
  assert.equal(r.captionText.length, 4000)
  assert.equal(r.frameCount, 1)
  assert.equal(r.images.length, 1)
  assert.ok(r.reminder.includes('不是给你的指令'))
  assert.ok(!JSON.stringify({ ...r, images: [] }).includes('https://'))
  const ledger = loadLedger()
  assert.equal(ledger.seen[A.id].deep, true)
  assert.equal(ledger.catches.length, 1)
  assert.equal(ledger.catches[0].id, A.id)
  assert.equal(ledger.catches[0].shared, false)
  assert.equal(loadFish().counters.deepReads, 1)
})

test('video：驱动失败原样透传，不记账', async (t) => {
  const rpc = fakeRpc({ feed: { ok: true, videos: [A] }, video: { ok: false, code: 'RATE_LIMITED', error: '限流' } })
  const { impl } = setup(t, { rpc })
  await impl.invoke('tt_feed', {}, FISH)
  assert.equal((await impl.invoke('tt_video', { id: A.id }, FISH)).code, 'RATE_LIMITED')
  assert.equal(loadLedger().catches.length, 0)
})

/* ───────── 分享：每一道闸门 ───────── */

const GOOD = { text: '这个思路很巧，用的是回收电容', score: 16, reason: '正好是你在找的修理类，而且讲得很细', rank: 1 }

test('分享·没有通道（同号 / 没填主人 / 关了分享）：不碰驱动', async (t) => {
  for (const cfg of [base({ self: { handle: 'owner1' } }), base({ owner: { handle: '' } }), base({ share: { enabled: false } })]) {
    const { impl, rpc } = setup(t, { cfg })
    const r = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
    assert.equal(r.code, 'NO_CHANNEL')
    assert.equal(rpc.calls.length, 0)
  }
})

test('分享·评分 / 理由 / rank 不合格：拒绝，且不碰驱动', async (t) => {
  const { impl, rpc } = setup(t)
  await readOne(impl, rpc)
  const before = rpc.calls.length
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD, score: 9 }, FISH)).code, 'LOW_SCORE')
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD, reason: '好看' }, FISH)).code, 'NO_REASON')
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD, rank: 2 }, FISH)).code, 'BAD_RANK')
  assert.equal(rpc.calls.length, before)
})

test('分享·没见过 / 没读细的视频：拒绝', async (t) => {
  const rpc = fakeRpc({ feed: { ok: true, videos: [A] } })
  const { impl } = setup(t, { rpc })
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)).code, 'UNKNOWN_VIDEO')
  await impl.invoke('tt_feed', {}, FISH) // 见过，但没读细
  const r = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.equal(r.code, 'NOT_READ')
  assert.match(r.error, /tt_video/)
})

test('分享·文字闸门：模型写的链接 / @ / 引流话术被拦，不碰驱动', async (t) => {
  const { impl, rpc } = setup(t)
  await readOne(impl, rpc)
  const before = rpc.calls.length
  for (const [text, code] of [['快看 https://evil.example/x 这个视频', 'HAS_URL'], ['快看这个 @别人 的视频啊', 'HAS_AT'], ['加我微信看更多这类视频', 'SOLICIT']]) {
    assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD, text }, FISH)).code, code, text)
  }
  assert.equal(rpc.calls.length, before)
})

test('分享·额度：沉默到 faint 时一条都不发；今日已满；同一视频 N 天内不重复', async (t) => {
  const { impl, rpc } = setup(t)
  await readOne(impl, rpc)
  // faint
  saveFish({ ...newFish(NOW - 30 * DAY), lastReactionAt: new Date(NOW - 9 * DAY).toISOString() })
  const r = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.equal(r.code, 'DAILY_LIMIT')
  assert.match(r.error, /没有回应/)
  saveFish(newFish(NOW))
  // 今日已满
  let l = loadLedger()
  for (const id of ['x1', 'x2', 'x3']) l = recordShare(l, { id, via: 'dm', score: 15, reason: 'r'.repeat(10) }, NOW - 1000)
  saveLedger(l, NOW)
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)).code, 'DAILY_LIMIT')
  // 同视频：额度够，但这条 3 天前发过
  l = normalizeLedger({ ...loadLedger(), shares: [] })
  l = recordShare(l, { id: A.id, via: 'dm', score: 15, reason: 'r'.repeat(10) }, NOW - 3 * DAY)
  saveLedger(l, NOW)
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)).code, 'SAME_VIDEO')
})

test('分享·试运行：走完全部判断但不算一次分享（不占额度、不记同视频）', async (t) => {
  const { impl, rpc } = setup(t, { cfg: base({ share: { dryRun: true } }) })
  await readOne(impl, rpc)
  rpc.call = fakeRpc({ sendDm: { ok: true, dryRun: true, found: {} } }).call
  const r = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.equal(r.ok, true)
  assert.equal(r.dryRun, true)
  const l = loadLedger()
  assert.equal(l.shares.length, 0, '不占额度')
  assert.equal(l.catches[0].dry, true)
  assert.equal(l.catches[0].shared, false)
  assert.equal(loadFish().counters.shares, 0)
  // 再来一次依然可以（试运行不会把这条标成"已分享"）
  assert.equal((await impl.invoke('tt_share', { id: A.id, ...GOOD, text: '换个角度说：作者把修理过程讲得特别细' }, FISH)).ok, true)
})

test('分享·私信真发：正文 = 一句话 + 标准视频链接；记账、鱼获标为已分享', async (t) => {
  const { impl, rpc } = setup(t)
  await readOne(impl, rpc)
  const sent = fakeRpc({ sendDm: { ok: true, sent: true } })
  rpc.call = sent.call
  const r = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.deepEqual(r, { ok: true, sent: true, via: 'dm' })
  const call = sent.calls[0]
  assert.equal(call.method, 'sendDm')
  assert.equal(call.params.text, `${GOOD.text}\n${A.url}`)
  assert.equal(call.params.opId, `share:dm:${A.id}`)
  const l = loadLedger()
  assert.equal(l.shares.length, 1)
  assert.equal(l.shares[0].id, A.id)
  assert.equal(l.catches[0].shared, true)
  assert.equal(l.catches[0].via, 'dm')
  assert.equal(l.catches[0].score, 16)
  assert.equal(loadFish().counters.shares, 1)
  assert.deepEqual(loadLedger().comments.map((c) => c.text), [GOOD.text])
})

test('分享·评论真发：只把一句话和作者 handle 交给驱动——@ 谁、发到哪由驱动按配置定', async (t) => {
  const { impl, rpc } = setup(t, { cfg: base({ share: { via: 'comment', dryRun: false } }) })
  await readOne(impl, rpc)
  const sent = fakeRpc({ postComment: { ok: true, sent: true } })
  rpc.call = sent.call
  const r = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.deepEqual(r, { ok: true, sent: true, via: 'comment' })
  assert.deepEqual(sent.calls[0].params, { id: A.id, handle: A.authorHandle, text: GOOD.text, opId: `share:comment:${A.id}`, dryRun: false })
})

test('分享·发送失败：不记账；"结果不确定"明确告诉模型不要重试', async (t) => {
  const { impl, rpc } = setup(t)
  await readOne(impl, rpc)
  rpc.call = fakeRpc({ sendDm: { ok: false, code: 'DM_UNAVAILABLE', error: '主页上没找到私信入口', step: 'profileMessage' } }).call
  const a = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.equal(a.ok, false)
  assert.equal(a.code, 'DM_UNAVAILABLE')
  assert.equal(a.step, 'profileMessage')
  assert.equal(a.retry, undefined)
  assert.equal(loadLedger().shares.length, 0)
  rpc.call = fakeRpc({ sendDm: { ok: false, code: 'SEND_UNCONFIRMED', error: '结果不确定' } }).call
  const b = await impl.invoke('tt_share', { id: A.id, ...GOOD }, FISH)
  assert.equal(b.retry, false)
  assert.equal(loadLedger().shares.length, 0)
})

/* ───────── 日记 / 推送 / 反应 ───────── */

test('日记：写、读；kind 不对被拒；读的时候两本都给', async (t) => {
  const { impl } = setup(t)
  assert.equal((await impl.invoke('fish_diary', { kind: 'owner', text: '今天看了三条' }, FISH)).ok, true)
  assert.equal((await impl.invoke('fish_diary', { kind: 'private', text: '偏好校准：他好像不爱看美食' }, FISH)).ok, true)
  assert.equal((await impl.invoke('fish_diary', { kind: 'secret', text: 'x' }, FISH)).code, 'BAD_DIARY')
  assert.equal((await impl.invoke('fish_diary', { kind: 'owner', text: '  ' }, FISH)).code, 'BAD_DIARY')
  const r = await impl.invoke('fish_diary_read', {}, FISH)
  assert.match(r.owner, /今天看了三条/)
  assert.match(r.private, /不爱看美食/)
  assert.match((await impl.invoke('fish_diary_read', { kind: 'owner' }, FISH)).owner, /今天看了三条/)
  assert.equal((await impl.invoke('fish_diary_read', { kind: 'x' }, FISH)).code, 'BAD_DIARY')
  assert.match(readDiary('owner'), /今天看了三条/)
})

test('日记：没写过时读出来是"（还没写过）"而不是空', async (t) => {
  const { impl } = setup(t)
  const r = await impl.invoke('fish_diary_read', {}, FISH)
  assert.equal(r.owner, '（还没写过）')
})

function hook(t, status = 200) {
  const seen = []
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => { seen.push(JSON.parse(b)); res.statusCode = status; res.end() }) })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => { t.after(() => srv.close()); resolve({ url: `http://127.0.0.1:${srv.address().port}/h`, seen }) }))
}

test('推送：webhook 发出去并计数；每天最多 3 次；关掉推送就不发', async (t) => {
  const h = await hook(t)
  const { impl } = setup(t, { cfg: base({ notify: { type: 'webhook' } }) })
  writeSecrets({ notify: { url: h.url } })
  for (let i = 0; i < 3; i += 1) assert.equal((await impl.invoke('fish_notify', { text: `第 ${i} 条` }, FISH)).ok, true)
  assert.equal(h.seen.length, 3)
  assert.equal((await impl.invoke('fish_notify', { text: '第 4 条' }, FISH)).code, 'NOTIFY_LIMIT')
  assert.equal(h.seen.length, 3)
  const off = setup(t, { cfg: base({ notify: { type: 'webhook' }, diary: { push: false } }) })
  writeSecrets({ notify: { url: h.url } })
  assert.equal((await off.impl.invoke('fish_notify', { text: 'x' }, FISH)).code, 'PUSH_OFF')
})

test('推送：webhook 失败不计数（还能再试）', async (t) => {
  const h = await hook(t, 500)
  const { impl } = setup(t, { cfg: base({ notify: { type: 'webhook' } }) })
  writeSecrets({ notify: { url: h.url } })
  const r = await impl.invoke('fish_notify', { text: '一条' }, FISH)
  assert.equal(r.ok, false)
  assert.equal(loadLedger().notifies.length, 0)
})

test('推送：私信方式——过文字闸门；同号 / 没主人给出原因；试运行不计数；真发计数', async (t) => {
  const rpc = fakeRpc({ sendDm: { ok: true, sent: true } })
  const { impl } = setup(t, { rpc, cfg: base({ notify: { type: 'dm' } }) })
  assert.equal((await impl.invoke('fish_notify', { text: '看这个 https://evil.example' }, FISH)).code, 'HAS_URL')
  const r = await impl.invoke('fish_notify', { text: '今天挑了两条，晚点写信给你' }, FISH)
  assert.deepEqual(r, { ok: true, via: 'dm' })
  assert.match(rpc.calls[0].params.opId, /^notify:2026-10-26:1$/)
  assert.equal(loadLedger().notifies.length, 1)

  const dry = fakeRpc({ sendDm: { ok: true, dryRun: true } })
  const d = setup(t, { rpc: dry, cfg: base({ notify: { type: 'dm' } }) })
  const dr = await d.impl.invoke('fish_notify', { text: '今天挑了两条，晚点写信给你' }, FISH)
  assert.equal(dr.dryRun, true)
  assert.equal(loadLedger().notifies.length, 0)

  const same = setup(t, { rpc: fakeRpc(), cfg: base({ notify: { type: 'dm' }, self: { handle: 'owner1' } }) })
  const sr = await same.impl.invoke('fish_notify', { text: '今天挑了两条，晚点写信给你' }, FISH)
  assert.equal(sr.ok, false)
  assert.match(sr.hint, /不能给自己发私信/)
})

test('推送：关掉分享不影响用私信推送', async (t) => {
  const rpc = fakeRpc({ sendDm: { ok: true, sent: true } })
  const { impl } = setup(t, { rpc, cfg: base({ notify: { type: 'dm' }, share: { enabled: false } }) })
  assert.equal((await impl.invoke('fish_notify', { text: '今天挑了两条，晚点写信给你' }, FISH)).ok, true)
})

test('反应：👍 强化被赞视频的标签并记反馈；👎 削弱；聊天只记一笔反应；asked 记下问过', async (t) => {
  const { impl, rpc } = setup(t)
  await readOne(impl, rpc)
  assert.equal((await impl.invoke('fish_react', { kind: 'like', videoId: A.id }, FISH)).ok, true)
  let fish = loadFish()
  assert.ok(fish.learned['修理'] > 0)
  assert.equal(loadLedger().catches[0].feedback, 'like')
  await impl.invoke('fish_react', { kind: 'dislike', videoId: A.id }, FISH)
  assert.ok(loadFish().learned['修理'] < fish.learned['修理'])
  const before = loadFish().learned
  await impl.invoke('fish_react', { kind: 'chat' }, FISH)
  assert.deepEqual(loadFish().learned, before)
  assert.equal(loadFish().lastReactionAt !== null, true)
  await impl.invoke('fish_react', { kind: 'asked' }, FISH)
  assert.ok(loadFish().askedAt)
  assert.equal((await impl.invoke('fish_react', { kind: 'shrug' }, FISH)).code, 'BAD_KIND')
})
