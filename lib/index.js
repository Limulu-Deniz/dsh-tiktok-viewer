// dsh-tiktok-viewer —— 宿主半端（跑在 DSH 进程里）
//
//   1. 拉起浏览器驱动子进程（driver/server.mjs），平台的页面操作全在那边
//   2. 提供 ttFishApi 服务：鱼专属预设里的工具插件（lib/tools.js）把工具调用转到这里执行
//   3. 生物钟：每分钟看一眼到点没，到点就往鱼的常驻会话里塞一个回合
//   4. 设置页用的 HTTP 接口 /dsh-tt/api/*（过 DSH 的信任栅栏）
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RpcClient } from './rpc.mjs'
import { createToolImpl } from './tool-impl.mjs'
import { createDelivery } from './delivery.mjs'
import { createScheduler } from './scheduler.mjs'
import { createRoutes } from './routes.mjs'
import { createTrafficGuard } from './traffic.mjs'
import { readConfig } from './config.mjs'
import { setDshHome, dataDir, dshHome } from './paths.mjs'
import { ensureDir, appendText } from './fsx.mjs'
import { dataFile } from './paths.mjs'
import { workDir } from './state.mjs'
import { migrateLegacyNotifyUrl } from './secrets.mjs'

export const name = 'tt-fish'
// sessionController：创建 / 唤醒鱼的会话；webServer：设置页接口；connection：信任栅栏。
// 缺任何一个（比如无界面的 headless profile）插件就停在 pending——缺服务就不启动，好过起来一半。
export const inject = ['sessionController', 'webServer', 'connection']

const API_SYMBOL = Symbol.for('dsh-tiktok-viewer.api')
const PREFIX = '/dsh-tt/api'
const TICK_MS = 60_000

export function apply(ctx) {
  // 用 DSH 自己告诉我们的家目录（比猜环境变量准）；不去改整个进程的 process.env
  try {
    const p = ctx.get?.('dshHomePath')
    const home = typeof p === 'function' ? p() : typeof p === 'string' ? p : ''
    if (home) setDshHome(String(home))
  } catch { /* 拿不到就用 $DSH_HOME / ~/.dsh */ }
  ensureDir(dataDir())

  const log = (msg) => {
    const line = `${new Date().toISOString()}  ${msg}\n`
    try { appendText(dataFile('host.log'), line) } catch { /* 日志写不进去不致命 */ }
    try { ctx.logger?.info?.(`[tt-fish] ${msg}`) } catch { /* 没有 logger 就算了 */ }
  }

  // 老版本把 webhook 地址（里面带 key）明文放在配置文件里：搬进 secrets.json
  try { if (migrateLegacyNotifyUrl().migrated) log('已把配置文件里的 webhook 地址搬进 secrets.json（权限 0600），配置文件里的那一项已删除') } catch (e) { log(`迁移 webhook 地址失败：${e?.message ?? e}`) }

  const pluginDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const rpc = new RpcClient({
    command: process.env.TT_FISH_NODE || process.execPath,
    args: [path.join(pluginDir, 'driver', 'server.mjs')],
    cwd: dataDir(),
    env: { DSH_HOME: dshHome(), ...(process.env.TT_FISH_HOME ? { TT_FISH_HOME: process.env.TT_FISH_HOME } : {}) },
    log,
  })
  const guard = createTrafficGuard({ settings: () => readConfig().risk })
  const impl = createToolImpl({ rpc, log })

  // 给工具插件用的服务；同时挂一份到 globalThis，工具插件取不到服务时兜底（插件加载顺序 / 热重载）
  const api = { invoke: impl.invoke }
  ctx.provide?.('ttFishApi', api)
  globalThis[API_SYMBOL] = api

  const delivery = createDelivery({
    controller: ctx.sessionController,
    sessionId: () => readConfig().session.id,
    cwd: workDir,
    log,
  })
  const scheduler = createScheduler({ delivery, pauseReason: () => guard.pauseReason(), log })
  const routes = createRoutes({ scheduler, rpc, guard, log })

  /* ── 信任栅栏：DSH 的 Web 端口在回环地址上，但浏览器里任何一个网页都能向回环发请求 ── */
  const rejected = (req, res) => {
    const conn = ctx.get('connection')
    if (!conn || typeof conn.requestRejection !== 'function') {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: '信任栅栏不可用，拒绝访问（fail-closed）' }))
      return true
    }
    try {
      const code = conn.requestRejection({ headers: req.headers })
      if (code === undefined || code === null || code === false) return false
      res.statusCode = typeof code === 'number' ? code : 403
    } catch {
      res.statusCode = 403
    }
    res.end()
    return true
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      const url = new URL(req.url, 'http://127.0.0.1')
      await routes.handle(req, res, url, url.pathname.slice(PREFIX.length) || '/')
    },
  }), 'tt-fish: /dsh-tt/api 路由')

  /* ── 生物钟 ── */
  const timer = setInterval(() => { scheduler.tick() }, TICK_MS)
  timer.unref?.()
  const boot = setTimeout(() => { scheduler.tick() }, 8_000)
  boot.unref?.()

  ctx.effect(() => () => {
    clearInterval(timer)
    clearTimeout(boot)
    scheduler.stop()
    rpc.stop()
    if (globalThis[API_SYMBOL] === api) delete globalThis[API_SYMBOL]
  }, 'tt-fish: 收摊')

  log(`已挂载（数据目录 ${dataDir()}）；总开关 ${readConfig().enabled ? '开' : '关'}`)
}
