// 工具的"规格"和构造器——不依赖 DSH 的任何包。
//
// 为什么自己构造而不用 `@deepseek-ai/dsh-tools` 的 defineTool：
//   它对第三方插件是 optional peer，桌面版 profile 不一定装，裸 import 失败会让整个插件"静默不激活"
//   （DSH 只留一句 warning）。defineTool 做的事很薄——把参数规格转成 {type:'object', properties, required}，
//   外面包一层参数校验——所以这里直接产出同样形状的 ToolDefinition。
//   形状是否与官方一致，由 test/tool-defs.test.mjs 里的"对照测试"在能解析到官方包时核对。

const TYPES = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
}

/** 参数规格 → JSON Schema（与官方 parameterSchemaSpecToJsonSchema 同形） */
export function toJsonSchema(params) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(params)) {
    const { required: isRequired, ...rest } = spec
    properties[key] = rest
    if (isRequired) required.push(key)
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}) }
}

/** 校验模型给的参数，返回违规列表（空 = 合法）。未声明的参数放行，与官方"开放的对象根"一致。 */
export function validateArgs(params, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ['arguments must be an object']
  const bad = []
  for (const [key, spec] of Object.entries(params)) {
    const v = args[key]
    if (v === undefined) {
      if (spec.required) bad.push(`${key}: is required`)
      continue
    }
    if (!TYPES[spec.type]?.(v)) { bad.push(`${key}: expected ${spec.type}`); continue }
    if (spec.enum && !spec.enum.includes(v)) bad.push(`${key}: must be one of ${spec.enum.join(', ')}`)
  }
  return bad
}

const textBlock = (value) => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) })

export function buildTool({ name, description, params = {}, execute, render }) {
  return {
    name,
    description,
    parameters: toJsonSchema(params),
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: render ?? ((_args, value) => [textBlock(value)]),
    },
    async execute(args, exec) {
      const bad = validateArgs(params, args)
      if (bad.length) throw new Error(`invalid arguments: ${bad.join('; ')}`)
      return execute(args, exec)
    },
  }
}

/** 渲染：文字 + 图片附件。图片不原样进上下文，走附件引用。 */
export function renderWithImages(_args, value) {
  const { images, ...rest } = value && typeof value === 'object' ? value : { value }
  const blocks = [textBlock(rest)]
  for (const ref of Array.isArray(images) ? images : []) blocks.push({ type: 'image', attachment: ref })
  return blocks
}

/** 全部工具的规格。execute 由 tools.js 接到宿主的实现上。 */
export const TOOL_SPECS = [
  {
    name: 'tt_status',
    description: '看一眼现在能不能干活：登录态、请求保护是否暂停、今日额度与分享通道、试运行是否开着、沉默档位。每次醒来第一件事。',
    params: {},
  },
  {
    name: 'fish_prefs',
    description: '读使用者的偏好（爱看 / 不爱看 / 关键词）和你从他的反应里学到的东西。',
    params: {},
  },
  {
    name: 'tt_feed',
    description: '刷一屏首页推荐，返回已按偏好排好序、去掉了看过的和广告的候选（只有标题 / 标签 / 作者 / 评论数，没有链接）。列出来的都算"见过"，下次不再重复。',
    params: { n: { type: 'integer', description: '要几条（不超过设置里的上限）' } },
  },
  {
    name: 'tt_search',
    description: '按关键词搜视频，返回候选（同 tt_feed）。一个词一轮，别一次搜好几遍。',
    params: {
      keyword: { type: 'string', required: true, description: '搜索关键词' },
      n: { type: 'integer', description: '要几条' },
    },
  },
  {
    name: 'tt_video',
    description: '读细一条你见过的视频：简介、标签、字幕（有的话）、热评；frames>0 时会看画面（只在文字说不清、内容靠画面时用，最多 3 帧）。没读细的视频不能分享。',
    params: {
      id: { type: 'string', required: true, description: '视频 id（来自 tt_feed / tt_search）' },
      frames: { type: 'integer', description: '看几帧画面，0–3，默认 0' },
      comments: { type: 'boolean', description: '要不要读热评，默认要' },
    },
    images: true,
  },
  {
    name: 'tt_share',
    description: '把一条你读细了的视频分享给使用者（私信或评论区 @，按设置走哪条）。你只写一句话；链接、@、发给谁都由系统决定。评分、理由、额度、文字、通道都会被检查，被拦回来就按原因改一次，再不行就放弃。',
    params: {
      id: { type: 'string', required: true, description: '视频 id' },
      text: { type: 'string', required: true, description: '你想对他说的一句话（人话；不要写链接、不要写 @）' },
      score: { type: 'number', required: true, description: '0–20 的评分，不到阈值不会发' },
      reason: { type: 'string', required: true, description: '为什么值得他看（至少 8 个字）' },
      rank: { type: 'integer', description: '只能是 1：只考虑你这轮挑出的第一名' },
    },
  },
  {
    name: 'fish_diary',
    description: '写日记。kind=owner 是给使用者的信（散文，有细节有情绪）；kind=private 是给你自己的（不加滤镜，含「偏好校准」）。',
    params: {
      kind: { type: 'string', required: true, enum: ['owner', 'private'], description: 'owner / private' },
      text: { type: 'string', required: true, description: '日记正文' },
    },
  },
  {
    name: 'fish_diary_read',
    description: '读最近的日记，用来接上之前的记忆。不给 kind 就两本都读。',
    params: { kind: { type: 'string', enum: ['owner', 'private'], description: 'owner / private' } },
  },
  {
    name: 'fish_notify',
    description: '给使用者推一条消息（他设置的通道：私信或 webhook）。每天最多 3 次；他关掉了推送就不能用。',
    params: { text: { type: 'string', required: true, description: '≤300 字' } },
  },
  {
    name: 'fish_react',
    description: '记下使用者的反应：他在聊天里夸 / 否定了某条视频就用 like / dislike（带 videoId），闲聊用 chat；你问过一次「在忙吗」之后用 asked。',
    params: {
      kind: { type: 'string', required: true, enum: ['like', 'dislike', 'chat', 'asked'], description: 'like / dislike / chat / asked' },
      videoId: { type: 'string', description: '相关的视频 id（like / dislike 时带上）' },
    },
  },
]

export const TOOL_NAMES = TOOL_SPECS.map((s) => s.name)
