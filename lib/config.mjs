// 配置：一个文件承载所有"属于使用者"的东西，其余全是中性默认值。
//
// 默认值按"刚注册的小号"定——抖音 / TikTok 对自动化比多数站点更敏感，宁可慢、宁可少说。
// 设置页和手改文件都会经过 sanitizeConfig：范围钳制写在代码里，不靠使用者自觉。
import { configPath } from './paths.mjs'
import { readJson, writeJsonAtomic } from './fsx.mjs'
import { readCompanion } from './companion.mjs'
import { NOTIFY_TYPES } from './notify.mjs'

export const PLATFORMS = {
  douyin: { label: '抖音', home: 'https://www.douyin.com/', mentionBy: 'name' },
  tiktok: { label: 'TikTok', home: 'https://www.tiktok.com/', mentionBy: 'handle' },
}

export const DEFAULTS = {
  // 总开关：默认关。装完、登录、体检通过、填好主人之后，由使用者在设置里明确打开。
  // 否则没登录的鱼也会每晚醒来、白烧一次 token。
  enabled: false,
  platform: 'douyin',
  browser: {
    // chrome / msedge 走本机已装的浏览器；填了 executablePath 就用那一个
    channel: 'chrome',
    executablePath: '',
    // 默认有头：扫码登录必须看得见；无头也更容易被识别成自动化
    headless: false,
  },
  // 名字留空 = 不给它起名（提示词里就不写"你是「X」"）；想要个名字 / 性格，在设置里填、在 persona.md 里写
  persona: { name: '', ownerTitle: '你', selfClaim: '我' },
  // 使用者本人的账号：handle = 抖音号 / TikTok @用户名（不带 @）；name = 昵称（抖音 @ 人用昵称）
  // profileUrl（可选）= 他的主页链接。抖音按昵称找人不太可靠，直接给主页链接最准。
  owner: { handle: '', name: '', profileUrl: '' },
  // 鱼自己的账号（登录后由体检回填）
  self: { handle: '', name: '' },
  share: {
    enabled: true,
    // 试运行：走完全部判断和页面定位，但不真的发送。默认开——选择器没对线上站点验证过，
    // 先让使用者看几天日记、跑通体检，确认它挑得靠谱再点「真发」。
    dryRun: true,
    via: 'dm', // dm | comment
    minScore: 13, // 0–20，不到就是"今天没有值得发的"，这是合法结果
    dailyMax: 3,
    sameVideoDays: 7,
    silentAfterDays: 3, // 使用者连续这么多天没反应 → 开始少说
    silentStopDays: 7, // 再久就一条都不分享（日记照写）
  },
  // 推送：none | dm | wecom | feishu | dingtalk | webhook。机器人地址是凭据，不放在这里（见 secrets.mjs）；
  // prefix = 每条前面加的关键词（钉钉 / 飞书的机器人常设"关键词"安全校验，消息里没有它会被拒）
  notify: { type: 'none', prefix: '' },
  night: {
    windows: [{ start: '20:00', end: '24:00', wakes: 1 }],
    skipChance: 0.3, // 今天不想看，也是活物的权利
    minGapMin: 15,
    maxVideos: 5,
  },
  preferences: {
    like: ['AI 工具与插件', '猫咪', '手作与修理', '冷知识'],
    dislike: ['带货', '擦边', '标题党', '搬运'],
    keywords: [],
  },
  risk: {
    minGapMs: 2500, // 任意两次页面操作的最小间隔（跨进程）
    readHourly: 240,
    readDaily: 1200,
    writeHourly: 6,
    writeDaily: 12,
    writeGapSec: 180,
  },
  session: { id: 'tt-fish' },
  diary: { push: true },
  // DSH 里已经装了另一个「养鱼」插件（如 dsh-bili-whale）时：人设 / 口味 / 作息 / 日记推送沿用它的设置页里的那份。
  // 关掉就用本插件自己的（设置页里会多出这几组字段）。没装同伴的话这个开关什么也不影响。
  companion: { useShared: true },
}

export const LIMITS = {
  maxWindows: 4,
  maxWakesPerWindow: 4,
  maxWakesPerDay: 6,
  maxSharePerDay: 5,
  maxVideos: 10,
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)

export function mergeConfig(base, over) {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = isObj(v) && isObj(base?.[k]) ? mergeConfig(base[k], v) : v
  }
  return out
}

