// TikTok（www.tiktok.com）适配器。
//
// ⚠️ 同抖音适配器：接口、字段、选择器都是按网页版的公开认知写的，没有对线上站点逐条验证过。
//    出问题：`node tools/tt.mjs selftest` 定位 → <DSH_HOME>/tt-fish/platform-overrides.json 覆盖。
import { num, str, pick, firstLine, uniq, dedupeById } from './shared.mjs'

const HOME = 'https://www.tiktok.com/'

/** itemStruct → 统一的 Video。TikTok 的 author 有时是对象有时直接是用户名字符串。 */
export function itemToVideo(it) {
  if (!it || typeof it !== 'object') return null
  const id = str(it.id)
  if (!id) return null
  const au = typeof it.author === 'object' && it.author ? it.author : { uniqueId: it.author }
  const st = it.stats || {}
  const desc = str(it.desc)
  const handle = str(pick(au.uniqueId, au.unique_id))
  const tags = uniq([
    ...(it.textExtra || []).map((t) => t?.hashtagName),
    ...(it.challenges || []).map((c) => c?.title),
  ])
  const subs = it.video?.subtitleInfos || []
  return {
    id,
    platform: 'tiktok',
    title: firstLine(desc),
    desc,
    author: str(au.nickname),
    authorHandle: handle,
    authorId: str(au.id),
    tags,
    // 路径里的 @用户名只是装饰，平台按视频 id 解析；拿不到作者时用占位
    url: `${HOME}@${handle || '_'}/video/${id}`,
    cover: str(pick(it.video?.cover, it.video?.originCover, it.video?.dynamicCover)),
    duration: num(it.video?.duration),
    createTime: num(it.createTime),
    playCount: num(st.playCount),
    likeCount: num(st.diggCount),
    commentCount: num(st.commentCount),
    shareCount: num(st.shareCount),
    collectCount: num(st.collectCount),
    isAd: Boolean(it.isAd || it.adAuthorization),
    isLive: Boolean(it.liveRoomInfo || it.isLive),
    isImages: Boolean(it.imagePost && it.imagePost.images?.length),
    music: str(it.music?.title),
    // 自动字幕（WebVTT）的地址；有的视频没有
    captionUrls: subs.map((s) => ({ lang: str(s?.LanguageCodeName), url: str(s?.Url), format: str(s?.Format), source: str(s?.Source) })).filter((s) => s.url),
  }
}

const list = (j, ...keys) => {
  for (const k of keys) if (Array.isArray(j?.[k])) return j[k]
  return []
}

export default {
  id: 'tiktok',
  label: 'TikTok',
  home: HOME,
  locale: 'en-US',
  profileBySearch: false, // https://www.tiktok.com/@handle 直达

  urls: {
    feed: `${HOME}foryou`,
    search: (kw) => `${HOME}search/video?q=${encodeURIComponent(kw)}`,
    video: (id, handle) => `${HOME}@${handle || '_'}/video/${id}`,
    profile: (handle) => `${HOME}@${handle}`,
  },

  api: {
    feed: /\/api\/(recommend\/item_list|preload\/item_list)\//,
    search: /\/api\/search\/(item|general|video)\/full\//,
    detail: /\/api\/item\/detail\//,
    comments: /\/api\/comment\/list\/(?!reply)/,
  },

  parse: {
    feed: (j) => dedupeById(list(j, 'itemList').map(itemToVideo).filter(Boolean)),
    search: (j) => dedupeById([
      ...list(j, 'item_list'),
      ...list(j, 'data').map((x) => x?.item),
    ].map(itemToVideo).filter(Boolean)),
    detail: (j) => itemToVideo(j?.itemInfo?.itemStruct),
    comments: (j) => list(j, 'comments').map((c) => ({
      id: str(c?.cid),
      text: str(c?.text),
      likes: num(c?.digg_count),
      replies: num(c?.reply_comment_total),
      author: str(pick(c?.user?.nickname, c?.user?.unique_id)),
    })).filter((c) => c.text),
  },

  /** 视频页的内嵌数据：detail 接口没被监听到时的兜底 */
  pageData: (html) => {
    const m = /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/.exec(html)
    if (!m) return null
    try {
      const scope = JSON.parse(m[1])['__DEFAULT_SCOPE__'] || {}
      return itemToVideo(scope['webapp.video-detail']?.itemInfo?.itemStruct)
    } catch { return null }
  },

  selectors: {
    video: ['video'],
    commentIcon: ['[data-e2e="comment-icon"]', '[data-e2e="browse-comment-icon"]'],
    commentInput: ['[data-e2e="comment-input"] [contenteditable="true"]', '[data-e2e="comment-input"]', 'div[contenteditable="true"]'],
    commentPost: ['[data-e2e="comment-post"]', 'button:has-text("Post")'],
    mentionItem: ['[data-e2e="mention-list"] [role="option"]', '[data-e2e="mention-item"]', '[role="listbox"] [role="option"]'],
    profileMessage: ['[data-e2e="message-button"]', '[data-e2e="user-message"]', 'button:has-text("Message")'],
    dmInput: ['[data-e2e="chat-input"] [contenteditable="true"]', '[data-e2e="message-input-area"] [contenteditable="true"]', 'div[contenteditable="true"]'],
    dmSend: ['[data-e2e="message-send"]', '[data-e2e="chat-send"]', 'button[aria-label="Send"]'],
    dmBubble: ['[data-e2e="chat-item"]', '[data-e2e="message-item"]'],
    userCard: ['[data-e2e="search-user-container"] a', '[data-e2e="user-card"] a'],
  },

  risk: {
    captchaSelectors: ['#captcha_container', '.captcha_verify_container', '.secsdk-captcha-drag-icon', '[class*="captcha-verify"]', 'iframe[src*="captcha"]'],
    captchaText: /(Verify to continue|Drag the slider|Select 2 objects|Click on the shapes|Verify it's you)/i,
    rateText: /(Too many (requests|attempts)|Maximum number of attempts|try again later|slow down)/i,
  },

  loggedInCookie: (cookies) => cookies.some((c) => c.name === 'sessionid' && c.value && /tiktok\.com$/.test(c.domain)),
}
