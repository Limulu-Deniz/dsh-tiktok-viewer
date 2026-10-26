import test from 'node:test'
import assert from 'node:assert/strict'
import douyin, { awemeToVideo } from '../driver/platforms/douyin.mjs'
import tiktok, { itemToVideo } from '../driver/platforms/tiktok.mjs'
import { getPlatform, applyOverrides, platformIds } from '../driver/platforms/index.mjs'
import { vttToText, topComments, dedupeById, num } from '../driver/platforms/shared.mjs'
import * as F from './fixtures/platform-data.mjs'

/* ───────── 抖音 ───────── */

test('抖音：aweme → Video，字段齐全', () => {
  const v = awemeToVideo(F.awemeA)
  assert.equal(v.id, '7301000000000000001')
  assert.equal(v.platform, 'douyin')
  assert.equal(v.title, '用回收电容修好了一盏台灯')
  assert.equal(v.author, '老张修东西')
  assert.equal(v.authorHandle, 'laozhang_fix')
  assert.equal(v.authorId, 'MS4wLjABAAAA_secuid_A')
  assert.deepEqual(v.tags, ['修理', '手作'], '去重，且丢掉没有 hashtag_name 的')
  assert.equal(v.url, 'https://www.douyin.com/video/7301000000000000001')
  assert.equal(v.cover, 'https://p3.example/cover-a.jpeg')
  assert.equal(v.duration, 45, '抖音 duration 是毫秒，换成秒')
  assert.equal(v.likeCount, 12034)
  assert.equal(v.commentCount, 311)
  assert.equal(v.isAd, false)
})

test('抖音：脏数据（数字是字符串 / 缺作者 id / duration 已是秒 / text_extra 为 null）不抛错', () => {
  const v = awemeToVideo(F.awemeB)
  assert.equal(v.createTime, 1792700000)
  assert.equal(v.likeCount, 88)
  assert.equal(v.authorHandle, 'miao123', '没有 unique_id 就退到 short_id')
  assert.equal(v.duration, 12)
  assert.deepEqual(v.tags, [])
  assert.equal(v.cover, '')
})

test('抖音：广告 / 直播 / 图文被正确标记；无 id 的丢弃', () => {
  assert.equal(awemeToVideo(F.awemeAd).isAd, true)
  assert.equal(awemeToVideo(F.awemeLive).isLive, true)
  assert.equal(awemeToVideo(F.awemeImages).isImages, true)
  assert.equal(awemeToVideo({}), null)
  assert.equal(awemeToVideo(null), null)
  assert.equal(awemeToVideo('x'), null)
})

test('抖音：feed 解析会去重并丢掉脏条目', () => {
  const vids = douyin.parse.feed(F.douyinFeed)
  assert.deepEqual(vids.map((v) => v.id), ['7301000000000000001', '7301000000000000002', '7301000000000000003', '7301000000000000004'])
  assert.deepEqual(douyin.parse.feed({}), [])
  assert.deepEqual(douyin.parse.feed(null), [])
})

test('抖音：搜索 / 详情 / 评论解析；空评论丢弃', () => {
  assert.deepEqual(douyin.parse.search(F.douyinSearch).map((v) => v.id), ['7301000000000000001', '7301000000000000002'])
  assert.equal(douyin.parse.detail(F.douyinDetail).id, '7301000000000000001')
  assert.equal(douyin.parse.detail({}), null)
  const cs = douyin.parse.comments(F.douyinComments)
  assert.equal(cs.length, 3)
  assert.equal(cs.find((c) => c.id === 'c2').likes, 120)
})

test('抖音：接口匹配正则只命中该命中的 URL', () => {
  const m = (k, u) => douyin.api[k].test(u)
  assert.ok(m('feed', 'https://www.douyin.com/aweme/v1/web/tab/feed/?aid=6383'))
  assert.ok(m('search', 'https://www.douyin.com/aweme/v1/web/general/search/single/?keyword=x'))
  assert.ok(m('detail', 'https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=1'))
  assert.ok(m('comments', 'https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=1'))
  assert.equal(m('comments', 'https://www.douyin.com/aweme/v1/web/comment/list/reply/?comment_id=1'), false, '楼中楼不算')
  assert.equal(m('feed', 'https://www.douyin.com/aweme/v1/web/user/profile/other/'), false)
})