// 只认"真的是数字"的输入：Number(null) / Number('') / Number(true) 都会悄悄变成 0 或 1，
// 设置页传来空值就会被当成 0（比如把分享条数静默改成 0 = 关掉分享）。这类输入一律回到默认值。
const toNum = (v) => {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v.trim() !== '') return Number(v)
  return NaN
}
const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(toNum(v))
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
}
const clampNum = (v, lo, hi, dflt) => {
  const n = toNum(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
}
const str = (v, max, dflt = '') => (typeof v === 'string' ? v.trim().slice(0, max) : dflt)
const list = (v, dflt) =>
  Array.isArray(v)
    ? v.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, 30)
    : dflt
const oneOf = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt)
const HHMM = /^(\d{1,2}):(\d{2})$/
const validHHMM = (s) => {
  const m = HHMM.exec(String(s))
  if (!m) return false
  const h = Number(m[1]); const mi = Number(m[2])
  return mi <= 59 && (h < 24 || (h === 24 && mi === 0))
}
/** 抖音号 / TikTok 用户名：去掉 @ 和空白，只保留常见字符 */
export const cleanHandle = (v) => str(v, 64).replace(/^@+/, '').replace(/\s+/g, '')

/** 主页链接只接受平台自己的 https 域名：防止被填成别的网址、让驱动去开陌生页面 */
const PROFILE_HOSTS = { douyin: ['www.douyin.com', 'douyin.com'], tiktok: ['www.tiktok.com', 'tiktok.com'] }
export function cleanProfileUrl(v, platform) {
  const raw = str(v, 300)
  if (!raw) return ''
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && (PROFILE_HOSTS[platform] || []).includes(u.hostname) ? `${u.origin}${u.pathname}` : null
  } catch { return null }
}

/**
 * 把任意输入收成合法配置。返回 { config, warnings }：
 * 范围外的值被钳回，warnings 给设置页展示——不静默改，也不拒绝整份保存。
 */
export function sanitizeConfig(input) {
  const warnings = []
  const src = mergeConfig(DEFAULTS, isObj(input) ? input : {})
  const D = DEFAULTS

  const night = src.night || {}
  let windows = Array.isArray(night.windows) ? night.windows : D.night.windows
  windows = windows
    .filter((w) => isObj(w) && validHHMM(w.start) && validHHMM(w.end))
    .slice(0, LIMITS.maxWindows)
    .map((w) => ({ start: String(w.start), end: String(w.end), wakes: clampInt(w.wakes, 0, LIMITS.maxWakesPerWindow, 1) }))
  if (!windows.length) { windows = D.night.windows; warnings.push('作息窗口无效，已恢复默认') }
  let total = windows.reduce((n, w) => n + w.wakes, 0)
  if (total > LIMITS.maxWakesPerDay) {
    warnings.push(`每天醒来总次数 ${total} 超过上限 ${LIMITS.maxWakesPerDay}，已按顺序裁剪`)
    for (const w of windows) {
      const room = Math.max(0, LIMITS.maxWakesPerDay - windows.slice(0, windows.indexOf(w)).reduce((n, x) => n + x.wakes, 0))
      w.wakes = Math.min(w.wakes, room)
    }
    total = windows.reduce((n, w) => n + w.wakes, 0)
  }

  const share = src.share || {}
  const dailyMax = clampInt(share.dailyMax, 0, LIMITS.maxSharePerDay, D.share.dailyMax)
  if (dailyMax > 3) warnings.push('分享条数 > 3：看起来会像刷量，平台可能限流或封号')
  const stopDays = clampInt(share.silentStopDays, 2, 60, D.share.silentStopDays)
  const afterDays = Math.min(clampInt(share.silentAfterDays, 1, 59, D.share.silentAfterDays), stopDays - 1)

  const risk = src.risk || {}
  const notify = src.notify || {}
  // 注意：notify.url（老版本把 webhook 地址放在这里）一律丢掉——地址是凭据，只存 secrets.json
  const notifyType = oneOf(notify.type, NOTIFY_TYPES, 'none')

  const pref = src.preferences || {}
  const sess = src.session || {}
  const persona = src.persona || {}

  const platform = oneOf(src.platform, Object.keys(PLATFORMS), D.platform)
  let profileUrl = cleanProfileUrl(src.owner?.profileUrl, platform)
  if (profileUrl === null) {
    warnings.push(`主页链接必须是 ${PLATFORMS[platform].label} 官网的 https 链接，已清空`)
    profileUrl = ''
  }

  const config = {
    enabled: src.enabled === true,
    platform,
    browser: {
      channel: oneOf(src.browser?.channel, ['chrome', 'msedge', 'chromium'], D.browser.channel),
      executablePath: str(src.browser?.executablePath, 500),
      headless: src.browser?.headless === true,
    },
    persona: {
      name: str(persona.name, 40, D.persona.name),
      ownerTitle: str(persona.ownerTitle, 40, D.persona.ownerTitle),
      selfClaim: str(persona.selfClaim, 40, D.persona.selfClaim),
    },
    owner: { handle: cleanHandle(src.owner?.handle), name: str(src.owner?.name, 64), profileUrl },
    self: { handle: cleanHandle(src.self?.handle), name: str(src.self?.name, 64) },
    share: {
      enabled: share.enabled !== false,
      dryRun: share.dryRun !== false,
      via: oneOf(share.via, ['dm', 'comment'], D.share.via),
      minScore: clampInt(share.minScore, 0, 20, D.share.minScore),
      dailyMax,
      sameVideoDays: clampInt(share.sameVideoDays, 1, 90, D.share.sameVideoDays),
      silentAfterDays: afterDays,
      silentStopDays: stopDays,
    },
    notify: { type: notifyType, prefix: str(notify.prefix, 20) },
    night: {
      windows,
      skipChance: clampNum(night.skipChance, 0, 0.95, D.night.skipChance),
      minGapMin: clampInt(night.minGapMin, 5, 720, D.night.minGapMin),
      maxVideos: clampInt(night.maxVideos, 1, LIMITS.maxVideos, D.night.maxVideos),
    },
    preferences: {
      like: list(pref.like, D.preferences.like),
      dislike: list(pref.dislike, D.preferences.dislike),
      keywords: list(pref.keywords, D.preferences.keywords),
    },
    // 下限是保护：设置页 / 手改文件都不能把闸门关掉
    risk: {
      minGapMs: clampInt(risk.minGapMs, 1500, 60_000, D.risk.minGapMs),
      readHourly: clampInt(risk.readHourly, 10, 600, D.risk.readHourly),
      readDaily: clampInt(risk.readDaily, 50, 3000, D.risk.readDaily),
      writeHourly: clampInt(risk.writeHourly, 1, 20, D.risk.writeHourly),
      writeDaily: clampInt(risk.writeDaily, 1, 40, D.risk.writeDaily),
      writeGapSec: clampInt(risk.writeGapSec, 60, 3600, D.risk.writeGapSec),
    },
    session: {
      id: str(sess.id, 60, D.session.id).replace(/[^\w.-]/g, '-') || D.session.id,
    },
    diary: { push: src.diary?.push !== false },
    companion: { useShared: src.companion?.useShared !== false },
  }

  if (config.share.via === 'dm' && config.self.handle && config.self.handle === config.owner.handle) {
    warnings.push('鱼的账号和主人是同一个号：不能给自己发私信，分享会改走评论区 @，或只写日记')
  }
  return { config, warnings }
}

