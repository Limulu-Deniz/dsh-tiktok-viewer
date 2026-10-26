// 抖音（www.douyin.com）适配器。
//
// ⚠️ 这里的接口路径、JSON 字段、页面选择器都来自对网页版的公开认知，**没有对线上站点逐条验证过**
//    （写这个适配器时的环境访问不了 douyin.com）。网页版改版很频繁——
//    出问题先跑 `node tools/tt.mjs selftest` 看是哪一条对不上，再用
//    <DSH_HOME>/tt-fish/platform-overrides.json 覆盖选择器 / 接口匹配，不用改插件代码。
//
// 读数据的办法：打开页面，监听页面自己发出的 XHR 响应（页面带着自己的签名发请求，
// 我们只读它收到的 JSON）——不伪造签名请求，也不抓取其它用户的数据。
import { num, str, pick, firstLine, uniq, topComments, dedupeById } from './shared.mjs'

const HOME = 'https://www.douyin.com/'

/** aweme 对象 → 统一的 Video */
export function awemeToVideo(a) {
  if (!a || typeof a !== 'object') return null
  const id = str(pick(a.aweme_id, a.group_id, a.id))
  if (!id) return null
  const author = a.author && typeof a.author === 'object' ? a.author : {}
  const st = a.statistics || {}
  const desc = str(a.desc)
  const tags = uniq([
    ...(a.text_extra || []).map((t) => t?.hashtag_name),
    ...(a.cha_list || []).map((c) => c?.cha_name),
  ])
  const dur = num(a.video?.duration ?? a.duration)
  return {
    id,
    platform: 'douyin',
    title: firstLine(desc),
    desc,
    author: str(author.nickname),
    authorHandle: str(pick(author.unique_id, author.short_id)),
    authorId: str(pick(author.sec_uid, author.uid)),
    tags,
    url: `${HOME}video/${id}`,
    cover: str(pick(a.video?.cover?.url_list?.[0], a.video?.origin_cover?.url_list?.[0], a.video?.dynamic_cover?.url_list?.[0])),
    duration: dur > 1000 ? Math.round(dur / 1000) : dur, // 抖音的 duration 是毫秒
    createTime: num(a.create_time),
    playCount: num(st.play_count),
    likeCount: num(st.digg_count),
    commentCount: num(st.comment_count),
    shareCount: num(st.share_count),
    collectCount: num(st.collect_count),
    isAd: Boolean(a.is_ads || a.raw_ad_data || a.ad_aweme_source),
    isLive: Boolean(a.cell_room || a.room_id || a.live_room),
    isImages: Array.isArray(a.images) && a.images.length > 0,
    music: str(a.music?.title),
    captionUrls: [],
  }
}

const list = (j, ...keys) => {
  for (const k of keys) if (Array.isArray(j?.[k])) return j[k]
  return []
}

export default {
  id: 'douyin',
  label: '抖音',
  home: HOME,
  locale: 'zh-CN',
  // 抖音没有"按抖音号直达主页"的地址：只有昵称 / 抖音号时要走搜索用户页再点进去
  profileBySearch: true,

  urls: {
    feed: HOME,
    search: (kw) => `${HOME}search/${encodeURIComponent(kw)}?type=video`,
    video: (id) => `${HOME}video/${id}`,
    // 个人主页：有 sec_uid 最准；只有抖音号时走搜索用户页
    profile: (handle) => `${HOME}search/${encodeURIComponent(handle)}?type=user`,
  },

  // 页面自己发的请求里，哪些响应是我们要读的
  api: {
    feed: /\/aweme\/v1\/web\/(tab\/feed|module\/feed|familiar\/feed)\//,
    search: /\/aweme\/v1\/web\/(general\/search\/(single|stream)|search\/item)\//,
    detail: /\/aweme\/v1\/web\/aweme\/detail\//,
    comments: /\/aweme\/v1\/web\/comment\/list\/(?!reply)/,
  },

  parse: {
    feed: (j) => dedupeById(list(j, 'aweme_list').map(awemeToVideo).filter(Boolean)),
    search: (j) => dedupeById([
      ...list(j, 'data').map((x) => x?.aweme_info ?? x?.aweme_mix_info?.mix_items?.[0]),
      ...list(j, 'aweme_list'),
    ].map(awemeToVideo).filter(Boolean)),
    detail: (j) => awemeToVideo(j?.aweme_detail),
    comments: (j) => list(j, 'comments').map((c) => ({
      id: str(c?.cid),
      text: str(c?.text),
      likes: num(c?.digg_count),
      replies: num(c?.reply_comment_total),
      author: str(c?.user?.nickname),
    })).filter((c) => c.text),
  },

  /** 页面里内嵌的数据兜底（抖音基本靠 XHR，这里没有） */
  pageData: null,

  // 候选选择器（Playwright 语法）。前面的优先；用户覆盖文件里的会插在最前面。
  selectors: {
    video: ['video'],
    commentIcon: ['[data-e2e="feed-comment-icon"]', '[data-e2e="video-player-comment"]', '[data-e2e="comment-icon"]'],
    commentInput: ['[data-e2e="comment-input"] [contenteditable="true"]', '.public-DraftEditor-content', 'div[contenteditable="true"]'],
    commentPost: ['[data-e2e="comment-post"]', 'button:has-text("发布")'],
    mentionItem: ['[data-e2e="mention-item"]', '[role="listbox"] [role="option"]', '[class*="mention"] li'],
    profileMessage: ['[data-e2e="user-info-message"]', 'button:has-text("私信")'],
    dmInput: ['[data-e2e="chat-input"] [contenteditable="true"]', '[data-e2e="chat-input"]', 'div[contenteditable="true"]'],
    dmSend: ['[data-e2e="chat-send"]', 'button:has-text("发送")'],
    dmBubble: ['[data-e2e="chat-message"]', '[class*="message-item"]'],
    // 搜索用户结果页：点第一个匹配的用户进主页
    userCard: ['[data-e2e="search-user-card"] a', '[data-e2e="user-card"] a', 'a[href*="/user/"]'],
  },

  risk: {
    captchaSelectors: ['#captcha_container', '.captcha_verify_container', '.secsdk-captcha-drag-icon', '[class*="captcha-verify"]', 'iframe[src*="captcha"]'],
    captchaText: /(请完成验证|拖动滑块|安全验证|验证码|完成拼图)/,
    rateText: /(操作(太|过)于?频繁|请稍后(再)?试|访问(太|过)于?频繁)/,
  },

  /** 登录态：sessionid 在登录后才会种下 */
  loggedInCookie: (cookies) => cookies.some((c) => c.name === 'sessionid' && c.value && /douyin\.com$/.test(c.domain)),
}
