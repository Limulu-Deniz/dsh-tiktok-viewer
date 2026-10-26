// 宿主这一侧：拉起驱动进程，用一行一个 JSON 的 stdio RPC 跟它说话。
// 驱动崩了 / 被杀了：挂起的请求立刻失败（不是干等超时），下一次调用会重新拉起。
import { spawn } from 'node:child_process'

export class RpcError extends Error {
  constructor(message, code = 'RPC') {
    super(message)
    this.name = 'RpcError'
    this.code = code
  }
}

export class RpcClient {
  /**
   * command / args：怎么起驱动。桌面版 DSH 跑在 Electron 里，process.execPath 是 Electron 主程序，
   * 必须带 ELECTRON_RUN_AS_NODE=1 才会当 node 用——否则它会"再开一个应用"然后 0 退出。
   */
  constructor({ command = process.execPath, args = [], cwd, env = {}, log = () => {} } = {}) {
    this.cfg = { command, args, cwd, env, log }
    this.proc = null
    this.buf = ''
    this.nextId = 1
    this.pending = new Map()
    this.stderr = ''
    this.starting = null
  }

  get running() { return Boolean(this.proc) }

  start() {
    if (this.proc) return
    const { command, args, cwd, env, log } = this.cfg
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.proc = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => this.#onData(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (c) => { this.stderr = (this.stderr + c).slice(-4000) })
    child.on('error', (e) => log(`驱动进程启动失败：${e?.message ?? e}`))
    child.on('exit', (code, signal) => {
      log(`驱动进程退出（code=${code} signal=${signal ?? ''}）`)
      const tail = this.stderr.trim().split('\n').slice(-2).join(' | ').slice(0, 300)
      for (const [, p] of this.pending) p.reject(new RpcError(`驱动进程退出了（code=${code}）${tail ? `：${tail}` : ''}`, 'DRIVER_EXIT'))
      this.pending.clear()
      if (this.proc === child) this.proc = null
    })
  }

  stop() {
    const p = this.proc
    this.proc = null
    try { p?.stdin.end() } catch { /* 已经没了 */ }
    setTimeout(() => { try { p?.kill() } catch { /* 已经没了 */ } }, 3000).unref?.()
  }

  /** 调一个方法；超时 / 进程退出都会 reject */
  call(method, params = {}, { timeoutMs = 120_000, signal } = {}) {
    this.start()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new RpcError(`${method} 已取消`, 'ABORTED'))
      const done = () => { clearTimeout(timer); this.pending.delete(id); signal?.removeEventListener?.('abort', onAbort) }
      const onAbort = () => { done(); reject(new RpcError(`${method} 已取消`, 'ABORTED')) }
      const timer = setTimeout(() => { done(); reject(new RpcError(`${method} 超时（${timeoutMs}ms）`, 'TIMEOUT')) }, timeoutMs)
      this.pending.set(id, { resolve: (v) => { done(); resolve(v) }, reject: (e) => { done(); reject(e) } })
      signal?.addEventListener?.('abort', onAbort, { once: true })
      try {
        this.proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
      } catch (e) {
        done()
        reject(new RpcError(`写入驱动失败：${e?.message ?? e}`, 'WRITE'))
      }
    })
  }

  #onData(chunk) {
    this.buf += chunk
    let idx
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim()
      this.buf = this.buf.slice(idx + 1)
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue } // 非协议行忽略
      const p = this.pending.get(msg.id)
      if (!p) continue
      if (msg.error) p.reject(new RpcError(String(msg.error.message ?? '驱动报错'), 'DRIVER'))
      else p.resolve(msg.result)
    }
  }
}
