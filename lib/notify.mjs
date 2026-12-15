// 把一句话送到使用者手里。后端：
//   none      不推送
//   dm        走平台私信（占写预算，由调用方传 sendDm 来发）
//   wecom     企业微信群机器人（官方 webhook，主动推送）
//   feishu    飞书 / Lark 群机器人（官方 webhook，主动推送）
//   dingtalk  钉钉群机器人（官方 webhook，主动推送）
//   webhook   POST 一个 JSON 到使用者自己配的地址（自建 / ntfy / Bark 之类）
//
// 为什么没有个人微信 / QQ：它们没有给个人用的官方"主动推送"接口。社区的微信方案多走腾讯 iLink 机器人，
// 据第三方文章它只能回复你先发来的消息；QQ 官方机器人对主动消息有额度限制；剩下的是逆向协议，有封号风险，
// 我们不碰。想在手机上收到，用上面三家的群机器人（手机装了对应 App 就会提醒）。详见 docs/CHANNELS.md。
//
// 安全约束：
//   · 地址是凭据（里面带 key），存在 secrets.json，不进配置、不回显（见 secrets.mjs）
//   · 三家预设只认它们官方的域名和路径，且必须 https——粘错了 / 被改了，key 也不会发到别的主机去
//   · 不跟随重定向（重定向会把带 key 的请求转到别处）
//   · 错误信息里不出现地址 / key
// 故意没有"执行任意命令"这一类后端：配置文件被改写时它就是一扇后门。
import crypto from 'node:crypto'
import { readSecrets } from './secrets.mjs'

const REQUEST_TIMEOUT_MS = 10_000
const TEXT_MAX = 1000

export const NOTIFY_TYPES = ['none', 'dm', 'wecom', 'feishu', 'dingtalk', 'webhook']
/** 需要一个机器人地址的那几种 */
export const PUSH_TYPES = ['wecom', 'feishu', 'dingtalk', 'webhook']

/** 预设：官方域名、路径、文字字节上限、加签方式 */
export const PRESETS = {
  wecom: { label: '企业微信群机器人', hosts: ['qyapi.weixin.qq.com'], path: '/cgi-bin/webhook/send', param: 'key', maxBytes: 2000, sign: null, example: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…' },
  feishu: { label: '飞书 / Lark 群机器人', hosts: ['open.feishu.cn', 'open.larksuite.com'], path: '/open-apis/bot/v2/hook/', param: null, maxBytes: 20_000, sign: 'feishu', example: 'https://open.feishu.cn/open-apis/bot/v2/hook/…' },
  dingtalk: { label: '钉钉群机器人', hosts: ['oapi.dingtalk.com'], path: '/robot/send', param: 'access_token', maxBytes: 4000, sign: 'dingtalk', example: 'https://oapi.dingtalk.com/robot/send?access_token=…' },
  webhook: { label: '自建 webhook', hosts: null, path: null, param: null, maxBytes: 20_000, sign: null, example: 'https://你的服务/收消息' },
}

/** 地址合不合这一种的要求。返回 { ok: true, url } 或 { ok: false, error } */
export function validateNotifyUrl(type, raw) {
  const preset = PRESETS[type]
  if (!preset) return { ok: false, error: '这种推送方式不需要地址' }
  let u
  try { u = new URL(String(raw ?? '').trim()) } catch { return { ok: false, error: '地址不是合法的 URL' } }
  if (u.username || u.password) return { ok: false, error: '地址里不能带用户名 / 密码' }
  if (!preset.hosts) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: '自建 webhook 只支持 http(s) 地址' }
    return { ok: true, url: u.toString() }
  }
  if (u.protocol !== 'https:') return { ok: false, error: `${preset.label}的地址必须是 https` }
  if (u.port) return { ok: false, error: `${preset.label}的地址不应该带端口` }
  if (!preset.hosts.includes(u.hostname.toLowerCase())) return { ok: false, error: `${preset.label}的地址域名应该是 ${preset.hosts.join(' 或 ')}（你填的是 ${u.hostname}）` }
  if (!u.pathname.startsWith(preset.path)) return { ok: false, error: `路径应该以 ${preset.path} 开头，例如 ${preset.example}` }
  if (preset.param && !u.searchParams.get(preset.param)) return { ok: false, error: `地址里缺少 ${preset.param}=…（把机器人的完整 Webhook 地址粘进来）` }
  if (!preset.param && u.pathname.length <= preset.path.length) return { ok: false, error: `地址里缺少机器人的 token，例如 ${preset.example}` }
  return { ok: true, url: u.toString() }
}

/** 按 UTF-8 字节数截断，不把一个汉字截成两半 */
export function clipBytes(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let out = ''
  let bytes = 0
  for (const ch of text) {
    const n = Buffer.byteLength(ch, 'utf8')
    if (bytes + n > maxBytes - 3) break // 给省略号留位置
    out += ch
    bytes += n
  }
  return `${out}…`
}

const b64 = (buf) => Buffer.from(buf).toString('base64')