test('抖音：登录态只认 douyin.com 上带值的 sessionid', () => {
  const c = (name, value, domain) => ({ name, value, domain })
  assert.equal(douyin.loggedInCookie([c('sessionid', 'abc', '.douyin.com')]), true)
  assert.equal(douyin.loggedInCookie([c('sessionid', '', '.douyin.com')]), false)
  assert.equal(douyin.loggedInCookie([c('sessionid', 'abc', '.tiktok.com')]), false)
  assert.equal(douyin.loggedInCookie([c('sid_guard', 'abc', '.douyin.com')]), false)
})

/* ───────── TikTok ───────── */

test('TikTok：itemStruct → Video，字幕地址保留、没有地址的丢掉', () => {
  const v = itemToVideo(F.itemA)
  assert.equal(v.id, '7400000000000000001')
  assert.equal(v.authorHandle, 'fixit_joe')
  assert.equal(v.url, 'https://www.tiktok.com/@fixit_joe/video/7400000000000000001')
  assert.deepEqual(v.tags, ['repair', 'diy'])
  assert.equal(v.duration, 38)
  assert.equal(v.captionUrls.length, 1)
  assert.equal(v.captionUrls[0].url, 'https://v16.example/sub/a.vtt')
  assert.equal(v.captionUrls[0].source, 'ASR')
})

test('TikTok：作者是字符串 / 缺字段不抛错；拿不到作者时 URL 用占位', () => {
  const v = itemToVideo(F.itemB)
  assert.equal(v.authorHandle, 'cat_lady')
  assert.equal(v.likeCount, 77)
  assert.equal(v.createTime, 1792700000)
  assert.deepEqual(v.captionUrls, [])
  assert.equal(itemToVideo({ id: '9' }).url, 'https://www.tiktok.com/@_/video/9')
  assert.equal(itemToVideo({}), null)
})

test('TikTok：feed / 搜索（两种形状）/ 详情 / 评论', () => {
  assert.deepEqual(tiktok.parse.feed(F.tiktokFeed).map((v) => v.id), ['7400000000000000001', '7400000000000000002', '7400000000000000003'])
  assert.equal(tiktok.parse.feed(F.tiktokFeed).find((v) => v.isAd).id, '7400000000000000003')
  assert.equal(tiktok.parse.search(F.tiktokSearchFull).length, 2)
  assert.equal(tiktok.parse.search(F.tiktokSearchGeneral).length, 1)
  assert.equal(tiktok.parse.detail(F.tiktokDetail).authorHandle, 'fixit_joe')
  const cs = tiktok.parse.comments(F.tiktokComments)
  assert.equal(cs.length, 2)
  assert.equal(cs.find((c) => c.id === 'c2').author, 'anon_9', '没有昵称就用用户名')
})

test('TikTok：从视频页内嵌的 rehydration JSON 兜底取详情；坏页面返回 null', () => {
  assert.equal(tiktok.pageData(F.tiktokVideoHtml).id, '7400000000000000001')
  assert.equal(tiktok.pageData('<html></html>'), null)
  assert.equal(tiktok.pageData('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{broken</script>'), null)
})

test('TikTok：接口匹配 / 登录态', () => {
  assert.ok(tiktok.api.feed.test('https://www.tiktok.com/api/recommend/item_list/?aid=1988'))
  assert.ok(tiktok.api.comments.test('https://www.tiktok.com/api/comment/list/?aweme_id=1'))
  assert.equal(tiktok.api.comments.test('https://www.tiktok.com/api/comment/list/reply/?x=1'), false)
  assert.equal(tiktok.loggedInCookie([{ name: 'sessionid', value: 'x', domain: '.tiktok.com' }]), true)
  assert.equal(tiktok.loggedInCookie([{ name: 'sessionid', value: 'x', domain: '.douyin.com' }]), false)
})

