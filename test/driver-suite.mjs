// 驱动层端到端套件：真 Chromium + 本地仿真站点（见 mock-site.mjs 的诚实说明）。
// 验证的是机制和适配器内部一致性，不是线上站点的真实形状。
// 按平台各跑一遍（driver-douyin.test.mjs / driver-tiktok.test.mjs），两个文件并行，省时间。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { createOps } from '../driver/ops.mjs'
import { createBrowser } from '../driver/browser.mjs'
import { createTrafficGuard } from '../lib/traffic.mjs'
import { sanitizeConfig } from '../lib/config.mjs'
import { dataDir, browserProfileDir } from '../lib/paths.mjs'
import { useTmpHome } from './helpers.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { installMockSite, loginCookie, newState, findChrome, OWNER } from './mock-site.mjs'
import { vtt } from './fixtures/platform-data.mjs'

const CHROME = findChrome()
const maybe = CHROME ? test : test.skip
const T = { timeout: 90_000 }

/** 本地字幕服务：让生产代码里的 context.request 路径（不经过页面路由）也能被测到 */
function captionServer(t) {
  const hits = []
  const srv = http.createServer((req, res) => { hits.push(req.url); res.setHeader('content-type', 'text/vtt'); res.end(vtt) })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    // 浏览器那头的长连接还开着，srv.close() 会一直等——先把连接掐掉再关
    t.after(() => { srv.closeAllConnections?.(); srv.close() })
    resolve({ url: `http://127.0.0.1:${srv.address().port}/a.vtt`, hits })
  }))
}

async function setup(t, platform, { state: stateOver = {}, cfg: cfgOver = {}, login = true, risk = {}, overrides = {}, opsOver = {} } = {}) {
  const home = useTmpHome(t, { manual: true })
  const state = newState(stateOver)
  const target = { handle: OWNER.handle, name: OWNER.name, profileUrl: platform === 'douyin' ? `https://www.douyin.com/user/${OWNER.secUid}` : '' }
  const getCfg = () => sanitizeConfig({ platform, owner: target, self: { handle: 'fish1' }, ...cfgOver }).config
  const guard = createTrafficGuard({
    dir: dataDir(),
    settings: () => ({ minGapMs: 5, readHourly: 500, readDaily: 5000, writeHourly: 20, writeDaily: 40, writeGapSec: 0, ...risk }),
  })
  const browser = createBrowser({
    profileDir: browserProfileDir(),
    browserCfg: () => ({ channel: 'chromium', executablePath: CHROME, headless: true }),
    locale: platform === 'tiktok' ? 'en-US' : 'zh-CN',
    idleMs: 10 * 60_000,
  })
  // 一个有序、不会抛错的清理：先关浏览器（带超时），再删目录。
  // 之前清理分成两个钩子，删目录那个先跑且抛了 ENOTEMPTY，浏览器就没人关了，Node 进程退不出去。
  t.after(async () => {
    await Promise.race([browser.close().catch(() => {}), delay(10_000)])
    home.dispose()
  })
  const { context } = await browser.ensure()
  await installMockSite(context, platform, state)
  if (login) await context.addCookies([loginCookie(platform)])
  const ops = createOps({ getCfg, guard, browser, getOverrides: () => overrides, pace: 0.02, patience: 0.2, rnd: () => 0.5, ...opsOver })
  return { ops, guard, state, target, getCfg }
}

const pageRequests = (state) => state.requests.filter((r) => /www\.(douyin|tiktok)\.com\/(?!__mock)/.test(r) && !r.includes('/aweme/') && !r.includes('/api/'))
const DM_TEXT = '这个思路很巧\nhttps://www.douyin.com/video/7301000000000000001'
const norm = (s) => s.replace(/\n+/g, '\n')

