// 浏览器生命周期：一个持久化 profile（登录态就存在里面），按需启动、空闲自动关闭。
//
// 用使用者本机已装的 Chrome / Edge（channel），不下载浏览器；登录由使用者自己在窗口里扫码，
// 插件从头到尾不碰账号密码，也不读 cookie 的值（只看 sessionid 有没有）。
import { ensureDir } from '../lib/fsx.mjs'

const IDLE_CLOSE_MS = 5 * 60_000

export class BrowserError extends Error {
  constructor(message, code = 'BROWSER') {
    super(message)
    this.name = 'BrowserError'
    this.code = code
  }
}

export async function loadPlaywright() {
  for (const name of ['playwright-core', 'playwright']) {
    try { return await import(name) } catch { /* 试下一个 */ }
  }
  throw new BrowserError('找不到 playwright-core：请在插件目录里运行 `npm install`（用 github: 方式安装时 dsh 会自动装）', 'NO_PLAYWRIGHT')
}

const isBusyProfile = (msg) => /ProcessSingleton|profile (is )?already in use|SingletonLock|user data directory is already in use/i.test(msg)
const isMissingBrowser = (msg) => /Executable doesn't exist|executable.*not found|Chromium distribution|is not installed|ENOENT/i.test(msg)

/**
 * channel 优先级：配置里的 → msedge → chrome。第一个能起来的就用；
 * 全都不行就把试过的都列出来，别让使用者猜。
 */
export function launchPlan(cfg) {
  if (cfg.executablePath) return [{ label: cfg.executablePath, opts: { executablePath: cfg.executablePath } }]
  const order = cfg.channel === 'chromium' ? ['chromium'] : [cfg.channel, 'msedge', 'chrome']
  return [...new Set(order)].map((c) => (c === 'chromium' ? { label: 'chromium', opts: {} } : { label: c, opts: { channel: c } }))
}

export function createBrowser({ profileDir, browserCfg, locale = 'zh-CN', loadPw = loadPlaywright, log = () => {}, idleMs = IDLE_CLOSE_MS } = {}) {
  // browserCfg 可以是对象，也可以是函数（每次现取——设置页改了就立刻生效，不用重启驱动）
  const cfgNow = () => (typeof browserCfg === 'function' ? browserCfg() : browserCfg)
  const localeNow = () => (typeof locale === 'function' ? locale() : locale)
  let context = null
  let launchedHeadless = null // 启动时请求的模式；用它判断要不要重启，而不是"实际有没有头"
  let idleTimer = null

  const touch = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => { close().catch(() => {}) }, idleMs)
    idleTimer.unref?.()
  }

  async function launch(headless) {
    const pw = await loadPw()
    ensureDir(profileDir)
    const tried = []
    for (const step of launchPlan(cfgNow())) {
      try {
        const ctx = await pw.chromium.launchPersistentContext(profileDir, {
          ...step.opts,
          headless,
          viewport: { width: 1100, height: 900 },
          locale: localeNow(),
          args: ['--mute-audio'], // 视频自动播放别出声
        })
        log(`浏览器已启动（${step.label}，${headless ? '无头' : '有头'}）`)
        return ctx
      } catch (e) {
        const msg = String(e?.message ?? e)
        if (isBusyProfile(msg)) throw new BrowserError('浏览器 profile 正被另一个进程使用：先关掉登录窗口 / 另一个体检再试', 'PROFILE_BUSY')
        tried.push(`${step.label}：${msg.split('\n')[0].slice(0, 120)}`)
        if (!isMissingBrowser(msg)) break // 不是"没装"，换个 channel 也没用
      }
    }
    throw new BrowserError(`启动不了浏览器。试过：\n${tried.join('\n')}\n→ 装一个 Chrome / Edge，或在设置里填浏览器路径`, 'LAUNCH_FAILED')
  }

  async function ensure({ headed = false } = {}) {
    const wantHeadless = Boolean(cfgNow().headless) && !headed
    if (context && launchedHeadless === wantHeadless) { touch(); return { context, page: await pageOf(context) } }
    if (context) await close()
    context = await launch(wantHeadless)
    launchedHeadless = wantHeadless
    context.on('close', () => { context = null; clearTimeout(idleTimer) })
    touch()
    return { context, page: await pageOf(context) }
  }

  async function pageOf(ctx) {
    return ctx.pages()[0] || ctx.newPage()
  }

  async function close() {
    clearTimeout(idleTimer)
    const ctx = context
    context = null
    if (ctx) await ctx.close().catch(() => {})
  }

  return {
    ensure,
    close,
    get running() { return Boolean(context) },
    cookies: async () => (context ? context.cookies() : []),
  }
}
