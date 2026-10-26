// 往鱼的常驻会话里塞一个回合。
//  · 会话用专属的智能体预设（tt-fish：只有 tt_* / fish_* 工具，没有 shell / 文件 / 联网）创建；
//  · 所有投递排成一条队（不会两个回合同时塞进去）；
//  · 进程启动后的第一次投递会多带一句"先读日记恢复记忆"——重启之后鱼不该失忆。
import { recoveryLine } from './prompt.mjs'

export const FISH_PRESET = 'tt-fish'

export class PresetMissing extends Error {
  constructor(message) {
    super(message)
    this.name = 'PresetMissing'
  }
}

export function createDelivery({ controller, sessionId, cwd, preset = FISH_PRESET, log = () => {} }) {
  let ready = false
  let booted = false
  let tail = Promise.resolve()

  async function ensure() {
    if (ready) return
    try {
      await controller.create({ sessionId: sessionId(), cwd: cwd(), agentPreset: preset })
    } catch (e) {
      const msg = String(e?.message ?? e)
      // 预设没注册：鱼会拿不到工具，也不该退回"默认预设"（那会给它整套 shell / 文件工具）——明确失败
      if (/preset/i.test(msg) && /(unknown|not found|no such|unregistered|invalid|不存在|未注册)/i.test(msg)) {
        throw new PresetMissing(`智能体预设 ${preset} 没有注册：请确认已经用 dsh plugin add 装好、并重启过 DSH（${msg}）`)
      }
      // 其它情况多半是"会话已经存在"：沿用它，真有问题 prompt 会报
      log(`创建 / 复用鱼的会话时报了：${msg}（沿用现有会话）`)
    }
    ready = true
  }

  return {
    send({ requestId, text }, signal) {
      const job = tail.then(async () => {
        signal?.throwIfAborted()
        await ensure()
        const body = booted ? text : `${recoveryLine}\n${text}`
        try {
          await controller.prompt({ requestId, sessionId: sessionId(), mode: 'queue', content: [{ type: 'text', text: body }] }, signal)
        } catch (e) {
          ready = false // 下次重新确认会话
          throw e
        }
        booted = true
      })
      tail = job.catch(() => {})
      return job
    },
    get ready() { return ready },
  }
}
