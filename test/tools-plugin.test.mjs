import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, name, inject } from '../lib/tools.js'
import { TOOL_NAMES } from '../lib/tool-defs.mjs'

const API = Symbol.for('dsh-tiktok-viewer.api')

/** 假的 agent 作用域 ctx：收集注册的工具和 effect */
function fakeCtx({ services = {} } = {}) {
  const tools = new Map()
  const disposers = []
  const ctx = {
    tools: { register: (t) => { tools.set(t.name, t); return () => tools.delete(t.name) } },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    get: (n) => services[n],
  }
  return { ctx, tools, disposers }
}

test('插件声明：名字 / 依赖；工具名与规格一致', () => {
  assert.equal(name, 'tt-fish-tools')
  assert.deepEqual(inject, ['tools'])
  const { ctx, tools } = fakeCtx()
  apply(ctx)
  assert.deepEqual([...tools.keys()].sort(), [...TOOL_NAMES].sort())
})

test('卸载：注册的工具都会被注销', () => {
  const { ctx, tools, disposers } = fakeCtx()
  apply(ctx)
  assert.equal(tools.size, TOOL_NAMES.length)
  for (const d of disposers) d()
  assert.equal(tools.size, 0)
})

test('执行：转给宿主服务 ttFishApi，参数 / exec 原样交过去；结果是可序列化的纯 JSON', async () => {
  const calls = []
  const api = { invoke: async (n, args, exec) => { calls.push({ n, args, exec }); return { ok: true, when: new Date(0), nested: { a: [1, 2] } } } }
  const { ctx, tools } = fakeCtx({ services: { ttFishApi: api } })
  apply(ctx)
  const exec = { agent: { id: 'tt-fish' } }
  const out = await tools.get('tt_feed').execute({ n: 3 }, exec)
  assert.deepEqual(calls, [{ n: 'tt_feed', args: { n: 3 }, exec }])
  assert.deepEqual(out, { ok: true, when: '1970-01-01T00:00:00.000Z', nested: { a: [1, 2] } }, 'Date 被转成了字符串（工具输出必须是无损 JSON）')
})

test('服务取不到时退回 globalThis 上的那份；两边都没有 → HOST_MISSING（不抛错）', async () => {
  const { ctx, tools } = fakeCtx()
  apply(ctx)
  const t = tools.get('tt_status')
  assert.equal((await t.execute({}, {})).code, 'HOST_MISSING')
  globalThis[API] = { invoke: async () => ({ ok: true, via: 'global' }) }
  try {
    assert.deepEqual(await t.execute({}, {}), { ok: true, via: 'global' })
  } finally { delete globalThis[API] }
})

test('参数不合法：执行前就被拒，宿主一次都没被调用', async () => {
  let called = 0
  const { ctx, tools } = fakeCtx({ services: { ttFishApi: { invoke: async () => { called += 1; return { ok: true } } } } })
  apply(ctx)
  await assert.rejects(tools.get('tt_share').execute({ id: 'v' }, {}), /invalid arguments/)
  await assert.rejects(tools.get('fish_diary').execute({ kind: 'secret', text: 'x' }, {}), /must be one of/)
  await assert.rejects(tools.get('tt_search').execute({}, {}), /keyword: is required/)
  assert.equal(called, 0)
})

/* ───────── 图片附件：每一种降级都不能让工具失败 ───────── */

const FRAMES = [{ atSec: 1, mime: 'image/jpeg', data: Buffer.from('jpeg-bytes').toString('base64') }]
const execOf = (provider = 'p', model = 'm') => ({ agent: { session: { requestHeader: () => ({ config: { provider, model } }) } }, signal: undefined })
const videoApi = { invoke: async () => ({ ok: true, video: { id: 'v' }, images: FRAMES, frameCount: 1 }) }

function videoTool(services) {
  const { ctx, tools } = fakeCtx({ services: { ttFishApi: videoApi, ...services } })
  apply(ctx)
  return tools.get('tt_video')
}

test('看图：模型支持图片 → 存成附件引用，原始 base64 不进输出', async () => {
  let saved
  const t = videoTool({
    attachments: { saveImages: async (inputs) => { saved = inputs; return inputs.map((_, i) => ({ id: `att-${i}` })) } },
    llm: { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) },
  })
  const out = await t.execute({ id: 'valid-id-1' }, execOf())
  assert.deepEqual(out.images, [{ id: 'att-0' }])
  assert.equal(out.imageSkipReason, undefined)
  assert.equal(saved[0].mediaType, 'image/jpeg')
  assert.equal(Buffer.from(saved[0].data).toString(), 'jpeg-bytes')
  assert.ok(!JSON.stringify(out).includes(FRAMES[0].data))
  const blocks = t.output.render({}, out)
  assert.equal(blocks.at(-1).type, 'image')
})

test('看图降级：模型不支持图片 / 查不到模型能力 / 没有图片服务 / 存图失败 → 给出原因，工具照常成功', async () => {
  const cases = [
    [{ attachments: { saveImages: async () => [] }, llm: { resolveModelInfo: async () => ({ inputModalities: ['text'] }) } }, /不支持看图/],
    [{ attachments: { saveImages: async () => [] }, llm: { resolveModelInfo: async () => ({}) } }, /查不到模型/],
    [{ attachments: { saveImages: async () => [] }, llm: {} }, /查不到模型/],
    [{}, /图片服务不可用/],
    [{ attachments: { saveImages: async () => { throw new Error('磁盘满了') } }, llm: { resolveModelInfo: async () => ({ inputModalities: ['image'] }) } }, /存画面失败：磁盘满了/],
    [{ attachments: { saveImages: async () => [] }, llm: { resolveModelInfo: async () => { throw new Error('网络断了') } } }, /存画面失败：网络断了/],
  ]
  for (const [services, why] of cases) {
    const out = await videoTool(services).execute({ id: 'valid-id-1' }, execOf())
    assert.equal(out.ok, true)
    assert.deepEqual(out.images, [])
    assert.match(out.imageSkipReason, why)
  }
})

test('没有图 / 工具失败时不去碰图片服务', async () => {
  let touched = 0
  const services = { attachments: { get saveImages() { touched += 1; return async () => [] } }, llm: { resolveModelInfo: async () => ({ inputModalities: ['image'] }) } }
  const { ctx, tools } = fakeCtx({ services: { ttFishApi: { invoke: async () => ({ ok: true, video: {}, images: [] }) }, ...services } })
  apply(ctx)
  const out = await tools.get('tt_video').execute({ id: 'valid-id-1' }, execOf())
  assert.deepEqual(out.images, [])
  assert.equal(touched, 0)
  const failing = fakeCtx({ services: { ttFishApi: { invoke: async () => ({ ok: false, code: 'UNKNOWN_VIDEO' }) }, ...services } })
  apply(failing.ctx)
  assert.equal((await failing.tools.get('tt_video').execute({ id: 'valid-id-1' }, execOf())).code, 'UNKNOWN_VIDEO')
  assert.equal(touched, 0)
})
