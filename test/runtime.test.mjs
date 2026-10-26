// 运行时的两条硬规矩：收件人只来自配置、试运行开着就绝不真发。
// 真 Chromium + 仿真站点；调用方（宿主 / 模型）传什么都不能改变发给谁。
import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createRuntime } from '../driver/runtime.mjs'
import { writeConfig } from '../lib/config.mjs'
import { useTmpHome } from './helpers.mjs'
import { installMockSite, loginCookie, newState, findChrome, OWNER, DECOY } from './mock-site.mjs'

const CHROME = findChrome()
const maybe = CHROME ? test : test.skip
const T = { timeout: 90_000 }

async function boot(t, { share = {}, platform = 'douyin' } = {}) {
  const home = useTmpHome(t, { manual: true })
  writeConfig({
    platform,
    browser: { channel: 'chromium', executablePath: CHROME, headless: true },
    owner: { handle: OWNER.handle, name: OWNER.name, profileUrl: platform === 'douyin' ? `https://www.douyin.com/user/${OWNER.secUid}` : '' },
    self: { handle: 'fish1' },
    share,
  })
  const state = newState()
  const rt = createRuntime({ ops: { pace: 0.02, patience: 0.2, rnd: () => 0.5 } })
  t.after(async () => {
    await Promise.race([rt.browser.close().catch(() => {}), delay(10_000)])
    home.dispose()
  })
  const { context } = await rt.browser.ensure()
  await installMockSite(context, platform, state)
  await context.addCookies([loginCookie(platform)])
  return { rt, state }
}

const visited = (state, needle) => state.requests.some((r) => r.includes(needle))

maybe('试运行（默认开）：调用方要求真发也只走到输入框，一个字都不发', T, async (t) => {
  const { rt, state } = await boot(t) // share.dryRun 缺省 = true
  const r = await rt.methods.sendDm({ text: '你好', opId: 'o1', dryRun: false })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.dryRun, true, '被强制降级为试运行')
  assert.equal(state.dmAttempts.length, 0)
  assert.equal(rt.guard.status().write.day, 0)
})

maybe('试运行（默认开）：评论也一样，不发布', T, async (t) => {
  const { rt, state } = await boot(t)
  const r = await rt.methods.postComment({ id: '7301000000000000001', text: '这个思路很巧，用的是回收电容', opId: 'c1', dryRun: false })
  assert.equal(r.dryRun, true)
  assert.equal(state.comments.length, 0)
})

maybe('收件人只来自配置：调用方传的 target / 主页链接 / 昵称一律被忽略', T, async (t) => {
  const { rt, state } = await boot(t, { share: { dryRun: false } })
  const r = await rt.methods.sendDm({
    text: '这个思路很巧', opId: 'o2', dryRun: false,
    target: { profileUrl: `https://www.douyin.com/user/${DECOY.secUid}`, handle: DECOY.handle, name: DECOY.name }, // 想把它发给陌生人
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.sent, true)
  assert.equal(state.dms.length, 1)
  assert.ok(visited(state, `/user/${OWNER.secUid}`), '去的是配置里的主人')
  assert.ok(!visited(state, `/user/${DECOY.secUid}`), '没去调用方指的陌生人')
})

maybe('评论 @ 的人也只来自配置：调用方传的 mention 被忽略', T, async (t) => {
  const { rt, state } = await boot(t, { share: { dryRun: false } })
  const r = await rt.methods.postComment({
    id: '7301000000000000001', text: '这个思路很巧，用的是回收电容', opId: 'c2', dryRun: false,
    mention: `@${DECOY.name}`, target: { handle: DECOY.handle, name: DECOY.name },
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(state.comments[0].mentions, ['owner1'], '@ 的是配置里的主人')
  assert.match(state.comments[0].text, /^@小明\s/, '正文以 @主人 开头（提及后的空格可能是不间断空格）')
})

maybe('试运行关掉后，dryRun:true（体检 / 预演）依然不会发', T, async (t) => {
  const { rt, state } = await boot(t, { share: { dryRun: false } })
  const r = await rt.methods.sendDm({ text: '你好', opId: 'o3', dryRun: true })
  assert.equal(r.dryRun, true)
  assert.equal(state.dmAttempts.length, 0)
})

maybe('selftest 走配置里的主人，不需要调用方传任何东西', T, async (t) => {
  const { rt } = await boot(t)
  const r = await rt.methods.selftest()
  assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)))
})

maybe('保护层方法：状态 / 恢复 / 核对 都走得通；核对不存在的操作报错', T, async (t) => {
  const { rt } = await boot(t)
  assert.equal((await rt.methods.trafficStatus()).paused, false)
  assert.equal((await rt.methods.trafficResume()).ok, true)
  await assert.rejects(rt.methods.trafficResolve({ opId: 'nope', outcome: 'confirmed' }), /找不到/)
})
