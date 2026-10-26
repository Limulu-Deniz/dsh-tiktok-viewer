// 请求保护层：所有对平台的页面操作都要先过这里。
//
// 为什么存在：长时间、高频、规律的操作是账号被风控的头号原因。这一层把"克制"变成代码——
// 模型再想多看几条、使用者手滑把数字调大，都越不过这些下限。
//
//  · 读 / 写各有每小时、每天的预算；写之间还有冷却
//  · 任意两次操作之间有最小间隔，跨进程排队（浏览器驱动和体检可能同时存在）
//  · 撞到限流 → 暂停 5 / 10 / 20 / 30 分钟（连续命中才加长）
//  · 撞到登录 / 验证码 → 进入"需要人工处理"，只有使用者点「恢复」才继续；插件不尝试绕过验证
//  · 写操作发出后结果不确定（点了发送但没看到成功）→ 标记 unknown，禁止自动重发
//
// 状态在 traffic-state.json，跨进程共享，靠一个带 pid 的锁文件串行修改。
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { dataDir } from './paths.mjs'
import { ensureDir, readJsonStrict, writeJsonAtomic, dayOf } from './fsx.mjs'

const HOUR = 3_600_000
const DAY = 86_400_000

export class TrafficError extends Error {
  constructor(message, extra = {}) {
    super(message)
    this.name = 'TrafficError'
    this.code = 'TT_TRAFFIC_PAUSED'
    Object.assign(this, extra)
  }
}

