// 仿真站点：用 Playwright 的路由拦截，把对 www.douyin.com / www.tiktok.com 的请求接管到本地。
// 其它任何域名一律拒绝——测试绝不会碰真实互联网。
//
// ⚠️ 诚实说明：这个仿真站点是"我对抖音 / TikTok 网页版的认知"的实现——接口路径、JSON 形状、
//    data-e2e 属性都是按适配器里写的假设搭的。所以它验证的是：驱动层的机制（拦截、解析、拟人节奏、
//    风险熔断、写操作失败即封闭、认人）和适配器内部的一致性（匹配正则、解析器、选择器能对上
//    它自己假设的页面），**不能证明线上站点真是这个样子**。线上核对靠 `node tools/tt.mjs selftest`。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as F from './fixtures/platform-data.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLIP = fs.readFileSync(path.join(HERE, 'fixtures', 'clip.webm'))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

export const OWNER = { handle: 'owner1', name: '小明', secUid: 'MS4wLjOWNER' }
export const DECOY = { handle: 'other_user', name: '小明的朋友', secUid: 'MS4wLjDECOY' } // 昵称以"小明"开头的陌生人
export const TWIN = { handle: 'twin_x', name: '小明', secUid: 'MS4wLjTWIN' } // 昵称和主人一模一样的另一个人

export const newState = (over = {}) => ({
  requests: [], // 每个请求记一行，测试据此断言"没有多余的页面操作"
  dmAttempts: [], dms: [], comments: [],
  captcha: false, rateLimit: false,
  noDm: false, altDmButton: false, dmDelivers: true,
  noMention: false, twinOwner: false,
  commentsNeedClick: undefined, // 缺省：抖音要点评论图标才出现输入框，TikTok 直接显示
  detailApi: true,
  captionUrl: '', // 非空时，TikTok 的字幕地址指向它（测试里是本地 http 服务）
  feedPages: 3,
  ...over,
})

const UI = {
  douyin: { msgAttr: 'user-info-message', msgText: '私信', send: 'chat-send', sendText: '发送', bubble: 'chat-message', cIcon: 'feed-comment-icon', postText: '发布' },
  tiktok: { msgAttr: 'message-button', msgText: 'Message', send: 'message-send', sendText: 'Send', bubble: 'chat-item', cIcon: 'comment-icon', postText: 'Post' },
}

const json = (route, obj, status = 200) => route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(obj) })
const html = (route, body) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body })
const notFound = (route) => route.fulfill({ status: 404, body: 'not found' })

