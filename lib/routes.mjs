// 设置页用的 HTTP 接口（挂在 /dsh-tt/api/ 下）。
// 和 DSH 解耦：依赖都注入进来，所以能直接起个 http 服务器单测。信任栅栏由 index.js 在外面套。
import fs from 'node:fs'
import { readConfig, writeConfig, mergeConfig, effectiveConfig, effectiveShareChannel, mentionText, PLATFORMS } from './config.mjs'
import { readCompanion } from './companion.mjs'
import { PRESETS, PUSH_TYPES, notifyTest, validateNotifyUrl } from './notify.mjs'
import { writeSecrets, clearNotifySecrets, notifySecretInfo, readSecrets } from './secrets.mjs'
import { dataDir, configPath } from './paths.mjs'
import { loadLedger } from './ledger.mjs'
import { sharesToday, firstShareAt } from './ledger.mjs'
import { loadFish, readPersona, writePersona, PERSONA_MAX, stopFile, isStopped } from './state.mjs'
import { view } from './fish.mjs'
import { readDiary } from './diary.mjs'
import { applyReaction } from './react.mjs'
import { ensureDir, readText } from './fsx.mjs'
import { dataFile } from './paths.mjs'
import { applyOverrides, platformIds } from '../driver/platforms/index.mjs'
import { getPlatform } from '../driver/platforms/index.mjs'

const OVERRIDES_MAX = 20_000
const BODY_MAX = 128 * 1024
const overridesFile = () => dataFile('platform-overrides.json')

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > BODY_MAX) { reject(Object.assign(new Error('请求体太大'), { status: 413 })); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 })) }
    })
    req.on('error', reject)
  })
}

