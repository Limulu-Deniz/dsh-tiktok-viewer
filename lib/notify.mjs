// 把一句话送到使用者手里。后端：
//   none     不推送
//   dm       走平台私信（占写预算，由调用方传 sendDm 来发）
//   webhook  POST 一个 JSON 到使用者自己配的地址（飞书 / 钉钉 / 自建都行）
// 故意没有"执行任意命令"这一类后端：配置文件被改写时它就是一扇后门。
const WEBHOOK_TIMEOUT_MS = 10_000
const TEXT_MAX = 1000

export async function notifyOwner(cfg, text, { fetchImpl = globalThis.fetch, sendDm } = {}) {
  const body = String(text ?? '').trim().slice(0, TEXT_MAX)
  if (!body) return { ok: false, skipped: 'empty' }
  const { type, url } = cfg.notify
  if (type === 'none') return { ok: false, skipped: 'none', hint: '推送通道没有开启（设置 → 养鱼 → 消息推送）' }
  if (type === 'dm') {
    if (typeof sendDm !== 'function') return { ok: false, skipped: 'no-dm' }
    return sendDm(body)
  }
  if (type === 'webhook') {
    if (!/^https?:\/\//i.test(url)) return { ok: false, skipped: 'bad-url' }
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ text: body, source: 'dsh-tiktok-viewer', fish: cfg.persona.name, at: new Date().toISOString() }),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      })
      return res.ok ? { ok: true, via: 'webhook' } : { ok: false, via: 'webhook', error: `HTTP ${res.status}` }
    } catch (e) {
      return { ok: false, via: 'webhook', error: String(e?.message ?? e).slice(0, 200) }
    }
  }
  return { ok: false, skipped: 'unknown-type' }
}