function clip(route) {
  const range = route.request().headers().range
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range)
    const start = Number(m[1])
    const end = m[2] ? Math.min(Number(m[2]), CLIP.length - 1) : CLIP.length - 1
    return route.fulfill({ status: 206, headers: { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${CLIP.length}` }, body: CLIP.subarray(start, end + 1) })
  }
  return route.fulfill({ status: 200, headers: { 'content-type': 'video/webm', 'accept-ranges': 'bytes' }, body: CLIP })
}

const withCaption = (item, state) => (state.captionUrl
  ? { ...item, video: { ...item.video, subtitleInfos: [{ ...item.video.subtitleInfos[0], Url: state.captionUrl }] } }
  : item)

const gen = (platform, batch, i) => {
  const id = `${platform === 'tiktok' ? '74' : '73'}${String(batch).padStart(8, '0')}${String(i).padStart(9, '0')}`
  return platform === 'tiktok'
    ? { ...F.itemB, id, desc: `batch ${batch} item ${i}`, author: { uniqueId: 'gen_author', nickname: 'Gen' } }
    : { ...F.awemeB, aweme_id: id, desc: `第 ${batch} 批第 ${i} 条` }
}

function shell(state, platform, body, script = '', extraHead = '') {
  const toast = platform === 'tiktok' ? 'Too many requests, try again later' : '操作太频繁，请稍后再试'
  const captcha = platform === 'tiktok' ? 'Drag the slider to verify' : '请完成验证，拖动滑块'
  return `<!doctype html><html><head><meta charset="utf-8"><title>mock ${platform}</title>${extraHead}
<style>body{font:14px sans-serif} #chat,#cpanel{margin:8px;padding:8px;border:1px solid #ccc} [contenteditable]{min-height:24px;border:1px solid #999;padding:2px}</style></head><body>
${state.captcha ? `<div id="captcha_container" style="position:fixed;inset:0;background:#fff;z-index:99">${captcha}</div>` : ''}
${state.rateLimit ? `<div class="toast">${toast}</div>` : ''}
${body}<script>${script}</script></body></html>`
}

/* ── 页面：个人主页（私信入口）/ 视频页（评论、@） ─────────────── */
function profilePage(state, platform, person) {
  const ui = UI[platform]
  const btn = state.noDm ? ''
    : state.altDmButton ? `<button id="dm-open">${ui.msgText}</button>`
      : `<button data-e2e="${ui.msgAttr}" id="dm-open">${ui.msgText}</button>`
  const body = `<h1>${person.name}</h1><div>ID: ${person.handle}</div>${btn}
<div id="chat" style="display:none">
  <div data-e2e="chat-input"><div id="ci" contenteditable="true"></div></div>
  <button data-e2e="${ui.send}" id="send">${ui.sendText}</button>
  <div id="log"></div>
</div>`
  const script = `
const DELIVER = ${state.dmDelivers}
const open = document.getElementById('dm-open')
if (open) open.onclick = () => { document.getElementById('chat').style.display = 'block' }
const ci = document.getElementById('ci'), log = document.getElementById('log')
async function send() {
  const t = ci.innerText.trim(); if (!t) return
  await fetch('/__mock/dm?delivered=' + (DELIVER ? 1 : 0), { method: 'POST', body: t })
  if (DELIVER) { const d = document.createElement('div'); d.setAttribute('data-e2e', '${ui.bubble}'); d.textContent = t; log.appendChild(d); ci.innerText = '' }
}
document.getElementById('send').onclick = send
ci.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }`
  return shell(state, platform, body, script)
}

function videoPage(state, platform, id, { rehydrate = false } = {}) {
  const ui = UI[platform]
  const needClick = state.commentsNeedClick ?? (platform === 'douyin')
  const users = [DECOY, OWNER, ...(state.twinOwner ? [TWIN] : [])]
  const detailUrl = platform === 'tiktok' ? '/api/item/detail/?itemId=' : '/aweme/v1/web/aweme/detail/?aweme_id='
  const commentUrl = platform === 'tiktok' ? '/api/comment/list/?aweme_id=' : '/aweme/v1/web/comment/list/?aweme_id='
  const body = `<video id="v" src="/__mock/clip.webm" muted loop autoplay playsinline width="270" height="480"></video>
<div data-e2e="${ui.cIcon}" id="cicon">评论</div>
<div id="cpanel" style="display:${needClick ? 'none' : 'block'}">
  <div data-e2e="comment-input"><div id="ci" contenteditable="true"></div></div>
  <ul id="mlist" data-e2e="mention-list" role="listbox" style="display:none"></ul>
  <button data-e2e="comment-post" id="post">${ui.postText}</button>
  <div id="comments"></div>
</div>`
  const script = `
const ID = ${JSON.stringify(id)}, USERS = ${JSON.stringify(users)}, NO_MENTION = ${state.noMention}
${state.detailApi ? `fetch('${detailUrl}' + ID).then((r) => r.json())` : ''}
${needClick ? '' : `fetch('${commentUrl}' + ID)`}
document.getElementById('cicon').onclick = () => { document.getElementById('cpanel').style.display = 'block'; fetch('${commentUrl}' + ID) }
const ci = document.getElementById('ci'), list = document.getElementById('mlist'), comments = document.getElementById('comments')
const caretToEnd = () => { const r = document.createRange(); r.selectNodeContents(ci); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); ci.focus() }
ci.addEventListener('input', () => {
  const m = /@([^\\s@]*)$/.exec(ci.innerText)
  list.innerHTML = ''
  if (m && !NO_MENTION) {
    for (const u of USERS.filter((u) => (u.name + u.handle).includes(m[1]))) {
      const li = document.createElement('li'); li.setAttribute('role', 'option'); li.setAttribute('data-e2e', 'mention-item')
      li.innerHTML = '<b>' + u.name + '</b><br>' + u.handle
      li.onclick = () => {
        ci.innerHTML = ci.innerHTML.replace(/@[^\\s@<]*$/, '')
        const sp = document.createElement('span'); sp.className = 'mention'; sp.dataset.handle = u.handle; sp.contentEditable = 'false'; sp.textContent = '@' + u.name
        ci.appendChild(sp); ci.append(document.createTextNode('\\u00a0'))
        list.style.display = 'none'; caretToEnd()
      }
      list.appendChild(li)
    }
  }
  list.style.display = list.children.length ? 'block' : 'none'
})
document.getElementById('post').onclick = async () => {
  const mentions = [...ci.querySelectorAll('.mention')].map((s) => s.dataset.handle)
  const text = ci.innerText.trim(); if (!text) return
  await fetch('/__mock/comment', { method: 'POST', body: JSON.stringify({ text, mentions, videoId: ID }) })
  const d = document.createElement('div'); d.textContent = text; comments.appendChild(d); ci.innerHTML = ''
}`
  const head = rehydrate
    ? `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: withCaption(F.itemA, state) } } } })}</script>`
    : ''
  return shell(state, platform, body, script, head)
}

/* ── 各站点的路由 ───────────────────────────────────────── */
function douyin(route, url, state) {
  const p = url.pathname
  if (p === '/') {
    return html(route, shell(state, 'douyin', '<div>推荐</div>', `
