// 把配置、保护层、浏览器、操作组装成一套运行时。驱动进程（server.mjs）和命令行（tools/tt.mjs）共用它。
//
// 这一层还负责两条"收件人 / 试运行"的硬规矩——不信任调用方：
//  · 私信和评论 @ 的对象一律从配置里取，调用方传来的任何收件人都被忽略；
//  · 配置里 share.dryRun 开着时，真发被强制降级为试运行。
import { readConfig, mentionText } from '../lib/config.mjs'
import { createTrafficGuard } from '../lib/traffic.mjs'
import { browserProfileDir, dataFile } from '../lib/paths.mjs'
import { readJson } from '../lib/fsx.mjs'
import { createBrowser } from './browser.mjs'
import { createOps } from './ops.mjs'
import { getPlatform } from './platforms/index.mjs'

export const overridesFile = () => dataFile('platform-overrides.json')

export function createRuntime({ log = () => {}, ops: opsOver = {} } = {}) {
  const getCfg = readConfig
  const getOverrides = () => readJson(overridesFile(), {})
  const guard = createTrafficGuard({ settings: () => getCfg().risk })
  const browser = createBrowser({
    profileDir: browserProfileDir(),
    browserCfg: () => getCfg().browser,
    locale: () => getPlatform(getCfg().platform).adapter.locale,
    log,
  })
  const ops = createOps({ getCfg, guard, browser, getOverrides, log, ...opsOver })

  /** 主人：从配置取，调用方没有说话的余地 */
  const ownerTarget = () => {
    const { owner } = getCfg()
    return { handle: owner.handle, name: owner.name, profileUrl: owner.profileUrl }
  }
  /** 试运行开着时，真发降级为试运行 */
  const effectiveDryRun = (requested) => getCfg().share.dryRun || requested !== false

  const methods = {
    ...ops,
    // 覆盖：对象由配置决定，不信任参数里的 target / mention
    sendDm: (p = {}) => ops.sendDm({ text: p.text, opId: p.opId, dryRun: effectiveDryRun(p.dryRun), target: ownerTarget() }),
    postComment: (p = {}) => ops.postComment({
      id: p.id, handle: p.handle, text: p.text, opId: p.opId,
      mention: mentionText(getCfg()), dryRun: effectiveDryRun(p.dryRun), target: ownerTarget(),
    }),
    selftest: () => ops.selftest({ target: ownerTarget() }),
    trafficStatus: async () => ({ ok: true, ...guard.status() }),
    trafficResume: async () => { await guard.resume(); return { ok: true } },
    trafficResolve: async ({ opId, outcome } = {}) => { await guard.resolve(String(opId), outcome); return { ok: true } },
  }
  return { getCfg, guard, browser, ops, methods, ownerTarget }
}
