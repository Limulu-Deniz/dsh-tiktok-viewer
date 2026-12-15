// 凭据单独放这里，不进配置文件。
//
// 机器人 webhook 地址里自带 key（企业微信 key= / 钉钉 access_token= / 飞书路径里的 token），
// 谁拿到这个地址谁就能冒充机器人往群里发消息——它是凭据，不是普通配置。所以：
//   · 放数据目录下的 secrets.json，文件权限 0600（只有当前用户能读）
//   · 只写不回显：设置页 / 状态接口只告诉你"存了没有、是哪个域名"，不把地址发回浏览器
//   · 配置文件（tt-fish.config.json）里永远没有它——配置文件会被人拷给别人排查问题
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { dataFile, configPath } from './paths.mjs'
import { readJson, writeJsonAtomic, ensureDir } from './fsx.mjs'

const file = () => dataFile('secrets.json')
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** { notify: { url, secret } }，字段缺失 / 类型不对都补成空串 */
export function readSecrets() {
  const raw = readJson(file(), {})
  const n = raw && typeof raw === 'object' && raw.notify && typeof raw.notify === 'object' ? raw.notify : {}
  return { notify: { url: str(n.url, 600), secret: str(n.secret, 200) } }
}

function writeSecureJson(target, value) {
  ensureDir(path.dirname(target))
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmp, target)
    try { fs.chmodSync(target, 0o600) } catch { /* Windows 没有 POSIX 权限位 */ }
  } finally {
    try { fs.rmSync(tmp, { force: true }) } catch { /* 已经 rename 走了 */ }
  }
}

/** 只改传了的字段（undefined = 保持原样；空串 = 清掉） */
export function writeSecrets(patch) {
  const cur = readSecrets()
  const n = patch?.notify || {}
  const next = {
    notify: {
      url: n.url === undefined ? cur.notify.url : str(n.url, 600),
      secret: n.secret === undefined ? cur.notify.secret : str(n.secret, 200),
    },
  }
  writeSecureJson(file(), next)
  return next
}

export const clearNotifySecrets = () => writeSecrets({ notify: { url: '', secret: '' } })

/** 给设置页看的：存了没有、是哪个域名（不含路径 / 查询串，那里面才是 key） */
export function notifySecretInfo() {
  const { url, secret } = readSecrets().notify
  let host = ''
  try { host = url ? new URL(url).hostname : '' } catch { /* 地址坏了：当没有 */ }
  return { urlSet: Boolean(url), urlHost: host, secretSet: Boolean(secret) }
}

/**
 * 老版本把 webhook 地址放在配置文件的 notify.url 里（明文、还会被状态接口发给浏览器）。
 * 启动时搬进 secrets.json，并把配置文件里的那一项删掉。幂等；secrets 里已经有地址就不覆盖。
 */
export function migrateLegacyNotifyUrl() {
  const raw = readJson(configPath(), null)
  const legacy = raw && typeof raw === 'object' && raw.notify && typeof raw.notify === 'object' ? str(raw.notify.url, 600) : ''
  if (!legacy) return { migrated: false }
  if (!readSecrets().notify.url) writeSecrets({ notify: { url: legacy } })
  const { url: _dropped, ...rest } = raw.notify
  writeJsonAtomic(configPath(), { ...raw, notify: rest })
  return { migrated: true }
}