let page = 0
async function load() { const r = await fetch('/aweme/v1/web/tab/feed/?aid=6383&page=' + (page++)); await r.json() }
load(); addEventListener('wheel', () => load())`))
  }
  if (p === '/aweme/v1/web/tab/feed/') {
    const page = Number(url.searchParams.get('page') || 0)
    if (page === 0) return json(route, { aweme_list: [F.awemeA, F.awemeB, F.awemeAd] })
    return json(route, { aweme_list: page < state.feedPages ? [0, 1, 2].map((i) => gen('douyin', page, i)) : [] })
  }
  if (p.startsWith('/search/')) {
    const kw = decodeURIComponent(p.slice('/search/'.length))
    if (url.searchParams.get('type') === 'user') {
      const cards = [DECOY, ...(state.twinOwner ? [TWIN] : []), OWNER]
      return html(route, shell(state, 'douyin', cards.map((u) => `<div data-e2e="search-user-card"><a href="/user/${u.secUid}" style="display:block"><div>${u.name}</div><div>抖音号：${u.handle}</div></a></div>`).join('')))
    }
    return html(route, shell(state, 'douyin', `<div>搜索 ${kw}</div>`, `fetch('/aweme/v1/web/general/search/single/?keyword=' + encodeURIComponent(${JSON.stringify(kw)})).then((r) => r.json()); addEventListener('wheel', () => {})`))
  }
  if (p === '/aweme/v1/web/general/search/single/') return json(route, F.douyinSearch)
  if (p.startsWith('/user/')) {
    const sec = p.slice('/user/'.length)
    const person = [OWNER, DECOY, TWIN].find((u) => u.secUid === sec)
    return person ? html(route, profilePage(state, 'douyin', person)) : notFound(route)
  }
  if (p.startsWith('/video/')) return html(route, videoPage(state, 'douyin', p.slice('/video/'.length)))
  if (p === '/aweme/v1/web/aweme/detail/') return json(route, F.douyinDetail)
  if (p === '/aweme/v1/web/comment/list/') return json(route, F.douyinComments)
  return null
}

function tiktok(route, url, state) {
  const p = url.pathname
  if (p === '/foryou') {
    return html(route, shell(state, 'tiktok', '<div>For You</div>', `