export function createTrafficGuard({ dir = dataDir(), settings, now = Date.now, sleep = delay } = {}) {
  if (typeof settings !== 'function') throw new Error('createTrafficGuard 需要 settings()：返回 risk 配置')
  const stateFile = path.join(dir, 'traffic-state.json')
  const lockFile = `${stateFile}.lock`
  const read = () => readJsonStrict(stateFile, {})
  const write = (s) => writeJsonAtomic(stateFile, s)

  const lockIsStale = () => {
    try {
      let pid
      try { pid = JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid } catch { /* 没写完的锁 */ }
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' }
      }
      return Date.now() - fs.statSync(lockFile).mtimeMs > 10_000
    } catch { return false }
  }

  /** 串行改状态。fn 抛错就不落盘（计数只在成功预约后才增加）。 */
  async function locked(fn) {
    ensureDir(dir)
    const deadline = Date.now() + 10_000
    let fd
    while (fd === undefined) {
      try {
        fd = fs.openSync(lockFile, 'wx')
        fs.writeSync(fd, JSON.stringify({ pid: process.pid }))
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        if (lockIsStale()) { try { fs.unlinkSync(lockFile) } catch { /* 别人先清了 */ } continue }
        if (Date.now() >= deadline) throw new TrafficError('请求保护锁繁忙，本次停止；请稍后再试')
        await delay(25)
      }
    }
    try {
      const s = read()
      const result = fn(s)
      write(s)
      return result
    } finally {
      fs.closeSync(fd)
      try { fs.unlinkSync(lockFile) } catch { /* 已经没了 */ }
    }
  }

  function rollover(s, t) {
    const day = dayOf(t)
    if (s.day !== day) Object.assign(s, { day, readDay: 0, writeDay: 0 })
    if (!s.hourAt || t - s.hourAt >= HOUR) Object.assign(s, { hourAt: t, readHour: 0, writeHour: 0 })
    s.ops ??= {}
    for (const [k, o] of Object.entries(s.ops)) {
      if (o.status === 'confirmed' && t - o.at > DAY) delete s.ops[k]
    }
  }

  function assertOpen(s, t) {
    if (s.manual) {
      throw new TrafficError(`需要人工处理（${s.manual.reason}）：处理好之后在设置页点「恢复」`, { manual: true })
    }
    if (Number(s.until || 0) > t) {
      throw new TrafficError(`请求已暂停到 ${new Date(s.until).toLocaleTimeString('zh-CN')}（${s.reason || '平台限制'}）`, { until: s.until })
    }
  }

  /**
   * 预约一次操作。拿到就可以动手（已按最小间隔排好队）；拿不到抛 TrafficError。
   * kind = read | write；写操作传 opId（同一件事的稳定标识）用于防重复发送。
   * waitWriteMs：写冷却中最多愿意等多久（0 = 不等直接报错）。
   */
  async function acquire({ kind = 'read', opId = null, waitWriteMs = 0 } = {}) {
    const deadline = now() + Math.min(180_000, Math.max(0, waitWriteMs))
    let slot
    for (;;) {
      try {
        slot = await locked((s) => {
          const t = now()
          const cfg = settings()
          rollover(s, t)
          assertOpen(s, t)
          if (kind === 'write') {
            if (opId && s.ops[opId]) {
              throw new TrafficError(`相同的操作已提交或结果待核查（${s.ops[opId].status}），禁止重复发送；操作 ID：${opId}`, { duplicate: true })
            }
            const gap = cfg.writeGapSec * 1000
            if (s.lastWrite && t - s.lastWrite < gap) {
              throw new TrafficError('写操作冷却中，请稍后再发', { cooldownMs: s.lastWrite + gap - t })
            }
            if ((s.writeHour ?? 0) >= cfg.writeHourly || (s.writeDay ?? 0) >= cfg.writeDaily) {
              throw new TrafficError('已达到本地写操作预算（每小时 / 每天），本次不发送')
            }
          } else if ((s.readHour ?? 0) >= cfg.readHourly || (s.readDay ?? 0) >= cfg.readDaily) {
            throw new TrafficError('已达到本地读取预算（每小时 / 每天），请等预算窗口恢复')
          }
          const at = Math.max(t, Number(s.nextAt ?? 0))
          if (at - t > 30_000) throw new TrafficError('请求队列已满，本次停止')
          s.nextAt = at + cfg.minGapMs
          if (kind === 'write') {
            s.writeHour = (s.writeHour ?? 0) + 1
            s.writeDay = (s.writeDay ?? 0) + 1
            s.lastWrite = t
            if (opId) s.ops[opId] = { at: t, status: 'pending' }
          } else {
            s.readHour = (s.readHour ?? 0) + 1
            s.readDay = (s.readDay ?? 0) + 1
          }
          return at
        })
        break
      } catch (e) {
        if (!e.cooldownMs || !waitWriteMs || now() + e.cooldownMs > deadline) throw e
        await sleep(e.cooldownMs)
      }
    }
    await sleep(Math.max(0, slot - now()))
    return { kind, opId }
  }

  /**
   * 操作结束后汇报结果。
   *  write:  'confirmed'（确认发出去了）| 'not-sent'（确定没发）| 'unknown'（点了发送但没确认）
   *  signal: 'risk'（平台说操作频繁 / 限流）| 'manual'（要登录 / 验证码 / 滑块）| 不传
   */
  async function settle({ kind = 'read', opId = null, write: w, signal = null, detail = '' } = {}) {
    await locked((s) => {
      const t = now()
      rollover(s, t)
      if (signal === 'risk') {
        s.streak = Math.min(8, (s.streak ?? 0) + 1)
        s.until = Math.max(Number(s.until ?? 0), t + Math.min(30 * 60_000, 5 * 60_000 * 2 ** (s.streak - 1)))
        s.reason = detail || '平台提示操作频繁'
        s.riskAt = t
      } else if (signal === 'manual') {
        s.manual = { at: t, reason: detail || '需要登录或验证' }
      } else if (s.streak && t >= Number(s.until ?? 0) && t - Number(s.riskAt ?? 0) > 30 * 60_000) {
        s.streak = 0 // 风平浪静超过半小时，下次再撞从头算
      }
      if (kind === 'write' && opId && s.ops[opId]) {
        if (w === 'not-sent') delete s.ops[opId]
        else s.ops[opId].status = w === 'confirmed' ? 'confirmed' : 'unknown'
      }
      s.last = { at: t, kind, signal, detail: String(detail).slice(0, 200) }
    })
  }

  return {
    acquire,
    settle,
    /** 当前能不能动：返回原因字符串，能动返回 null（不加锁，给界面和快速判断用） */
    pauseReason() {
      try { assertOpen(read(), now()); return null } catch (e) { return e.message }
    },
    /** 人工处理完（登录好了 / 验证码过了）后恢复。保留 streak：下次再撞会更久 */
    async resume() {
      await locked((s) => { delete s.manual; s.until = 0 })
    },
    /** 把"结果不确定"的写操作人工核实后定案 */
    async resolve(opId, outcome) {
      await locked((s) => {
        if (!s.ops?.[opId]) throw new TrafficError('找不到这个操作 ID')
        if (outcome === 'not-sent') delete s.ops[opId]
        else if (outcome === 'confirmed') s.ops[opId].status = 'confirmed'
        else throw new TrafficError('outcome 必须是 confirmed 或 not-sent')
      })
    },
    status() {
      const s = read()
      const t = now()
      const cfg = settings()
      const fresh = s.day === dayOf(t)
      const hourFresh = s.hourAt && t - s.hourAt < HOUR
      return {
        paused: Boolean(s.manual) || Number(s.until ?? 0) > t,
        manual: s.manual ?? null,
        until: Number(s.until ?? 0) > t ? s.until : null,
        reason: s.reason ?? null,
        streak: s.streak ?? 0,
        read: { hour: hourFresh ? s.readHour ?? 0 : 0, day: fresh ? s.readDay ?? 0 : 0, hourMax: cfg.readHourly, dayMax: cfg.readDaily },
        write: { hour: hourFresh ? s.writeHour ?? 0 : 0, day: fresh ? s.writeDay ?? 0 : 0, hourMax: cfg.writeHourly, dayMax: cfg.writeDaily },
        unknownOps: Object.entries(s.ops ?? {}).filter(([, o]) => o.status === 'unknown' || o.status === 'pending').map(([id, o]) => ({ id, ...o })),
        last: s.last ?? null,
      }
    },
  }
}