/** 钉钉加签：sign = urlencode(base64(HmacSHA256(key=secret, "timestamp\nsecret")))，timestamp 是毫秒 */
export function dingtalkSign(secret, timestampMs) {
  return encodeURIComponent(b64(crypto.createHmac('sha256', secret).update(`${timestampMs}\n${secret}`).digest()))
}

/** 飞书加签：sign = base64(HmacSHA256(key="timestamp\nsecret", 空消息))，timestamp 是秒 */
export function feishuSign(secret, timestampSec) {
  return b64(crypto.createHmac('sha256', `${timestampSec}\n${secret}`).update('').digest())
}

/** 组一条请求：{ url, body } */
export function buildRequest(type, url, secret, text, { fish = '', nowMs = Date.now() } = {}) {
  if (type === 'wecom') return { url, body: { msgtype: 'text', text: { content: text } } }
  if (type === 'dingtalk') {
    const u = new URL(url)
    if (secret) { u.searchParams.set('timestamp', String(nowMs)); u.searchParams.set('sign', decodeURIComponent(dingtalkSign(secret, nowMs))) }
    return { url: u.toString(), body: { msgtype: 'text', text: { content: text } } }
  }
  if (type === 'feishu') {
    const body = { msg_type: 'text', content: { text } }
    if (secret) { const ts = Math.floor(nowMs / 1000); body.timestamp = String(ts); body.sign = feishuSign(secret, ts) }
    return { url, body }
  }
  return { url, body: { text, source: 'dsh-tiktok-viewer', fish, at: new Date(nowMs).toISOString() } }
}

/** 这三家返回 200 + JSON，成败在 JSON 里（errcode / code），只看 HTTP 状态会把"key 错了"当成功 */
function judge(type, status, bodyText) {
  if (type === 'webhook') return status >= 200 && status < 300 ? { ok: true } : { ok: false, error: `HTTP ${status}` }
  if (status < 200 || status >= 300) return { ok: false, error: `HTTP ${status}` }
  let j
  try { j = JSON.parse(bodyText) } catch { return { ok: false, error: '对方返回的不是 JSON（地址可能不对）' } }
  const code = type === 'feishu' ? (j.code ?? j.StatusCode) : j.errcode
  if (code === 0) return { ok: true }
  const msg = String(j.msg ?? j.errmsg ?? j.StatusMessage ?? '').slice(0, 120)
  return { ok: false, error: `${PRESETS[type].label}拒绝了：${type === 'feishu' ? 'code' : 'errcode'}=${code ?? '?'}${msg ? ` ${msg}` : ''}` }
}

/** 错误信息里不许出现地址 / key / 密钥 */
function scrub(message, secrets) {
  let m = String(message ?? '').replace(/https?:\/\/\S+/gi, '[地址]')
  for (const s of secrets) if (s && s.length >= 6) m = m.split(s).join('[已隐藏]')
  return m.slice(0, 200)
}

export async function notifyOwner(cfg, text, { fetchImpl = globalThis.fetch, sendDm, secrets, nowMs = Date.now() } = {}) {
  const body = String(text ?? '').trim().slice(0, TEXT_MAX)
  if (!body) return { ok: false, skipped: 'empty' }
  const { type, prefix } = cfg.notify
  if (type === 'none') return { ok: false, skipped: 'none', hint: '推送通道没有开启（设置 → 养鱼 → 日记与推送）' }
  if (type === 'dm') {
    if (typeof sendDm !== 'function') return { ok: false, skipped: 'no-dm' }
    return sendDm(body)
  }
  if (!PRESETS[type]) return { ok: false, skipped: 'unknown-type' }

  const saved = secrets ?? readSecrets().notify
  if (!saved.url) return { ok: false, skipped: 'no-url', hint: `还没填${PRESETS[type].label}的地址（设置 → 养鱼 → 日记与推送）` }
  const checked = validateNotifyUrl(type, saved.url)
  if (!checked.ok) return { ok: false, skipped: 'bad-url', hint: checked.error }

  const preset = PRESETS[type]
  const content = clipBytes(prefix ? `${prefix} ${body}` : body, preset.maxBytes)
  const req = buildRequest(type, checked.url, saved.secret, content, { fish: cfg.persona.name, nowMs })
  try {
    const res = await fetchImpl(req.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(req.body),
      redirect: 'manual', // 重定向会把带 key 的请求转到别处：不跟，当失败
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const verdict = judge(type, res.status, type === 'webhook' ? '' : await res.text().catch(() => ''))
    return verdict.ok ? { ok: true, via: type } : { ok: false, via: type, error: scrub(verdict.error, [saved.url, saved.secret]) }
  } catch (e) {
    return { ok: false, via: type, error: scrub(e?.message ?? e, [saved.url, saved.secret]) }
  }
}

/** 设置页「发测试消息」：不占每天 3 次的额度，文字固定，只用来确认这条通道通了 */
export function notifyTest(cfg, deps = {}) {
  const who = cfg.persona.name || '养鱼'
  return notifyOwner(cfg, `【测试】${who} 的推送通道通了。这条是你在设置页点「发测试消息」发的，不是它的日记。`, deps)
}