let page = 0
async function load() { const r = await fetch('/api/recommend/item_list/?aid=1988&page=' + (page++)); await r.json() }
load(); addEventListener('wheel', () => load())`))
  }
  if (p === '/api/recommend/item_list/') {
    const page = Number(url.searchParams.get('page') || 0)
    if (page === 0) return json(route, { itemList: [withCaption(F.itemA, state), F.itemB, F.itemAd] })
    return json(route, { itemList: page < state.feedPages ? [0, 1, 2].map((i) => gen('tiktok', page, i)) : [] })
  }
  if (p === '/search/video') {
    return html(route, shell(state, 'tiktok', '<div>search</div>', `fetch('/api/search/item/full/?keyword=' + encodeURIComponent(${JSON.stringify(url.searchParams.get('q') || '')})).then((r) => r.json())`))
  }
  if (p === '/api/search/item/full/') return json(route, F.tiktokSearchFull)
  let m
  if ((m = /^\/@([^/]+)\/video\/([\w-]+)$/.exec(p))) return html(route, videoPage(state, 'tiktok', m[2], { rehydrate: true }))
  if ((m = /^\/@([^/]+)$/.exec(p))) {
    const person = [OWNER, DECOY, TWIN].find((u) => u.handle === m[1])
    return person ? html(route, profilePage(state, 'tiktok', person)) : notFound(route)
  }
  if (p === '/api/item/detail/') return json(route, { itemInfo: { itemStruct: withCaption(F.itemA, state) } })
  if (p === '/api/comment/list/') return json(route, F.tiktokComments)
  return null
}

/** 站点之外的辅助端点：视频文件、字幕、封面、记录私信 / 评论 */
function common(route, url, state) {
  const p = url.pathname
  if (p === '/__mock/clip.webm') return clip(route)
  if (p === '/__mock/dm') {
    const text = route.request().postData() || ''
    state.dmAttempts.push(text)
    if (url.searchParams.get('delivered') === '1') state.dms.push(text)
    return route.fulfill({ status: 200, body: 'ok' })
  }
  if (p === '/__mock/comment') {
    state.comments.push(JSON.parse(route.request().postData() || '{}'))
    return route.fulfill({ status: 200, body: 'ok' })
  }
  return null
}

const CDN_HOSTS = new Set(['v16.example', 'p3.example', 'p16.example'])

export async function installMockSite(context, platform, state) {
  const host = platform === 'tiktok' ? 'www.tiktok.com' : 'www.douyin.com'
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    state.requests.push(`${route.request().method()} ${url.host}${url.pathname}${url.search}`)
    if (CDN_HOSTS.has(url.host)) {
      if (url.pathname.endsWith('.vtt')) return route.fulfill({ status: 200, contentType: 'text/vtt', body: F.vtt })
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG })
    }
    if (url.host !== host) return route.abort() // 其它域名一律不放行
    const handled = common(route, url, state) ?? (platform === 'tiktok' ? tiktok(route, url, state) : douyin(route, url, state))
    return handled ?? notFound(route)
  })
}

export const loginCookie = (platform) => ({
  name: 'sessionid', value: 'mock-session', path: '/',
  domain: platform === 'tiktok' ? '.tiktok.com' : '.douyin.com',
})

/** 预装的 Chromium（沙箱里有）；本机有 Chrome 的开发者可以用 TT_TEST_CHROME 指过去 */
export function findChrome() {
  if (process.env.TT_TEST_CHROME) return process.env.TT_TEST_CHROME
  const root = '/opt/pw-browsers'
  try {
    for (const d of fs.readdirSync(root)) {
      if (!d.startsWith('chromium-')) continue
      for (const sub of ['chrome-linux64', 'chrome-linux']) {
        const exe = path.join(root, d, sub, 'chrome')
        if (fs.existsSync(exe)) return exe
      }
    }
  } catch { /* 没有预装浏览器 */ }
  return null
}
