#!/usr/bin/env node
// 浏览器驱动进程：一行一个 JSON 的 stdio RPC。
//   → {"id":1,"method":"feed","params":{"n":8}}
//   ← {"id":1,"result":{...}}   或   {"id":1,"error":{"message":"..."}}
// stdout 只放协议行；日志一律走 stderr（Playwright 之类的库偶尔会往 stdout 打字，这里统一改道）。
import readline from 'node:readline'
import { createRuntime } from './runtime.mjs'
import { appendText } from '../lib/fsx.mjs'
import { dataFile } from '../lib/paths.mjs'

const realWrite = process.stdout.write.bind(process.stdout)
console.log = (...a) => console.error(...a)

const log = (msg) => {
  const line = `${new Date().toISOString()}  ${msg}\n`
  try { appendText(dataFile('driver.log'), line) } catch { /* 写不进日志不致命 */ }
  process.stderr.write(line)
}

const rt = createRuntime({ log })
const methods = {
  ping: async () => ({ ok: true, pid: process.pid, node: process.version }),
  ...rt.methods,
}

const send = (obj) => realWrite(`${JSON.stringify(obj)}\n`)

async function handle(line) {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const { id, method, params } = msg
  const fn = Object.hasOwn(methods, method) ? methods[method] : null
  if (!fn) return send({ id, error: { message: `未知方法：${method}` } })
  try {
    send({ id, result: await fn(params ?? {}) })
  } catch (e) {
    log(`${method} 抛出：${e?.stack ?? e}`)
    send({ id, error: { message: String(e?.message ?? e).split('\n')[0].slice(0, 300) } })
  }
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => { handle(line).catch((e) => log(`处理消息出错：${e?.message ?? e}`)) })

let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  await Promise.race([rt.browser.close(), new Promise((r) => setTimeout(r, 5000))])
  process.exit(0)
}
rl.on('close', shutdown) // 宿主断开 = 收摊，别留一个孤儿浏览器
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('uncaughtException', (e) => { log(`未捕获异常：${e?.stack ?? e}`); shutdown() })
process.on('unhandledRejection', (e) => { log(`未处理的拒绝：${e?.stack ?? e}`) })

log(`驱动已就绪（pid ${process.pid}）`)
