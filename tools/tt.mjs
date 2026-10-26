#!/usr/bin/env node
// 命令行：登录 / 体检 / 请求保护状态。装完先跑 `node tools/tt.mjs selftest`。
//
// 注意：它和 DSH 里的驱动用的是同一个浏览器 profile，两边不能同时开浏览器。
// 提示"profile 正被占用"时，等驱动空闲（5 分钟自动关浏览器）或先在设置页关掉登录窗口。
import { createRuntime } from '../driver/runtime.mjs'
import { dataDir, configPath } from '../lib/paths.mjs'
import { overridesFile } from '../driver/runtime.mjs'

const HELP = `用法: node tools/tt.mjs <命令>

  login            打开浏览器窗口，在里面扫码登录（登录态只存在本机浏览器 profile 里）
  whoami           看当前登录没登录
  selftest         体检：逐条核对平台假设（登录 / 推荐流 / 详情 / 评论 / 抽帧 / 评论入口 / 私信入口）
  traffic          看请求保护层状态（预算 / 是否暂停 / 待核查的写操作）
  traffic resume   人工处理完验证码 / 登录后恢复
  traffic resolve <opId> <confirmed|not-sent>
                   把"结果不确定"的写操作人工核实后定案
  paths            配置、数据、覆盖文件在哪

私信 / 评论在「试运行」下只走到输入框就停（默认开）；体检里的入口检查永远是试运行，不会发任何东西。`

const out = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2))
const mark = (ok) => (ok ? '✓' : '✗')

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || ['help', '-h', '--help'].includes(cmd)) return out(HELP)
  if (cmd === 'paths') {
    return out(`配置文件   ${configPath()}\n数据目录   ${dataDir()}\n覆盖文件   ${overridesFile()}（可选：覆盖选择器 / 接口匹配）`)
  }

  const rt = createRuntime({ log: (m) => console.error(`[tt] ${m}`) })
  try {
    if (cmd === 'traffic') {
      if (rest[0] === 'resume') { await rt.methods.trafficResume(); return out('已恢复。') }
      if (rest[0] === 'resolve') {
        await rt.methods.trafficResolve({ opId: rest[1], outcome: rest[2] })
        return out('已核对。')
      }
      return out(rt.guard.status())
    }

    if (cmd === 'whoami') {
      const r = await rt.ops.whoami()
      out(r.ok ? `${r.label}：${r.loggedIn ? '已登录 ✓' : `还没登录 ✗\n${r.hint}`}` : `✗ ${r.error}`)
      process.exitCode = r.ok && r.loggedIn ? 0 : 1
      return
    }

    if (cmd === 'login') {
      const opened = await rt.ops.openLogin()
      if (!opened.ok) { out(`✗ ${opened.error}`); process.exitCode = 1; return }
      out(`${opened.hint}\n等你扫码（最多 5 分钟）…`)
      const deadline = Date.now() + 5 * 60_000
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000))
        const w = await rt.ops.whoami()
        if (w.ok && w.loggedIn) {
          await rt.ops.closeBrowser()
          return out('登录成功 ✓（登录态已保存在本机浏览器 profile 里）')
        }
      }
      out('等得太久了，没检测到登录。重新运行 login 再试。')
      process.exitCode = 1
      return
    }

    if (cmd === 'selftest') {
      const r = await rt.methods.selftest()
      if (r.checks) {
        for (const c of r.checks) out(`  ${mark(c.ok)} ${c.name}${c.detail ? `  —— ${c.detail}` : ''}`)
        out(r.ok ? '\n全部通过 ✓' : '\n有检查没通过 ✗ —— 哪一条对不上就改 platform-overrides.json 里对应的选择器 / 接口（见 paths）')
      } else {
        out(`✗ ${r.code}：${r.error}`)
      }
      process.exitCode = r.ok ? 0 : 1
      return
    }

    out(`未知命令：${cmd}\n\n${HELP}`)
    process.exitCode = 2
  } finally {
    await rt.browser.close()
  }
}

main().catch((e) => { console.error(`✗ ${e?.message ?? e}`); process.exit(1) })
