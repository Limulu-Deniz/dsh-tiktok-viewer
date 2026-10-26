import test from 'node:test'
import assert from 'node:assert/strict'
import { TOOL_SPECS, TOOL_NAMES, toJsonSchema, validateArgs, buildTool, renderWithImages } from '../lib/tool-defs.mjs'
import { createToolImpl } from '../lib/tool-impl.mjs'
import { wakePrompt, skipPrompt, pausedPrompt, silenceLines } from '../lib/prompt.mjs'
import { sanitizeConfig } from '../lib/config.mjs'

/* ───────── 规格 → JSON Schema / 校验 ───────── */

test('JSON Schema：必填进 required，没有必填就不出现 required 键；规格里的 required 不泄露进属性', () => {
  const s = toJsonSchema({ id: { type: 'string', required: true, description: 'x' }, n: { type: 'integer' } })
  assert.deepEqual(s, { type: 'object', properties: { id: { type: 'string', description: 'x' }, n: { type: 'integer' } }, required: ['id'] })
  assert.deepEqual(toJsonSchema({ n: { type: 'integer' } }), { type: 'object', properties: { n: { type: 'integer' } } })
  assert.deepEqual(toJsonSchema({}), { type: 'object', properties: {} })
})

test('校验：缺必填 / 类型不对 / 不在枚举里 → 违规；未声明的参数放行', () => {
  const p = { id: { type: 'string', required: true }, n: { type: 'integer' }, k: { type: 'string', enum: ['a', 'b'] }, f: { type: 'boolean' }, x: { type: 'number' } }
  assert.deepEqual(validateArgs(p, { id: 'v' }), [])
  assert.deepEqual(validateArgs(p, { id: 'v', extra: 1 }), [], '开放的对象根')
  assert.match(validateArgs(p, {})[0], /id: is required/)
  assert.match(validateArgs(p, { id: 5 })[0], /id: expected string/)
  assert.match(validateArgs(p, { id: 'v', n: 1.5 })[0], /n: expected integer/)
  assert.match(validateArgs(p, { id: 'v', n: '3' })[0], /n: expected integer/, '字符串数字不算整数')
  assert.match(validateArgs(p, { id: 'v', k: 'c' })[0], /must be one of a, b/)
  assert.match(validateArgs(p, { id: 'v', f: 'true' })[0], /expected boolean/)
  assert.match(validateArgs(p, { id: 'v', x: NaN })[0], /expected number/)
  assert.deepEqual(validateArgs(p, { id: 'v', x: 3.5, n: 2 }), [])
  for (const bad of [null, undefined, 'x', 3, [], true]) assert.deepEqual(validateArgs(p, bad), ['arguments must be an object'])
})

test('buildTool：执行前先校验，不合法抛错且不执行；合法则透传结果', async () => {
  let ran = 0
  const tool = buildTool({ name: 't', description: 'd', params: { id: { type: 'string', required: true } }, execute: async (a) => { ran += 1; return { got: a.id } } })
  await assert.rejects(tool.execute({}, {}), /invalid arguments: id: is required/)
  assert.equal(ran, 0)
  assert.deepEqual(await tool.execute({ id: 'v' }, {}), { got: 'v' })
  assert.equal(tool.output.schema.additionalProperties, true)
  assert.equal(tool.parameters.required[0], 'id')
})

test('渲染：默认是一段 JSON 文字；带图版本把图片放成附件块，文字里不含图片数据', () => {
  const tool = buildTool({ name: 't', description: 'd', params: {}, execute: async () => ({}) })
  assert.deepEqual(tool.output.render({}, { ok: true }), [{ type: 'text', text: JSON.stringify({ ok: true }, null, 2) }])
  const blocks = renderWithImages({}, { ok: true, frameCount: 2, images: [{ id: 'a' }, { id: 'b' }] })
  assert.equal(blocks.length, 3)
  assert.equal(blocks[0].type, 'text')
  assert.ok(!blocks[0].text.includes('"images"'))
  assert.deepEqual(blocks.slice(1), [{ type: 'image', attachment: { id: 'a' } }, { type: 'image', attachment: { id: 'b' } }])
  assert.equal(renderWithImages({}, { ok: true }).length, 1, '没图就只有文字')
})

