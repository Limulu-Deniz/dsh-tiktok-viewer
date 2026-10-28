// 生物钟：每分钟看一眼"到点没"，到点就往鱼的会话里塞一个回合。
//
// 规矩：
//  · 总开关（enabled）关着、STOP 文件在、上一趟还没歇够，都不叫醒；
//  · 计划（含随机结果）落盘，重启后继续；投递失败不消耗计划，下一分钟重试；
//  · 回调里绝不让异常外冒——未捕获异常会杀掉整个 DSH 宿主。
import { readEffectiveConfig } from './config.mjs'
import { makePlan, completePlan, historyOf } from './planner.mjs'
import { loadPlan, savePlan, loadFish, saveFish, readEffectivePersona, isStopped } from './state.mjs'
import { loadLedger, sharesToday, firstShareAt } from './ledger.mjs'
import { silenceBand, gain } from './fish.mjs'
import { wakePrompt, skipPrompt, pausedPrompt } from './prompt.mjs'

const COOLDOWN_MS = 8 * 60_000 // 它一轮通常 3–6 分钟

export function createScheduler({ readCfg = readEffectiveConfig, delivery, pauseReason = () => null, now = Date.now, random = Math.random, log = () => {}, cooldownMs = COOLDOWN_MS }) {
  let waking = false
  let stopped = false
  let busyUntil = 0
  let lastError = ''
  let lastWake = null
  const lifecycle = new AbortController()

  function buildPrompt(cfg, plan) {
    const personaText = readEffectivePersona(cfg)
    const ledger = loadLedger()
    const fish = loadFish()
    const sil = silenceBand(fish, cfg.share, firstShareAt(ledger), now())
    const ctx = { plan, sil, used: sharesToday(ledger, now()).length, personaText }
    if (plan.action === 'skip') return skipPrompt(cfg, ctx)
    const paused = pauseReason()
    return paused ? pausedPrompt(cfg, ctx, paused) : wakePrompt(cfg, ctx)
  }

  async function deliver(cfg, plan, tag) {
    await delivery.send({ requestId: `tt-fish-${tag}-${now()}`, text: buildPrompt(cfg, plan) }, lifecycle.signal)
    busyUntil = now() + cooldownMs
    lastWake = { at: new Date(now()).toISOString(), action: plan.action, window: plan.window }
    lastError = ''
  }

  async function tick() {
    if (stopped || waking) return
    const cfg = readCfg()
    if (!cfg.enabled || isStopped() || now() < busyUntil) return
    waking = true
    try {
      // 作息变了（设置页里改的，或同伴「养鱼」那边改的）：丢掉还没执行的旧计划重排，保留已醒过的历史
      const sig = JSON.stringify(cfg.night)
      let saved = loadPlan()
      if (saved.plan?.sig && saved.plan.sig !== sig) saved = historyOf(saved, now())
      const state = makePlan(cfg.night, saved, now(), random)
      if (state.plan && !state.plan.sig) state.plan = { ...state.plan, sig }
      savePlan(state)
      const plan = state.plan
      if (!plan || now() < plan.atMs) return
      await deliver(cfg, plan, plan.action)
      savePlan(completePlan(state, now())) // 投递成功才占名额
      saveFish(gain(loadFish(), plan.action === 'skip' ? 'skip' : 'wake', now()))
      log(`已叫醒：${plan.action} ${plan.atText}（${plan.withinWindow}）`)
    } catch (e) {
      lastError = String(e?.message ?? e).slice(0, 300)
      log(`唤醒失败，下一轮重试：${lastError}`)
    } finally {
      waking = false
    }
  }

  /** 手动"现在就去游一圈"：不占生物钟的名额，其它闸门（总开关 / STOP / 歇一歇）照样算 */
  async function wakeNow() {
    const cfg = readCfg()
    if (!cfg.enabled) return { ok: false, error: '总开关还没打开（设置 → 养鱼 → 开启）' }
    if (isStopped()) return { ok: false, error: '数据目录里有 STOP 文件，已紧急停手；删掉它才能继续' }
    if (waking || now() < busyUntil) return { ok: false, error: '它刚出去过 / 正在忙，歇一会儿再来' }
    waking = true
    try {
      const at = new Date(now())
      const plan = { action: 'wake', atText: `${at.toLocaleString('sv-SE').slice(0, 16)}（手动）`, window: '手动', withinWindow: '', maxVideos: cfg.night.maxVideos }
      await deliver(cfg, plan, 'manual')
      saveFish(gain(loadFish(), 'wake', now()))
      return { ok: true }
    } catch (e) {
      lastError = String(e?.message ?? e).slice(0, 300)
      return { ok: false, error: lastError }
    } finally {
      waking = false
    }
  }

  return {
    tick: () => tick().catch((e) => log(`tick 出错（已兜住）：${e?.stack ?? e}`)),
    wakeNow,
    /** 改了作息：丢掉还没执行的计划，保留已醒过的历史 */
    invalidate() { savePlan(historyOf(loadPlan(), now())) },
    stop() { stopped = true; lifecycle.abort() },
    status() {
      const cfg = readCfg()
      const plan = loadPlan().plan
      return {
        enabled: cfg.enabled,
        stopped: isStopped(),
        busy: waking || now() < busyUntil,
        next: plan ? { at: plan.atText, action: plan.action, window: plan.withinWindow } : null,
        lastWake,
        lastError: lastError || null,
      }
    },
  }
}