test('TikTok：URL 构造；评论 @ 用用户名、抖音用昵称由配置层决定', () => {
  assert.equal(tiktok.urls.search('cat tree'), 'https://www.tiktok.com/search/video?q=cat%20tree')
  assert.equal(tiktok.urls.profile('me'), 'https://www.tiktok.com/@me')
  assert.equal(tiktok.urls.video('1', 'joe'), 'https://www.tiktok.com/@joe/video/1')
  assert.equal(douyin.urls.search('猫'), 'https://www.douyin.com/search/%E7%8C%AB?type=video')
})

/* ───────── 共用工具 ───────── */

test('字幕：WebVTT 转纯文本，去掉时间轴 / 样式标签 / 相邻重复行', () => {
  assert.equal(vttToText(F.vtt), 'First, desert the old lamp then & replace the capacitor')
  assert.equal(vttToText(''), '')
  assert.equal(vttToText(null), '')
  assert.equal(vttToText('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n' + 'x'.repeat(100), 10).length, 10)
})

test('评论：按点赞降序取前 n 条，文字截短', () => {
  const cs = [{ likes: 1, text: 'a' }, { likes: 9, text: 'b'.repeat(500) }, { likes: 5, text: 'c' }]
  const top = topComments(cs, 2)
  assert.deepEqual(top.map((c) => c.likes), [9, 5])
  assert.equal(top[0].text.length, 200)
})

test('共用：dedupeById 保序；num 对垃圾返回 0', () => {
  assert.deepEqual(dedupeById([{ id: 'a' }, { id: 'b' }, { id: 'a' }, null, {}]).map((v) => v.id), ['a', 'b'])
  assert.equal(num('abc'), 0)
  assert.equal(num(undefined), 0)
  assert.equal(num('12'), 12)
})

/* ───────── 覆盖 ───────── */

test('覆盖：候选选择器插到最前并去重；接口当正则源码；不改原始适配器', () => {
  const warnings = []
  const out = applyOverrides(douyin, {
    selectors: { profileMessage: ['button.new-dm-btn', 'button:has-text("私信")'] },
    api: { feed: '/aweme/v1/web/new/feed/' },
  }, warnings)
  assert.deepEqual(out.selectors.profileMessage, ['button.new-dm-btn', 'button:has-text("私信")', '[data-e2e="user-info-message"]'])
  assert.ok(out.api.feed.test('https://www.douyin.com/aweme/v1/web/new/feed/?a=1'))
  assert.deepEqual(douyin.selectors.profileMessage[0], '[data-e2e="user-info-message"]', '原始适配器没被改')
  assert.deepEqual(warnings, [])
})

test('覆盖：未知名字 / 坏正则 / 空数组都忽略并给出提示，不让整个适配器坏掉', () => {
  const warnings = []
  const out = applyOverrides(tiktok, {
    selectors: { nonsense: ['x'], dmSend: [], commentPost: [42] },
    api: { feed: '([unclosed', bogus: 'x' },
  }, warnings)
  assert.equal(warnings.length, 5)
  assert.deepEqual(out.selectors.dmSend, tiktok.selectors.dmSend)
  assert.ok(out.api.feed.test('https://www.tiktok.com/api/recommend/item_list/'))
})

test('注册表：取得到两个平台；未知平台报可读的错', () => {
  assert.deepEqual(platformIds().sort(), ['douyin', 'tiktok'])
  assert.equal(getPlatform('tiktok').adapter.label, 'TikTok')
  assert.throws(() => getPlatform('weibo'), /不支持的平台/)
  const { adapter, warnings } = getPlatform('douyin', { douyin: { selectors: { video: ['video.big'] } } })
  assert.equal(adapter.selectors.video[0], 'video.big')
  assert.deepEqual(warnings, [])
})
