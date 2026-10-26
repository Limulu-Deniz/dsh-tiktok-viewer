// 驱动层的小工具：节奏、找元素、读页面自己收到的 XHR、拟人的滚动和打字。
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const clamp = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
}

/** 给等待时间加 ±spread 的抖动：规律的间隔本身就是机器的特征 */
export const jitter = (ms, spread = 0.3, rnd = Math.random) => Math.max(0, Math.round(ms * (1 - spread + rnd() * spread * 2)))

/**
 * 在一串候选选择器里找第一个"看得见"的元素。动态页面元素出现得晚，所以在 timeout 内反复找。
 * 返回 { locator, selector } 或 null。
 */
export async function firstVisible(page, candidates, { timeout = 3000, step = 200 } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    for (const selector of candidates) {
      try {
        const locator = page.locator(selector).first()
        if (await locator.isVisible()) return { locator, selector }
      } catch { /* 选择器写法不被支持：跳过这个候选 */ }
    }
    if (Date.now() >= deadline) return null
    await sleep(step)
  }
}

/**
 * 监听页面自己收到的、URL 匹配的 JSON 响应并解析。
 * 要在导航之前挂上，否则会错过首屏那一批。
 */
export function collect(page, matcher, parse) {
  const items = []
  let responses = 0
  const handler = async (res) => {
    if (!matcher.test(res.url())) return
    try {
      const parsed = parse(await res.json())
      responses += 1
      if (Array.isArray(parsed)) items.push(...parsed)
      else if (parsed) items.push(parsed)
    } catch { /* 不是 JSON，或者页面已经跳走了 */ }
  }
  page.on('response', handler)
  return {
    items: () => items,
    responses: () => responses,
    /** 等到至少收到 min 条（或 timeout），返回目前的全部 */
    async waitFor(min, timeoutMs) {
      const deadline = Date.now() + timeoutMs
      while (items.length < min && Date.now() < deadline) await sleep(150)
      return items
    },
    stop: () => page.off('response', handler),
  }
}

/** 像人一样往下翻一屏：鼠标放到视口中间，滚轮滚一段不固定的距离 */
export async function humanScroll(page, rnd = Math.random) {
  const vp = page.viewportSize() || { width: 1100, height: 900 }
  await page.mouse.move(vp.width / 2 + Math.round(rnd() * 40 - 20), vp.height / 2 + Math.round(rnd() * 40 - 20))
  await page.mouse.wheel(0, Math.round(vp.height * (0.7 + rnd() * 0.4)))
}

/**
 * 逐字敲：每个字之间的间隔不固定。
 * 换行用 Shift+Enter——聊天框里 Enter 就是"发送"，敲 \n 会把一条消息拆成两条提前发出去。
 */
export async function humanType(page, text, rnd = Math.random, pace = 1) {
  for (const ch of String(text)) {
    if (ch === '\n') await page.keyboard.press('Shift+Enter')
    else await page.keyboard.type(ch, { delay: 0 })
    await sleep(jitter(70 * pace, 0.6, rnd))
  }
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 一段界面文字（建议列表项 / 用户卡片）是不是"那个人"。
 * 昵称重名、前缀相同在平台上非常常见（"小明" vs "小明的朋友"），"文字里包含"会把东西发给陌生人，所以：
 *   · handle（抖音号 / 用户名）必须作为独立的一段出现（前后不是字母数字下划线点），或者
 *   · 有一行与昵称完全相等（建议列表常常只显示昵称，不显示抖音号）
 * 命中的数量由调用方检查：不唯一（比如两个人同昵称）就拒绝，宁可不发也不发错人。
 */
export function matchesPerson(text, { handle = '', name = '' } = {}) {
  const t = String(text ?? '')
  const h = String(handle).replace(/^@/, '').trim()
  if (h && new RegExp(`(^|[^\\w.])@?${escapeRe(h)}($|[^\\w.])`, 'i').test(t)) return true
  const n = String(name).replace(/^@/, '').trim()
  if (n) {
    const lines = t.split(/[\n·|]+/).map((x) => x.replace(/^@/, '').trim()).filter(Boolean)
    return lines.includes(n)
  }
  return false
}

/**
 * 字幕地址来自平台返回的 JSON，我们的进程会去请求它。只放行 https + 公网主机名：
 * 拒绝 http、localhost、内网 / 回环 / 链路本地地址和一切 IP 字面量（CDN 用的是主机名）。
 */
export function isPublicHttpsUrl(raw) {
  let u
  try { u = new URL(String(raw)) } catch { return false }
  if (u.protocol !== 'https:') return false
  const h = u.hostname.toLowerCase()
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false
  if (h.startsWith('[') || /^\d+(\.\d+){3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h) || /^\d+$/.test(h)) return false
  return h.includes('.')
}