export function createRoutes({ scheduler, rpc, guard, now = Date.now, log = () => {}, fetchImpl = globalThis.fetch }) {
  const rpcCall = async (method, params = {}, timeoutMs = 60_000) => {
    try { return await rpc.call(method, params, { timeoutMs }) } catch (e) { return { ok: false, code: `DRIVER_${e?.code ?? 'ERROR'}`, error: String(e?.message ?? e).slice(0, 300) } }
  }

  /** 同伴「养鱼」的共用情况：设置页拿它决定"并进去还是自己开一页"以及显示"沿用了谁的什么" */
  function companionView(cfg, companion) {
    if (!companion.found) return { found: false }
    const eff = effectiveConfig(cfg, companion)
    const active = cfg.companion.useShared
    return {
      found: true,
      id: companion.id,
      label: companion.label,
      file: companion.file,
      active,
      // 实际在用的值（沿用时是同伴那边的，没沿用时是自己的）
      shared: {
        persona: eff.persona,
        like: eff.preferences.like,
        dislike: eff.preferences.dislike,
        night: eff.night,
        diaryPush: eff.diary.push,
        personaChars: active && companion.personaText.trim() ? Math.min(companion.personaText.length, PERSONA_MAX) : readPersona().length,
      },
    }
  }

  /** 推送通道的状态：存了没有、是哪个域名、跟当前选的类型对不对得上——绝不把地址本身发给浏览器 */
  function notifyView(cfg) {
    const info = notifySecretInfo()
    const saved = readSecrets().notify.url
    return {
      ...info,
      urlOk: Boolean(saved) && validateNotifyUrl(cfg.notify.type, saved).ok,
      presets: Object.fromEntries(PUSH_TYPES.map((id) => [id, { label: PRESETS[id].label, example: PRESETS[id].example, hosts: PRESETS[id].hosts, signs: PRESETS[id].sign !== null }])),
    }
  }

  function state() {
    const cfg = readConfig()
    const companion = readCompanion()
    const ledger = loadLedger()
    const fish = loadFish()
    return {
      ok: true,
      config: cfg,
      companion: companionView(cfg, companion),
      notify: notifyView(cfg),
      channel: effectiveShareChannel(cfg),
      mention: mentionText(cfg),
      platforms: Object.fromEntries(Object.entries(PLATFORMS).map(([k, v]) => [k, v.label])),
      fish: view(fish, cfg.share, firstShareAt(ledger), now()),
      scheduler: scheduler.status(),
      traffic: guard.status(),
      catches: [...ledger.catches].reverse().slice(0, 40),
      shares: { today: sharesToday(ledger, now()).length, total: ledger.shares.length },
      persona: { chars: readPersona().length, max: PERSONA_MAX },
      paths: { data: dataDir(), config: configPath(), overrides: overridesFile() },
      driver: { running: rpc.running },
    }
  }

  let lastTestAt = 0

  const routes = {
    'GET /state': async () => state(),

    'POST /config': async (body) => {
      const before = readConfig()
      const { config, warnings } = writeConfig(mergeConfig(before, body && typeof body === 'object' ? body : {}))
      if (JSON.stringify(before.night) !== JSON.stringify(config.night)) scheduler.invalidate()
      // 换了平台 / 浏览器设置：关掉旧浏览器，下次按新设置重新起
      if (before.platform !== config.platform || JSON.stringify(before.browser) !== JSON.stringify(config.browser)) {
        if (rpc.running) rpcCall('closeBrowser', {}, 10_000).catch(() => {})
      }
      return { ok: true, config, warnings }
    },

    // 机器人地址（凭据）：只写不回显。type 缺省按当前配置里选的那种校验
    'POST /notify/url': async (body) => {
      const type = typeof body?.type === 'string' ? body.type : readConfig().notify.type
      if (!PUSH_TYPES.includes(type)) return { ok: false, error: '先在「推送方式」里选一种需要地址的（企业微信 / 飞书 / 钉钉 / 自建 webhook）' }
      const checked = validateNotifyUrl(type, body?.url)
      if (!checked.ok) return { ok: false, error: checked.error }
      const secret = body?.secret === undefined ? undefined : String(body.secret)
      if (secret && !PRESETS[type].sign) return { ok: false, error: `${PRESETS[type].label}不需要加签密钥` }
      writeSecrets({ notify: { url: checked.url, ...(secret === undefined ? {} : { secret }) } })
      return { ok: true, ...notifySecretInfo() }
    },
    'POST /notify/clear': async () => { clearNotifySecrets(); return { ok: true, ...notifySecretInfo() } },
    // 发一条固定的测试消息：确认这条通道真的通了。不占每天 3 次的额度，但 5 秒内不重复发
    'POST /notify/test': async () => {
      const t = now()
      if (t - lastTestAt < 5000) return { ok: false, error: '刚发过，过几秒再试' }
      lastTestAt = t
      const r = await notifyTest(readConfig(), { fetchImpl })
      if (r.ok) return { ok: true, via: r.via }
      return { ok: false, error: r.error || r.hint || (r.skipped === 'none' ? '推送方式还是「不推送」' : '没发出去') }
    },

    'POST /login/open': async () => rpcCall('openLogin', {}, 90_000),
    'GET /login/status': async () => rpcCall('whoami', {}, 60_000),
    'POST /login/close': async () => rpcCall('closeBrowser', {}, 15_000),
    'POST /selftest': async () => rpcCall('selftest', {}, 300_000),
    'POST /wake': async () => scheduler.wakeNow(),

    'POST /traffic/resume': async () => { await guard.resume(); return { ok: true } },
    'POST /traffic/resolve': async (body) => {
      try { await guard.resolve(String(body?.opId ?? ''), body?.outcome); return { ok: true } } catch (e) { return { ok: false, error: e.message } }
    },

    // 使用者在鱼获列表里点 👍 / 👎
    'POST /feedback': async (body) => {
      if (!['like', 'dislike'].includes(body?.kind)) return { ok: false, error: 'kind 只能是 like / dislike' }
      return applyReaction({ kind: body.kind, videoId: String(body?.id ?? ''), now: now() })
    },

    'GET /diary': async (_b, url) => {
      const kind = url.searchParams.get('kind') === 'private' ? 'private' : 'owner'
      return { ok: true, kind, text: readDiary(kind, 8000) }
    },

    'GET /persona': async () => ({ ok: true, text: readPersona(), max: PERSONA_MAX }),
    'POST /persona': async (body) => {
      const text = String(body?.text ?? '')
      if (text.length > PERSONA_MAX) return { ok: false, error: `人设最多 ${PERSONA_MAX} 字（注入时只取前 3000 字，把最重要的写前面）` }
      return { ok: true, chars: writePersona(text) }
    },

    'GET /overrides': async () => {
      const text = readText(overridesFile(), '') || '{}'
      return { ok: true, text, path: overridesFile() }
    },
    'POST /overrides': async (body) => {
      const text = String(body?.text ?? '').trim() || '{}'
      if (text.length > OVERRIDES_MAX) return { ok: false, error: '覆盖文件太大' }
      let parsed
      try { parsed = JSON.parse(text) } catch (e) { return { ok: false, error: `不是合法 JSON：${e.message}` } }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: '最外层必须是对象，例如 {"douyin": {"selectors": {...}}}' }
      const warnings = []
      for (const id of platformIds()) if (parsed[id] !== undefined) applyOverrides(getPlatform(id).adapter, parsed[id], warnings)
      for (const k of Object.keys(parsed)) if (!platformIds().includes(k)) warnings.push(`未知的平台：${k}`)
      ensureDir(dataDir())
      fs.writeFileSync(overridesFile(), `${JSON.stringify(parsed, null, 2)}\n`)
      return { ok: true, warnings }
    },

    // 紧急停手：放 / 删数据目录里的 STOP 文件
    'POST /stop': async (body) => {
      ensureDir(dataDir())
      if (body?.stopped === false) fs.rmSync(stopFile(), { force: true })
      else fs.writeFileSync(stopFile(), `${new Date(now()).toISOString()}\n`)
      return { ok: true, stopped: isStopped() }
    },
  }

  /** 处理一个请求。路径已经去掉了 /dsh-tt/api 前缀。 */
  async function handle(req, res, url, sub) {
    const key = `${req.method} ${sub}`
    const fn = Object.hasOwn(routes, key) ? routes[key] : null
    if (!fn) return send(res, Object.keys(routes).some((k) => k.endsWith(` ${sub}`)) ? 405 : 404, { ok: false, error: '没有这个接口' })
    try {
      const body = req.method === 'POST' ? await readBody(req) : {}
      send(res, 200, await fn(body, url))
    } catch (e) {
      if (!e.status) log(`接口 ${key} 出错：${e?.stack ?? e}`)
      send(res, e.status ?? 500, { ok: false, error: String(e?.message ?? e).slice(0, 300) })
    }
  }

  return { handle, state }
}