/* ───────── 一致性：提示词 / 实现 / 规格 三处的工具名必须对得上 ───────── */

test('规格、实现、提示词里的工具名完全一致（提示词不会引用不存在的工具）', () => {
  const impl = createToolImpl({ rpc: { call: async () => ({}) } })
  assert.deepEqual([...impl.names].sort(), [...TOOL_NAMES].sort(), '实现了的 == 声明了的')
  assert.equal(new Set(TOOL_NAMES).size, TOOL_NAMES.length, '没有重名')

  const cfg = sanitizeConfig({ owner: { handle: 'o' }, self: { handle: 's' }, preferences: { keywords: ['x'] } }).config
  const plan = { atText: 't', window: 'w', withinWindow: 'x', maxVideos: 5 }
  const sil = { band: 'quiet', days: 4, asked: false }
  const texts = [
    wakePrompt(cfg, { plan, sil }), skipPrompt(cfg, { plan, sil }), pausedPrompt(cfg, { plan, sil }, '原因'),
    wakePrompt({ ...cfg, share: { ...cfg.share, via: 'comment' } }, { plan, sil }),
    ...silenceLines({ band: 'quiet', days: 4, asked: false }), ...silenceLines({ band: 'faint', days: 9, asked: true }),
  ].join('\n')
  const mentioned = new Set(texts.match(/\b(?:tt|fish)_[a-z_]+\b/g))
  for (const m of mentioned) assert.ok(TOOL_NAMES.includes(m), `提示词里提到了不存在的工具：${m}`)
  for (const must of ['tt_status', 'tt_feed', 'tt_video', 'tt_share', 'fish_diary', 'fish_diary_read', 'fish_notify', 'fish_prefs', 'fish_react']) assert.ok(mentioned.has(must), `提示词里没提到 ${must}`)
})

test('每个工具都有描述、参数规格合法；只有 tt_video 带图', () => {
  for (const s of TOOL_SPECS) {
    assert.ok(s.description.length > 10, s.name)
    for (const [k, p] of Object.entries(s.params)) {
      assert.ok(['string', 'number', 'integer', 'boolean'].includes(p.type), `${s.name}.${k}`)
      assert.ok(p.description || p.enum, `${s.name}.${k} 需要描述`)
    }
  }
  assert.deepEqual(TOOL_SPECS.filter((s) => s.images).map((s) => s.name), ['tt_video'])
})

/* ───────── 与官方 defineTool 的对照（能解析到官方包时才跑） ───────── */

const OFFICIAL = process.env.TT_TEST_DSH_TOOLS // 指向 @deepseek-ai/dsh-tools/lib/index.js
;(OFFICIAL ? test : test.skip)('对照官方 defineTool：每个工具的 parameters 逐字节一致，渲染 / 输出 schema 同形，校验结论一致', async () => {
  const { defineTool } = await import(OFFICIAL)
  for (const s of TOOL_SPECS) {
    const mine = buildTool({ name: s.name, description: s.description, params: s.params, execute: async () => ({}) })
    const official = defineTool({
      name: s.name, description: s.description, parameters: s.params,
      output: { schema: { type: 'object', properties: {}, additionalProperties: true }, render: () => [] },
      execute: async () => ({}),
    })
    assert.deepEqual(mine.parameters, official.parameters, `${s.name} 的 parameters`)
    assert.deepEqual(mine.output.schema, official.output.schema, `${s.name} 的 output.schema`)
    assert.deepEqual(Object.keys(mine).sort(), Object.keys(official).sort(), `${s.name} 的字段集`)
    // 校验结论一致：几组典型的坏参数
    for (const args of [{}, { id: 1 }, { kind: 'nope' }, { n: 1.5 }, { text: 5 }]) {
      const a = await mine.execute(args, {}).then(() => 'ok', () => 'reject')
      const b = await official.execute(args, {}).then(() => 'ok', () => 'reject')
      assert.equal(a, b, `${s.name} 对 ${JSON.stringify(args)} 的判断`)
    }
  }
})
