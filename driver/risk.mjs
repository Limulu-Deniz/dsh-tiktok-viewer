// 风险检测：每次导航 / 操作之后看一眼页面，撞到验证码、滑块、限流提示就立刻停手。
// 插件不尝试绕过这些——停手 + 告诉使用者，是唯一不会让账号状况更糟的做法。
const BODY_SAMPLE = 6000

/**
 * 返回 { signal, detail }。
 *   signal = 'manual'：需要人（验证码 / 滑块 / 被要求登录），在使用者处理之前不再继续
 *   signal = 'risk'  ：平台提示操作频繁，退避一会儿再来
 *   signal = null    ：看起来正常
 */
export async function detectRisk(page, adapter) {
  const url = page.url()
  if (/\/(login|passport)\b|\/verify\b/i.test(url)) return { signal: 'manual', detail: `被带到了登录 / 验证页面（${new URL(url).pathname}）` }

  for (const sel of adapter.risk.captchaSelectors) {
    try {
      if (await page.locator(sel).first().isVisible()) return { signal: 'manual', detail: '页面出现了验证码 / 滑块' }
    } catch { /* 选择器不被支持就跳过 */ }
  }

  let text = ''
  try { text = await page.evaluate((n) => (document.body?.innerText || '').slice(0, n), BODY_SAMPLE) } catch { /* 页面正在跳转 */ }
  if (adapter.risk.captchaText.test(text)) return { signal: 'manual', detail: '页面提示需要完成安全验证' }
  if (adapter.risk.rateText.test(text)) return { signal: 'risk', detail: '页面提示操作太频繁 / 稍后再试' }
  return { signal: null, detail: '' }
}

/** 撞到风险信号时抛出，ops 层据此收尾并返回结构化结果 */
export class RiskStop extends Error {
  constructor(signal, detail) {
    super(detail || (signal === 'manual' ? '需要人工处理' : '平台提示操作频繁'))
    this.name = 'RiskStop'
    this.signal = signal
  }
}
