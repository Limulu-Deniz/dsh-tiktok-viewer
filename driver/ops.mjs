// 驱动层的全部操作。宿主通过 stdio 调用它们；测试里也可以直接在进程内调用。
//
// 约定：
//  · 每个操作都返回 { ok, ... }，失败带 code + error，不抛异常——模型看到的是结构化的"为什么不行"。
//  · 任何页面操作前先过请求保护层（预算 / 间隔 / 暂停）；撞到验证码或限流提示立刻停手并上报。
//  · 写操作"失败即封闭"：任何一步找不到元素就放弃、不发送，宁可没发也不乱发；
//    发送后必须看到证据（输入框清空 + 页面上出现这段文字）才算确认，否则记为"结果不确定"，禁止自动重发。
import fs from 'node:fs'
import path from 'node:path'
import { getPlatform } from './platforms/index.mjs'
import { vttToText, topComments, dedupeById } from './platforms/shared.mjs'
import { sleep, jitter, clamp, firstVisible, collect, humanScroll, humanType, matchesPerson, isPublicHttpsUrl } from './util.mjs'
import { detectRisk, RiskStop } from './risk.mjs'
import { TrafficError } from '../lib/traffic.mjs'
import { dataFile } from '../lib/paths.mjs'
import { ensureDir } from '../lib/fsx.mjs'

const SELECT_ALL = process.platform === 'darwin' ? 'Meta+A' : 'Control+A'
const MAX_FRAMES = 3
const MAX_FEED = 15

class Stop extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'Stop'
    this.code = code
    this.extra = extra // step / found / debug 等诊断信息，run() 会原样带给调用方
  }
}

