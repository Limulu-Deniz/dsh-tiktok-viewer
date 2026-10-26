// 夹具：按"我对抖音 / TikTok 网页版接口的认知"构造的响应。
// ⚠️ 这些不是从线上抓的——它们验证的是解析器的内部一致性和对脏数据的容错，
//    不能证明线上接口真是这个形状。线上核对请用 `node tools/tt.mjs selftest`。

export const awemeA = {
  aweme_id: '7301000000000000001',
  desc: '用回收电容修好了一盏台灯\n#修理 #手作',
  create_time: 1792800000,
  author: { nickname: '老张修东西', unique_id: 'laozhang_fix', sec_uid: 'MS4wLjABAAAA_secuid_A', uid: '111' },
  statistics: { digg_count: 12034, comment_count: 311, share_count: 90, collect_count: 700, play_count: 250000 },
  video: { cover: { url_list: ['https://p3.example/cover-a.jpeg'] }, duration: 45300 },
  text_extra: [{ hashtag_name: '修理' }, { hashtag_name: '手作' }, { type: 0 }],
  cha_list: [{ cha_name: '修理' }],
  music: { title: '原声 - 老张修东西' },
}

export const awemeB = {
  aweme_id: '7301000000000000002',
  desc: '猫咪第一次见到升降猫窝',
  create_time: '1792700000', // 脏数据：数字是字符串
  author: { nickname: '喵喵日记', short_id: 'miao123', uid: '222' }, // 没有 unique_id、sec_uid
  statistics: { digg_count: '88', comment_count: '5' }, // 字符串
  video: { cover: { url_list: [] }, duration: 12 }, // duration 以秒给
  text_extra: null,
}

export const awemeAd = { aweme_id: '7301000000000000003', desc: '限时秒杀', is_ads: true, author: { nickname: '商家' } }
export const awemeLive = { aweme_id: '7301000000000000004', desc: '直播中', cell_room: { room_id: '9' }, author: { nickname: '主播' } }
export const awemeImages = { aweme_id: '7301000000000000005', desc: '图文', images: [{ url_list: ['x'] }], author: { nickname: '图文号' } }

export const douyinFeed = { status_code: 0, aweme_list: [awemeA, awemeB, awemeAd, awemeLive, awemeA /* 重复 */, null, {}] }
export const douyinSearch = {
  data: [
    { type: 1, aweme_info: awemeA },
    { type: 4, aweme_mix_info: { mix_items: [awemeB] } },
    { type: 999, something_else: true },
  ],
}
export const douyinDetail = { aweme_detail: awemeA }
export const douyinComments = {
  comments: [
    { cid: 'c1', text: '这个电容怎么选的？', digg_count: 5, reply_comment_total: 2, user: { nickname: '路人甲' } },
    { cid: 'c2', text: '修得真漂亮', digg_count: '120', user: { nickname: '路人乙' } },
    { cid: 'c3', text: '', digg_count: 999 }, // 空评论丢掉
    { cid: 'c4', text: '先赞后看', digg_count: 33, user: {} },
  ],
}

export const itemA = {
  id: '7400000000000000001',
  desc: 'DIY desk lamp repair with recycled capacitor #repair #diy',
  createTime: 1792800000,
  author: { id: '555', uniqueId: 'fixit_joe', nickname: 'Joe Fixes' },
  stats: { diggCount: 5400, commentCount: 120, shareCount: 30, playCount: 99000, collectCount: 200 },
  video: {
    cover: 'https://p16.example/cover-a.jpeg', duration: 38,
    subtitleInfos: [
      { LanguageCodeName: 'eng-US', Url: 'https://v16.example/sub/a.vtt', Format: 'webvtt', Source: 'ASR' },
      { LanguageCodeName: 'chi-CN', Url: '', Format: 'webvtt' }, // 没有地址的丢掉
    ],
  },
  textExtra: [{ hashtagName: 'repair' }, { hashtagName: 'diy' }],
  challenges: [{ title: 'repair' }],
  music: { title: 'original sound' },
}
export const itemB = {
  id: '7400000000000000002',
  desc: 'cat meets cat tree',
  createTime: '1792700000',
  author: 'cat_lady', // 脏数据：作者是用户名字符串
  stats: { diggCount: '77' },
  video: { duration: 9 },
}
export const itemAd = { id: '7400000000000000003', desc: 'sponsored', isAd: true, author: { uniqueId: 'brand' } }

export const tiktokFeed = { itemList: [itemA, itemB, itemAd, itemA, null, {}] }
export const tiktokSearchFull = { item_list: [itemA, itemB] }
export const tiktokSearchGeneral = { data: [{ type: 1, item: itemA }, { type: 2, user_list: [] }] }
export const tiktokDetail = { itemInfo: { itemStruct: itemA } }
export const tiktokComments = {
  comments: [
    { cid: 'c1', text: 'which capacitor?', digg_count: 12, reply_comment_total: 1, user: { nickname: 'Sam', unique_id: 'sam' } },
    { cid: 'c2', text: 'so clean', digg_count: 80, user: { unique_id: 'anon_9' } },
    { cid: 'c3', text: '' },
  ],
}
export const tiktokVideoHtml = `<!doctype html><html><head><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
  __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: itemA } } },
})}</script></head><body></body></html>`

export const vtt = `WEBVTT

NOTE this is a comment

1
00:00:00.000 --> 00:00:02.000
<c.colorE5E5E5>First, </c>desert the old lamp

2
00:00:02.000 --> 00:00:04.000
desert the old lamp

3
00:00:04.000 --> 00:00:06.000
then &amp; replace the&nbsp;capacitor
`