export function readConfig() {
  return sanitizeConfig(readJson(configPath(), {})).config
}

/**
 * 实际生效的配置 = 自己的配置 + 同伴「养鱼」里共用的那几组（人设 / 口味 / 作息 / 日记推送）。
 * 合并之后重新过一遍 sanitize：对方填的值同样要被夹在我们的范围里（比如醒来间隔的下限）。
 * 没有同伴 / 关了「沿用」/ 同伴的配置读不出来 → 原样返回自己的。
 */
export function effectiveConfig(cfg, companion = readCompanion()) {
  if (!companion.found || cfg.companion.useShared === false) return cfg
  const shared = companion.shared || {}
  if (!Object.keys(shared).length) return cfg
  return sanitizeConfig(mergeConfig(cfg, shared)).config
}

/** 运行时（生物钟 / 工具 / 提示词）读这个，不读 readConfig */
export const readEffectiveConfig = () => effectiveConfig(readConfig())

/** 写入前先 sanitize；返回落盘后的配置和 warnings */
export function writeConfig(next) {
  const { config, warnings } = sanitizeConfig(next)
  writeJsonAtomic(configPath(), config)
  return { config, warnings }
}

/** 实际生效的分享通道：同号不能私信；没填主人就没有收件人 */
export function effectiveShareChannel(cfg) {
  if (!cfg.share.enabled) return { via: 'none', reason: '分享总开关已关闭' }
  if (!cfg.owner.handle) return { via: 'none', reason: '还没填主人的账号，不知道发给谁' }
  const same = cfg.self.handle && cfg.self.handle === cfg.owner.handle
  if (cfg.share.via === 'dm') {
    if (same) return { via: 'none', reason: '鱼的账号就是主人本人，不能给自己发私信' }
    return { via: 'dm', reason: '' }
  }
  return { via: 'comment', reason: '' }
}

/** 评论里 @ 谁：抖音用昵称，TikTok 用用户名 */
export function mentionText(cfg) {
  const by = PLATFORMS[cfg.platform]?.mentionBy
  const who = by === 'name' ? (cfg.owner.name || cfg.owner.handle) : (cfg.owner.handle || cfg.owner.name)
  return who ? `@${who}` : ''
}