// pace：拟人停顿的倍率；patience：等元素 / 接口出现的耐心倍率。生产都用 1；测试里调小，不然失败路径要等很久。
// captionAllowed：字幕地址能不能请求（默认只放行 https 公网主机，防 SSRF；测试里放开去连本地服务）。
export function createOps({ getCfg, guard, browser, getOverrides = () => ({}), log = () => {}, rnd = Math.random, pace = 1, patience = 1, captionAllowed = isPublicHttpsUrl }) {
  const pause = (ms, spread = 0.3) => sleep(jitter(ms * pace, spread, rnd))
  const wait = (ms) => Math.max(300, Math.round(ms * patience))
  const env = () => {
    const cfg = getCfg()
    const { adapter, warnings } = getPlatform(cfg.platform, getOverrides())
    return { cfg, adapter, warnings }
  }

  /* ── 串行 + 结构化错误 ───────────────────────────────────────── */
  let chain = Promise.resolve()
  const serial = (fn) => {
    const p = chain.then(fn)
    chain = p.catch(() => {})
    return p
  }

  async function run(name, fn) {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof Stop) return { ok: false, code: e.code, error: e.message, ...(e.extra || {}) }
      if (e instanceof RiskStop) return { ok: false, code: e.signal === 'manual' ? 'MANUAL' : 'RATE_LIMITED', error: e.message }
      if (e instanceof TrafficError) {
        return { ok: false, code: e.manual ? 'MANUAL' : e.duplicate ? 'DUPLICATE' : 'PAUSED', error: e.message }
      }
      if (e?.code === 'PROFILE_BUSY' || e?.code === 'LAUNCH_FAILED' || e?.code === 'NO_PLAYWRIGHT') return { ok: false, code: e.code, error: e.message }
      log(`${name} 出错：${e?.stack ?? e}`)
      return { ok: false, code: 'ERROR', error: String(e?.message ?? e).split('\n')[0].slice(0, 300) }
    }
  }
  // 对外的操作都排进同一个串行队列（同一个浏览器页面不能被两个操作抢）。
  // .inner 是不排队的版本，只给"操作内部再调用别的操作"用（selftest）——
  // 否则它会排在自己后面等自己，死锁。
  const op = (name, fn) => {
    const inner = (args = {}) => run(name, () => fn(args))
    const outer = (args = {}) => serial(() => inner(args))
    outer.inner = inner
    return outer
  }

  /* ── 公共步骤 ───────────────────────────────────────────────── */
  async function shot(page, tag) {
    try {
      const dir = ensureDir(dataFile('debug'))
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${tag}.png`)
      await page.screenshot({ path: file })
      const all = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort()
      for (const f of all.slice(0, Math.max(0, all.length - 12))) fs.rmSync(path.join(dir, f), { force: true })
      return file
    } catch { return null }
  }

  async function open({ headed = false } = {}) {
    const { cfg, adapter, warnings } = env()
    const { context, page } = await browser.ensure({ headed })
    return { cfg, adapter, warnings, context, page }
  }

  async function requireLogin(context, adapter) {
    if (!adapter.loggedInCookie(await context.cookies())) {
      throw new Stop('NOT_LOGGED_IN', `还没登录${adapter.label}：去 设置 → 养鱼 → 账号 点「扫码登录」`)
    }
  }

  /** 过保护层 → 导航 → 看一眼有没有撞风险。撞了就收尾并抛 RiskStop。 */
  async function nav(page, adapter, url) {
    await guard.acquire({ kind: 'read' })
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    } catch (e) {
      await guard.settle({ kind: 'read', detail: `导航失败：${String(e.message).split('\n')[0]}` })
      throw e
    }
    await pause(1200)
    await checkRisk(page, adapter)
  }

  async function checkRisk(page, adapter) {
    const risk = await detectRisk(page, adapter)
    if (risk.signal) {
      await guard.settle({ kind: 'read', signal: risk.signal, detail: risk.detail })
      await shot(page, `risk-${risk.signal}`)
      throw new RiskStop(risk.signal, risk.detail)
    }
  }

  const ok = () => guard.settle({ kind: 'read' })

  /* ── 状态 / 登录 ───────────────────────────────────────────── */
  const whoami = op('whoami', async () => {
    const { adapter, context, warnings } = await open()
    const loggedIn = adapter.loggedInCookie(await context.cookies())
    return {
      ok: true, loggedIn, platform: adapter.id, label: adapter.label, overrideWarnings: warnings,
      hint: loggedIn ? '' : `还没登录${adapter.label}：去 设置 → 养鱼 → 账号 点「扫码登录」`,
    }
  })

  /** 打开有头窗口到首页，让使用者自己扫码 / 输密码；之后用 whoami 轮询登录态 */
  const openLogin = op('openLogin', async () => {
    const { adapter, page } = await open({ headed: true })
    await page.goto(adapter.home, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    return { ok: true, opened: true, hint: `已打开 ${adapter.label} 窗口：请在里面扫码登录，登录好后回到设置页点「检测登录」` }
  })

  const closeBrowser = op('closeBrowser', async () => {
    await browser.close()
    return { ok: true }
  })

  /* ── 读：推荐流 / 搜索 ─────────────────────────────────────── */
  async function listVideos(page, adapter, { url, apiKey, need }) {
    const col = collect(page, adapter.api[apiKey], adapter.parse[apiKey])
    try {
      await nav(page, adapter, url)
      await col.waitFor(1, wait(12_000))
      for (let i = 0; i < 4 && dedupeById(col.items()).length < need; i += 1) {
        await guard.acquire({ kind: 'read' })
        await humanScroll(page, rnd)
        await pause(1800)
        await checkRisk(page, adapter)
      }
      const videos = dedupeById(col.items()).slice(0, need)
      await ok()
      return {
        ok: true,
        count: videos.length,
        videos,
        ...(videos.length ? {} : { warning: `没读到列表（匹配到 ${col.responses()} 个接口响应）：可能接口变了，运行 node tools/tt.mjs selftest 看是哪一步对不上` }),
      }
    } finally { col.stop() }
  }

  const feed = op('feed', async ({ n = 8 }) => {
    const { adapter, context, page } = await open()
    await requireLogin(context, adapter)
    return listVideos(page, adapter, { url: adapter.urls.feed, apiKey: 'feed', need: clamp(n, 1, MAX_FEED, 8) })
  })

  const search = op('search', async ({ keyword, n = 8 }) => {
    const kw = String(keyword ?? '').trim().slice(0, 40)
    if (!kw) throw new Stop('BAD_ARGS', '需要关键词')
    const { adapter, context, page } = await open()
    await requireLogin(context, adapter)
    return listVideos(page, adapter, { url: adapter.urls.search(kw), apiKey: 'search', need: clamp(n, 1, MAX_FEED, 8) })
  })

  /* ── 读：读细一条 ──────────────────────────────────────────── */
  async function captureFrames(page, adapter, n) {
    const v = await firstVisible(page, adapter.selectors.video, { timeout: wait(4000) })
    if (!v) return { frames: [], note: '没找到 <video> 元素（选择器可能要更新）' }
    const dur = await v.locator.evaluate((el) => new Promise((res) => {
      if (el.readyState >= 1) return res(el.duration)
      el.addEventListener('loadedmetadata', () => res(el.duration), { once: true })
      setTimeout(() => res(el.duration), 4000)
    }))
    if (!Number.isFinite(dur) || dur <= 0) return { frames: [], note: '视频没有加载出时长，抽不了帧' }
    await v.locator.evaluate((el) => el.pause())
    const frames = []
    for (let i = 1; i <= n; i += 1) {
      const t = (dur * i) / (n + 1)
      await v.locator.evaluate((el, at) => new Promise((res) => {
        el.addEventListener('seeked', () => res(), { once: true })
        el.currentTime = at
        setTimeout(res, 2500)
      }), t)
      await sleep(250)
      const buf = await v.locator.screenshot({ type: 'jpeg', quality: 60 })
      frames.push({ atSec: Math.round(t * 10) / 10, mime: 'image/jpeg', data: buf.toString('base64') })
    }
    return { frames, note: '' }
  }

  const video = op('video', async ({ id, handle = '', comments = true, frames = 0, captions = true, commentCount = 8 }) => {
    const vid = String(id ?? '').trim()
    if (!/^[\w-]{5,40}$/.test(vid)) throw new Stop('BAD_ARGS', '视频 id 不合法')
    const { adapter, context, page } = await open()
    await requireLogin(context, adapter)
    const colDetail = collect(page, adapter.api.detail, adapter.parse.detail)
    const colComments = collect(page, adapter.api.comments, adapter.parse.comments)
    try {
      await nav(page, adapter, adapter.urls.video(vid, handle))
      await colDetail.waitFor(1, wait(8000))
      let detail = colDetail.items()[0] ?? null
      const notes = []
      if (!detail && adapter.pageData) {
        detail = adapter.pageData(await page.content())
        if (detail) notes.push('详情来自页面内嵌数据（接口没被监听到）')
      }
      if (!detail) {
        const meta = await page.evaluate(() => ({ title: document.title, desc: document.querySelector('meta[name="description"]')?.content || '' }))
        detail = { id: vid, platform: adapter.id, title: meta.title, desc: meta.desc, tags: [], url: adapter.urls.video(vid, handle), captionUrls: [] }
        notes.push('没解析到视频详情，只有页面标题和描述（可能接口变了，运行 selftest）')
      }

      let top = []
      if (comments) {
        if (!colComments.items().length) {
          const icon = await firstVisible(page, adapter.selectors.commentIcon, { timeout: wait(2000) })
          if (icon) {
            await guard.acquire({ kind: 'read' })
            await icon.locator.click()
            await colComments.waitFor(1, wait(6000))
          }
        }
        top = topComments(colComments.items(), clamp(commentCount, 1, 20, 8))
        if (!top.length) notes.push('没读到评论（没有评论，或评论接口 / 入口变了）')
      }

      let captionText = ''
      let captionLang = ''
      if (captions && detail.captionUrls?.length) {
        const cap = detail.captionUrls.find((c) => /vtt/i.test(c.format)) ?? detail.captionUrls[0]
        if (!captionAllowed(cap.url)) {
          notes.push('字幕地址不是 https 公网地址，已跳过（防止被引到内网）')
        } else {
          try {
            await guard.acquire({ kind: 'read' })
            const res = await context.request.get(cap.url, { timeout: 10_000 })
            if (res.ok()) { captionText = vttToText(await res.text()); captionLang = cap.lang }
            else notes.push(`字幕下载失败：HTTP ${res.status()}`)
          } catch (e) { notes.push(`字幕下载失败：${String(e.message).split('\n')[0].slice(0, 80)}`) }
        }
      }

      let shots = []
      const wantFrames = clamp(frames, 0, MAX_FRAMES, 0)
      if (wantFrames) {
        const r = await captureFrames(page, adapter, wantFrames)
        shots = r.frames
        if (r.note) notes.push(r.note)
      }

      await ok()
      const { captionUrls, ...videoOut } = detail
      return { ok: true, video: videoOut, comments: top, captionText, captionLang, hasCaptions: Boolean(captionText), frames: shots, notes }
    } finally {
      colDetail.stop()
      colComments.stop()
    }
  })

  /* ── 写：私信 / 评论 @ ────────────────────────────────────── */
  /** 先看写预算和暂停状态，别白白开几个页面才发现不能写 */
  function precheckWrite() {
    const st = guard.status()
    const reason = guard.pauseReason()
    if (reason) throw new Stop(st.manual ? 'MANUAL' : 'PAUSED', reason)
    if (st.write.day >= st.write.dayMax || st.write.hour >= st.write.hourMax) throw new Stop('WRITE_BUDGET', '已达到本地写操作预算（每小时 / 每天），本次不发送')
  }

  /** 去主人的主页。有主页链接直接去；抖音只有昵称时走搜索用户页点进去 */
  async function gotoOwner(page, adapter, target) {
    if (target.profileUrl) return nav(page, adapter, target.profileUrl)
    const who = target.handle || target.name
    if (!who) throw new Stop('NO_OWNER', '还没填主人的账号')
    if (!adapter.profileBySearch) return nav(page, adapter, adapter.urls.profile(who))
    await nav(page, adapter, adapter.urls.profile(who))
    const person = { handle: target.handle, name: target.name }
    for (const sel of adapter.selectors.userCard) {
      const cards = page.locator(sel)
      const count = Math.min(await cards.count().catch(() => 0), 10)
      const hits = []
      for (let i = 0; i < count; i += 1) {
        const text = `${(await cards.nth(i).innerText().catch(() => '')) || ''}\n${(await cards.nth(i).getAttribute('href').catch(() => '')) || ''}`
        if (matchesPerson(text, person)) hits.push(i)
      }
      if (hits.length > 1) {
        throw new Stop('OWNER_AMBIGUOUS', `搜索结果里有 ${hits.length} 个都像主人：为免发错人，没有继续。请在设置里填主人的「主页链接」`)
      }
      if (hits.length === 1) {
        await guard.acquire({ kind: 'read' })
        await cards.nth(hits[0]).click()
        await pause(1500)
        await checkRisk(page, adapter)
        return
      }
    }
    throw new Stop('OWNER_NOT_FOUND', `在${adapter.label}里没找到主人（${who}）：在设置里填主人的「主页链接」最准`)
  }

  async function clearInput(page) {
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Backspace')
  }

  const inputText = (loc) => loc.evaluate((el) => (el.value ?? el.innerText ?? '').toString()).catch(() => '')

  /**
   * 发送后的证据：输入框清空了，并且页面上出现了这段文字。
   * 光看到文字不够——发送失败时文字可能只是还躺在输入框里。
   */
  async function confirmSent(page, inputLoc, snippet) {
    const deadline = Date.now() + wait(8000)
    while (Date.now() < deadline) {
      const empty = !(await inputText(inputLoc)).trim()
      if (empty) {
        const seen = await page.evaluate((s) => (document.body?.innerText || '').includes(s), snippet).catch(() => false)
        if (seen) return 'confirmed'
      }
      await sleep(300)
    }
    return 'unknown'
  }

  const sendDm = op('sendDm', async ({ text, opId = null, dryRun = true, target = {} }) => {
    const { adapter, context, page } = await open()
    await requireLogin(context, adapter)
    const body = String(text ?? '')
    if (!dryRun) {
      if (!body.trim()) throw new Stop('BAD_ARGS', '私信内容为空')
      if (!opId) throw new Stop('BAD_ARGS', '真发需要 opId（防重复发送）')
      precheckWrite()
    }
    const found = {}
    await gotoOwner(page, adapter, target)

    const msgBtn = await firstVisible(page, adapter.selectors.profileMessage, { timeout: wait(4000) })
    found.profileMessage = msgBtn?.selector ?? null
    if (!msgBtn) {
      await ok()
      throw new Stop('DM_UNAVAILABLE', '主页上没找到「私信」入口：可能还没互关 / 对方关闭了私信 / 页面改版了', { step: 'profileMessage', found, debug: await shot(page, 'dm-no-message-button') })
    }
    await guard.acquire({ kind: 'read' })
    await msgBtn.locator.click()
    await pause(1200)
    await checkRisk(page, adapter)

    const input = await firstVisible(page, adapter.selectors.dmInput, { timeout: wait(5000) })
    found.dmInput = input?.selector ?? null
    const sendBtn = await firstVisible(page, adapter.selectors.dmSend, { timeout: wait(800) })
    found.dmSend = sendBtn?.selector ?? null
    if (!input) {
      await ok()
      throw new Stop('DM_UNAVAILABLE', '点了「私信」但没出现输入框：页面改版了，或对方不接受陌生人私信', { step: 'dmInput', found, debug: await shot(page, 'dm-no-input') })
    }
    if (dryRun) { await ok(); return { ok: true, dryRun: true, found } }

    // 真要发了：此时才占写预算（定位失败不烧预算）
    await guard.acquire({ kind: 'write', opId, waitWriteMs: 0 })
    try {
      await input.locator.click()
      await humanType(page, body, rnd, pace)
      if (sendBtn) await sendBtn.locator.click()
      else await page.keyboard.press('Enter')
      const outcome = await confirmSent(page, input.locator, body.split('\n')[0].slice(0, 16))
      const risk = await detectRisk(page, adapter)
      await guard.settle({ kind: 'write', opId, write: outcome, signal: risk.signal, detail: risk.detail })
      if (outcome !== 'confirmed') {
        throw new Stop('SEND_UNCONFIRMED', '点了发送但没看到消息出现：结果不确定，已禁止自动重发（请人工核对后在设置页处理）', { found, debug: await shot(page, 'dm-unconfirmed') })
      }
      return { ok: true, sent: true, found }
    } catch (e) {
      if (!(e instanceof Stop)) {
        await guard.settle({ kind: 'write', opId, write: 'unknown', detail: String(e.message).split('\n')[0] })
      }
      throw e
    }
  })

  const postComment = op('postComment', async ({ id, handle = '', mention, text, opId = null, dryRun = true, target = {} }) => {
    const { adapter, context, page } = await open()
    await requireLogin(context, adapter)
    const vid = String(id ?? '').trim()
    if (!/^[\w-]{5,40}$/.test(vid)) throw new Stop('BAD_ARGS', '视频 id 不合法')
    const who = String(mention ?? '').replace(/^@/, '').trim()
    if (!who) throw new Stop('NO_OWNER', '没有要 @ 的人')
    const body = String(text ?? '')
    if (!dryRun) {
      if (!body.trim()) throw new Stop('BAD_ARGS', '评论内容为空')
      if (!opId) throw new Stop('BAD_ARGS', '真发需要 opId（防重复发送）')
      precheckWrite()
    }
    const found = {}
    await nav(page, adapter, adapter.urls.video(vid, handle))

    let input = await firstVisible(page, adapter.selectors.commentInput, { timeout: wait(2500) })
    if (!input) {
      const icon = await firstVisible(page, adapter.selectors.commentIcon, { timeout: wait(2000) })
      if (icon) {
        await guard.acquire({ kind: 'read' })
        await icon.locator.click()
        input = await firstVisible(page, adapter.selectors.commentInput, { timeout: wait(4000) })
      }
    }
    found.commentInput = input?.selector ?? null
    if (!input) {
      await ok()
      throw new Stop('COMMENT_UNAVAILABLE', '没找到评论输入框：评论被关闭了，或页面改版了', { step: 'commentInput', found, debug: await shot(page, 'comment-no-input') })
    }

    // @ 必须从平台的建议列表里点出来才是真提及（纯文本 "@xxx" 不会通知对方）。
    // 建议列表里找不到主人就放弃——宁可不发，也不发一条没有效果的公开评论、更不 @ 错人。
    await input.locator.click()
    await page.keyboard.type('@')
    await humanType(page, who, rnd, pace)
    const list = await firstVisible(page, adapter.selectors.mentionItem, { timeout: wait(4000) })
    found.mentionItem = list?.selector ?? null
    let pick = null
    let matched = 0
    if (list) {
      const items = page.locator(list.selector)
      const n = Math.min(await items.count().catch(() => 0), 10)
      for (let i = 0; i < n; i += 1) {
        if (matchesPerson((await items.nth(i).innerText().catch(() => '')) || '', { handle: target.handle, name: target.name || who })) {
          matched += 1
          pick ??= items.nth(i)
        }
      }
    }
    if (matched > 1) {
      await clearInput(page)
      await ok()
      throw new Stop('MENTION_AMBIGUOUS', `@ 的建议列表里有 ${matched} 个都像主人（${who}）：为免 @ 错人，没有发送。请在设置里填准确的抖音号 / 用户名`, { step: 'mention', found, debug: await shot(page, 'comment-ambiguous-mention') })
    }
    if (!pick) {
      await clearInput(page)
      await ok()
      throw new Stop('MENTION_UNAVAILABLE', `@ 的建议列表里没找到主人（${who}）：可能需要先互关，或平台改版了。没有发送`, { step: 'mention', found, debug: await shot(page, 'comment-no-mention') })
    }
    if (dryRun) {
      await clearInput(page) // 试运行：只验证 @ 流程走得通，不留任何草稿
      await ok()
      return { ok: true, dryRun: true, found }
    }

    await guard.acquire({ kind: 'write', opId, waitWriteMs: 0 })
    try {
      await pick.click()
      await humanType(page, ` ${body}`, rnd, pace)
      const post = await firstVisible(page, adapter.selectors.commentPost, { timeout: wait(2000) })
      found.commentPost = post?.selector ?? null
      if (post) await post.locator.click()
      else await page.keyboard.press('Enter')
      const outcome = await confirmSent(page, input.locator, body.slice(0, 16))
      const risk = await detectRisk(page, adapter)
      await guard.settle({ kind: 'write', opId, write: outcome, signal: risk.signal, detail: risk.detail })
      if (outcome !== 'confirmed') {
        throw new Stop('SEND_UNCONFIRMED', '点了发布但没看到评论出现：结果不确定（可能进了审核），已禁止自动重发', { found, debug: await shot(page, 'comment-unconfirmed') })
      }
      return { ok: true, sent: true, found }
    } catch (e) {
      if (!(e instanceof Stop)) {
        await guard.settle({ kind: 'write', opId, write: 'unknown', detail: String(e.message).split('\n')[0] })
      }
      throw e
    }
  })

  /* ── 自检：把每条平台假设逐条核对一遍 ─────────────────────── */
  const selftest = op('selftest', async ({ target = {} }) => {
    const checks = []
    const add = (name, pass, detail = '') => checks.push({ name, ok: Boolean(pass), detail })
    const { adapter, warnings, context } = await open()
    add('浏览器可用', true, `${adapter.label}（${browser.running ? '已启动' : ''}）`)
    for (const w of warnings) add('覆盖文件', false, w)
    const loggedIn = adapter.loggedInCookie(await context.cookies())
    add('登录态', loggedIn, loggedIn ? '' : '没有 sessionid：先扫码登录')
    if (!loggedIn) return { ok: false, platform: adapter.id, checks }

    const f = await feed.inner({ n: 3 })
    add('推荐流接口', f.ok && f.count > 0, f.ok ? (f.count ? `读到 ${f.count} 条` : f.warning) : f.error)
    const first = f.videos?.[0]
    if (first) {
      const cover = ['id', 'desc', 'authorHandle', 'url'].map((k) => `${k}${first[k] ? '✓' : '✗'}`).join(' ')
      add('视频字段', first.id && first.desc !== undefined && first.url, cover)
      const v = await video.inner({ id: first.id, handle: first.authorHandle, comments: true, frames: 1, captions: true })
      add('视频详情', v.ok && v.video?.desc, v.ok ? (v.notes.find((n) => /没解析到/.test(n)) ?? '解析成功') : v.error)
      add('评论接口', v.ok && v.comments.length > 0, v.ok ? `${v.comments.length} 条` : v.error)
      add('抽帧', v.ok && v.frames.length > 0, v.ok ? (v.frames.length ? '1 帧' : v.notes.find((n) => /video|视频/.test(n)) ?? '没抽到') : v.error)
      const c = await postComment.inner({ id: first.id, handle: first.authorHandle, mention: target.name || target.handle || 'x', text: 'selftest', dryRun: true, target })
      add('评论入口（试运行）', c.ok || ['MENTION_UNAVAILABLE'].includes(c.code), c.ok ? JSON.stringify(c.found) : `${c.code}：${c.error}`)
    }
    if (target.profileUrl || target.handle || target.name) {
      const d = await sendDm.inner({ dryRun: true, target })
      add('私信入口（试运行）', d.ok, d.ok ? JSON.stringify(d.found) : `${d.code}：${d.error}`)
    } else {
      add('私信入口（试运行）', true, '跳过：还没填主人的账号')
    }
    return { ok: checks.every((c) => c.ok), platform: adapter.id, checks }
  })

  return { whoami, openLogin, closeBrowser, feed, search, video, sendDm, postComment, selftest }
}