export function defineSuite(platform) {
  const tag = `[${platform}]`
  const vid = platform === 'tiktok' ? '7400000000000000001' : '7301000000000000001'
  const mentionOf = platform === 'tiktok' ? '@owner1' : '@小明'

  /* ───────── 读 ───────── */

  maybe(`${tag} whoami：有 sessionid 才算登录，没登录给出怎么办`, T, async (t) => {
    const a = await (await setup(t, platform)).ops.whoami()
    assert.equal(a.ok, true)
    assert.equal(a.loggedIn, true)
    const b = await (await setup(t, platform, { login: false })).ops.whoami()
    assert.equal(b.loggedIn, false)
    assert.match(b.hint, /扫码登录/)
  })

  maybe(`${tag} feed：读到页面自己加载的推荐列表，会往下翻凑够数量，广告被标出来，不重复`, T, async (t) => {
    const { ops } = await setup(t, platform)
    const r = await ops.feed({ n: 6 })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.videos.length, 6)
    assert.equal(new Set(r.videos.map((v) => v.id)).size, 6)
    assert.ok(r.videos.some((v) => v.isAd), '第一批里有一条广告')
    assert.equal(r.videos[0].platform, platform)
    assert.ok(r.videos[0].url.startsWith(`https://www.${platform}.com/`))
  })

  maybe(`${tag} feed：一屏就够时不乱翻`, T, async (t) => {
    const { ops, state } = await setup(t, platform)
    const r = await ops.feed({ n: 2 })
    assert.equal(r.videos.length, 2)
    assert.equal(state.requests.filter((q) => /page=1/.test(q)).length, 0, '不该触发第二批')
  })

  maybe(`${tag} feed：没登录就停，一个平台页面都不去`, T, async (t) => {
    const { ops, state } = await setup(t, platform, { login: false })
    const r = await ops.feed({ n: 3 })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'NOT_LOGGED_IN')
    assert.equal(pageRequests(state).length, 0)
  })

  maybe(`${tag} search：按关键词读搜索结果；关键词为空报参数错`, T, async (t) => {
    const { ops } = await setup(t, platform)
    const r = await ops.search({ keyword: '修台灯', n: 5 })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.ok(r.videos.length >= 2)
    assert.equal((await ops.search({ keyword: '  ' })).code, 'BAD_ARGS')
  })

  maybe(`${tag} video：详情 + 热评（按点赞降序）+ 抽帧`, T, async (t) => {
    const { ops } = await setup(t, platform)
    const r = await ops.video({ id: vid, handle: 'fixit_joe', comments: true, frames: 2, captions: true })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.video.id, vid)
    assert.ok(r.video.desc.length > 0)
    assert.equal(r.video.captionUrls, undefined, '内部字段不外露')
    assert.ok(r.comments.length >= 2)
    assert.deepEqual(r.comments.map((c) => c.likes), [...r.comments.map((c) => c.likes)].sort((a, b) => b - a))
    assert.equal(r.frames.length, 2)
    for (const f of r.frames) {
      const buf = Buffer.from(f.data, 'base64')
      assert.equal(f.mime, 'image/jpeg')
      assert.deepEqual([...buf.subarray(0, 2)], [0xff, 0xd8], '是 JPEG')
      assert.ok(buf.length > 500, '不是空图')
    }
    assert.ok(r.frames[0].atSec < r.frames[1].atSec)
  })

  maybe(`${tag} video：frames 最多 3 张，视频 id 不合法被拒`, T, async (t) => {
    const { ops } = await setup(t, platform)
    assert.equal((await ops.video({ id: vid, handle: 'x', frames: 99, comments: false })).frames.length, 3)
    assert.equal((await ops.video({ id: '../../etc/passwd' })).code, 'BAD_ARGS')
    assert.equal((await ops.video({ id: 'x' })).code, 'BAD_ARGS')
  })

  /* ───────── 熔断 ───────── */

  maybe(`${tag} 验证码：立刻停手并进入人工处理，之后的操作不再碰平台`, T, async (t) => {
    const { ops, guard, state } = await setup(t, platform, { state: { captcha: true } })
    const a = await ops.feed({ n: 3 })
    assert.equal(a.code, 'MANUAL')
    assert.equal(guard.status().paused, true)
    assert.ok(guard.status().manual)
    const before = state.requests.length
    const b = await ops.feed({ n: 3 })
    assert.equal(b.code, 'MANUAL')
    assert.equal(state.requests.length, before, '暂停后一个请求都不该发')
    assert.equal((await ops.sendDm({ text: 'x', opId: 'o', dryRun: false, target: {} })).code, 'MANUAL')
  })

  maybe(`${tag} 限流提示：退避暂停（不是人工处理）`, T, async (t) => {
    const { ops, guard } = await setup(t, platform, { state: { rateLimit: true } })
    const r = await ops.feed({ n: 3 })
    assert.equal(r.code, 'RATE_LIMITED')
    const st = guard.status()
    assert.equal(st.paused, true)
    assert.equal(st.manual, null)
    assert.ok(st.until > Date.now())
  })

  /* ───────── 写：私信 ───────── */

  maybe(`${tag} 私信·试运行：走到输入框就停，不敲字、不发、不占写预算`, T, async (t) => {
    const { ops, state, guard, target } = await setup(t, platform)
    const r = await ops.sendDm({ dryRun: true, target })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.dryRun, true)
    assert.ok(r.found.profileMessage)
    assert.ok(r.found.dmInput)
    assert.equal(state.dmAttempts.length, 0)
    assert.equal(guard.status().write.day, 0)
  })

  maybe(`${tag} 私信·真发：只发一条（换行不会把消息拆开），记账，同一个 opId 不能再发`, T, async (t) => {
    const { ops, state, guard, target } = await setup(t, platform)
    const r = await ops.sendDm({ text: DM_TEXT, opId: 'dm:v1', dryRun: false, target })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.sent, true)
    assert.equal(state.dmAttempts.length, 1, '换行不能触发"发送"，只发一条')
    assert.equal(norm(state.dms[0]), DM_TEXT)
    assert.equal(guard.status().write.day, 1)
    const again = await ops.sendDm({ text: DM_TEXT, opId: 'dm:v1', dryRun: false, target })
    assert.equal(again.code, 'DUPLICATE')
    assert.equal(state.dmAttempts.length, 1, '没有第二次尝试')
  })

  maybe(`${tag} 私信·找不到入口：失败即封闭——不发、不占写预算、留一张调试截图`, T, async (t) => {
    const { ops, state, guard, target } = await setup(t, platform, { state: { noDm: true } })
    const r = await ops.sendDm({ text: DM_TEXT, opId: 'dm:v2', dryRun: false, target })
    assert.equal(r.code, 'DM_UNAVAILABLE')
    assert.equal(r.step, 'profileMessage')
    assert.ok(r.debug && fs.existsSync(r.debug), '有调试截图')
    assert.equal(state.dmAttempts.length, 0)
    assert.equal(guard.status().write.day, 0)
    assert.deepEqual(guard.status().unknownOps, [])
  })

  maybe(`${tag} 私信·入口换了写法：文字兜底选择器能找到；用户覆盖优先`, T, async (t) => {
    const a = await setup(t, platform, { state: { altDmButton: true } })
    const r = await a.ops.sendDm({ dryRun: true, target: a.target })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.match(r.found.profileMessage, /has-text/)
    const b = await setup(t, platform, { state: { altDmButton: true }, overrides: { [platform]: { selectors: { profileMessage: ['#dm-open'] } } } })
    assert.equal((await b.ops.sendDm({ dryRun: true, target: b.target })).found.profileMessage, '#dm-open')
  })

  maybe(`${tag} 私信·点了发送但没看到消息：结果不确定，禁止自动重发`, T, async (t) => {
    const { ops, state, guard, target } = await setup(t, platform, { state: { dmDelivers: false } })
    const r = await ops.sendDm({ text: DM_TEXT, opId: 'dm:v3', dryRun: false, target })
    assert.equal(r.code, 'SEND_UNCONFIRMED')
    assert.ok(r.debug && fs.existsSync(r.debug))
    assert.equal(state.dmAttempts.length, 1)
    assert.equal(guard.status().unknownOps[0].status, 'unknown')
    const retry = await ops.sendDm({ text: DM_TEXT, opId: 'dm:v3', dryRun: false, target })
    assert.equal(retry.code, 'DUPLICATE')
    assert.equal(state.dmAttempts.length, 1, '没有悄悄重发')
  })

  maybe(`${tag} 私信·写预算用完：在打开任何页面之前就拒绝`, T, async (t) => {
    const { ops, state, target } = await setup(t, platform, { risk: { writeDaily: 1 } })
    assert.equal((await ops.sendDm({ text: DM_TEXT, opId: 'a', dryRun: false, target })).ok, true)
    const before = state.requests.length
    const r = await ops.sendDm({ text: DM_TEXT, opId: 'b', dryRun: false, target })
    assert.equal(r.code, 'WRITE_BUDGET')
    assert.equal(state.requests.length, before, '预检在导航之前')
  })

  maybe(`${tag} 私信：真发必须有内容和 opId`, T, async (t) => {
    const { ops, target } = await setup(t, platform)
    assert.equal((await ops.sendDm({ text: '   ', opId: 'x', dryRun: false, target })).code, 'BAD_ARGS')
    assert.equal((await ops.sendDm({ text: 'hi', dryRun: false, target })).code, 'BAD_ARGS')
  })

  /* ───────── 写：评论 @ ───────── */

  maybe(`${tag} 评论·试运行：验证 @ 流程走得通，不留草稿、不发布`, T, async (t) => {
    const { ops, state, target } = await setup(t, platform)
    const r = await ops.postComment({ id: vid, handle: 'fixit_joe', mention: mentionOf, text: 'x', dryRun: true, target })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.ok(r.found.commentInput)
    assert.ok(r.found.mentionItem)
    assert.equal(state.comments.length, 0)
  })

  maybe(`${tag} 评论·真发：@ 是平台建议列表里点出来的真提及，而且点中的是主人不是干扰项`, T, async (t) => {
    const { ops, state, guard, target } = await setup(t, platform)
    const r = await ops.postComment({ id: vid, handle: 'fixit_joe', mention: mentionOf, text: '这个思路很巧，用的是回收电容', opId: 'cm:v1', dryRun: false, target })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(state.comments.length, 1)
    const c = state.comments[0]
    assert.deepEqual(c.mentions, ['owner1'], '真提及的是主人，不是"小明的朋友"')
    assert.ok(c.text.startsWith('@小明'))
    assert.ok(c.text.includes('这个思路很巧，用的是回收电容'))
    assert.equal(guard.status().write.day, 1)
    assert.equal((await ops.postComment({ id: vid, handle: 'fixit_joe', mention: mentionOf, text: '再来一条同样的哦哦', opId: 'cm:v1', dryRun: false, target })).code, 'DUPLICATE')
    assert.equal(state.comments.length, 1)
  })

  maybe(`${tag} 评论·建议列表里没有主人：不发布（宁可不发也不发一条没通知到人的公开评论）`, T, async (t) => {
    const { ops, state, guard, target } = await setup(t, platform, { state: { noMention: true } })
    const r = await ops.postComment({ id: vid, handle: 'fixit_joe', mention: mentionOf, text: '这个思路很巧，用的是回收电容', opId: 'cm:v2', dryRun: false, target })
    assert.equal(r.code, 'MENTION_UNAVAILABLE')
    assert.equal(state.comments.length, 0)
    assert.equal(guard.status().write.day, 0)
    assert.ok(r.debug && fs.existsSync(r.debug))
  })

  maybe(`${tag} 评论·有两个同昵称的人：为免 @ 错人，拒绝（TikTok 按用户名 @，不会混）`, T, async (t) => {
    const { ops, state, target } = await setup(t, platform, { state: { twinOwner: true } })
    const r = await ops.postComment({ id: vid, handle: 'fixit_joe', mention: mentionOf, text: '这个思路很巧，用的是回收电容', opId: 'cm:v3', dryRun: false, target: platform === 'douyin' ? { ...target, handle: '' } : target })
    if (platform === 'douyin') {
      assert.equal(r.code, 'MENTION_AMBIGUOUS')
      assert.equal(state.comments.length, 0)
    } else {
      assert.equal(r.ok, true, '用户名唯一，不会混')
      assert.deepEqual(state.comments[0].mentions, ['owner1'])
    }
  })

  maybe(`${tag} 评论：视频 id 不合法 / 没有要 @ 的人 被拒`, T, async (t) => {
    const { ops, target } = await setup(t, platform)
    assert.equal((await ops.postComment({ id: 'a/b', mention: mentionOf, text: 'x', dryRun: true, target })).code, 'BAD_ARGS')
    assert.equal((await ops.postComment({ id: vid, mention: '', text: 'x', dryRun: true, target })).code, 'NO_OWNER')
  })

  /* ───────── 自检 + 串行 ───────── */

  maybe(`${tag} selftest：在仿真站点上全部检查项通过`, T, async (t) => {
    const { ops, target } = await setup(t, platform)
    const r = await ops.selftest({ target })
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)))
    const names = r.checks.map((c) => c.name)
    for (const must of ['登录态', '推荐流接口', '视频详情', '评论接口', '抽帧', '评论入口（试运行）', '私信入口（试运行）']) assert.ok(names.includes(must), must)
  })

  maybe(`${tag} selftest：没登录就只报登录这一项，不去碰别的`, T, async (t) => {
    const { ops, state } = await setup(t, platform, { login: false })
    const r = await ops.selftest({ target: {} })
    assert.equal(r.ok, false)
    assert.equal(r.checks.find((c) => c.name === '登录态').ok, false)
    assert.equal(pageRequests(state).length, 0)
  })

  maybe(`${tag} 并发调用被串行化：同一个浏览器页面不会被两个操作抢`, T, async (t) => {
    const { ops } = await setup(t, platform)
    const [a, b] = await Promise.all([ops.feed({ n: 3 }), ops.search({ keyword: '猫', n: 3 })])
    assert.equal(a.ok, true, JSON.stringify(a))
    assert.equal(b.ok, true, JSON.stringify(b))
  })

  maybe(`${tag} 其它域名一律不放行：仿真站点之外没有任何真实请求`, T, async (t) => {
    const { ops, state } = await setup(t, platform)
    await ops.feed({ n: 3 })
    const hosts = new Set(state.requests.map((q) => q.split(' ')[1].split('/')[0]))
    for (const h of hosts) assert.ok([`www.${platform}.com`, 'p3.example', 'v16.example', 'p16.example'].includes(h), `意外的域名：${h}`)
  })

  /* ───────── 平台特有 ───────── */

  if (platform === 'tiktok') {
    maybe('[tiktok] 字幕：下载并转成纯文本（走的是 context.request 路径）', T, async (t) => {
      const srv = await captionServer(t)
      const { ops } = await setup(t, 'tiktok', { state: { captionUrl: srv.url }, opsOver: { captionAllowed: () => true } })
      const r = await ops.video({ id: vid, handle: 'fixit_joe', comments: false })
      assert.equal(r.ok, true, JSON.stringify(r))
      assert.equal(r.hasCaptions, true)
      assert.equal(r.captionText, 'First, desert the old lamp then & replace the capacitor')
      assert.equal(r.captionLang, 'eng-US')
      assert.equal(srv.hits.length, 1)
    })

    maybe('[tiktok] 字幕地址不是 https 公网地址（如指向本机 / 内网）：默认不请求，防 SSRF', T, async (t) => {
      const srv = await captionServer(t)
      const { ops } = await setup(t, 'tiktok', { state: { captionUrl: srv.url } }) // 默认的 captionAllowed
      const r = await ops.video({ id: vid, handle: 'fixit_joe', comments: false })
      assert.equal(r.ok, true)
      assert.equal(r.hasCaptions, false)
      assert.ok(r.notes.some((n) => /不是 https 公网地址/.test(n)))
      assert.equal(srv.hits.length, 0, '本地服务一个请求都没收到')
    })

    maybe('[tiktok] 详情接口没出现：用页面内嵌的 rehydration 数据兜底，并在 notes 里说明', T, async (t) => {
      const { ops } = await setup(t, 'tiktok', { state: { detailApi: false } })
      const r = await ops.video({ id: vid, handle: 'fixit_joe', comments: false })
      assert.equal(r.ok, true, JSON.stringify(r))
      assert.equal(r.video.authorHandle, 'fixit_joe')
      assert.ok(r.notes.some((n) => /内嵌数据/.test(n)))
    })
  }

  if (platform === 'douyin') {
    maybe('[douyin] 没有字幕：hasCaptions 为 false，不报错', T, async (t) => {
      const { ops } = await setup(t, 'douyin')
      const r = await ops.video({ id: vid, comments: false })
      assert.equal(r.hasCaptions, false)
    })

    maybe('[douyin] 没有主页链接：搜索用户页里按抖音号唯一匹配主人（不是同前缀的陌生人）', T, async (t) => {
      const { ops, state } = await setup(t, 'douyin')
      const r = await ops.sendDm({ dryRun: true, target: { handle: OWNER.handle, name: OWNER.name } })
      assert.equal(r.ok, true, JSON.stringify(r))
      assert.ok(state.requests.some((q) => q.includes(`/user/${OWNER.secUid}`)), '进的是主人的主页')
      assert.ok(!state.requests.some((q) => q.includes('/user/MS4wLjDECOY')), '没进陌生人的主页')
    })

    maybe('[douyin] 没有主页链接、只有昵称、且有两个同昵称的人：拒绝，不猜', T, async (t) => {
      const { ops } = await setup(t, 'douyin', { state: { twinOwner: true } })
      const r = await ops.sendDm({ dryRun: true, target: { name: OWNER.name } })
      assert.equal(r.code, 'OWNER_AMBIGUOUS')
      assert.match(r.error, /主页链接/)
    })

    maybe('[douyin] 搜索不到主人：给出可读的提示', T, async (t) => {
      const { ops } = await setup(t, 'douyin')
      const r = await ops.sendDm({ dryRun: true, target: { handle: 'nobody_here', name: '查无此人' } })
      assert.equal(r.code, 'OWNER_NOT_FOUND')
    })

    maybe('[douyin] 详情接口没出现且没有内嵌数据：只给标题和描述，并明说可能接口变了', T, async (t) => {
      const { ops } = await setup(t, 'douyin', { state: { detailApi: false } })
      const r = await ops.video({ id: vid, comments: false })
      assert.equal(r.ok, true)
      assert.ok(r.notes.some((n) => /没解析到视频详情/.test(n)))
    })
  }

  if (!CHROME) test('（跳过）没有找到可用的 Chromium：设置 TT_TEST_CHROME 指向一个 Chrome / Chromium 可执行文件', () => {})
}
