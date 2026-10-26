// 鱼专属预设里的"工具插件"：在 agent 的作用域里注册 tt_* / fish_* 工具。
//
// 它被挂在 cordis.patch.yml 里的 tt-fish 智能体预设下，所以只有用这个预设创建的会话（鱼自己的会话）
// 才看得到这些工具——用户平时的其它会话里它们不存在，也就不占 token。
// 工具的真正实现在宿主插件（lib/index.js）里，这里只把调用转过去。
import { buildTool, renderWithImages, TOOL_SPECS } from './tool-defs.mjs'

export const name = 'tt-fish-tools'
export const inject = ['tools']

const API = Symbol.for('dsh-tiktok-viewer.api')

/**
 * 把画面帧存成图片附件。模型不支持看图 / 图片服务不可用时降级成文字说明，绝不让整个工具失败。
 */
async function attachImages(ctx, exec, images) {
  if (!images?.length) return { refs: [], skip: '' }
  const attachments = ctx.get('attachments')
  if (!attachments?.saveImages) return { refs: [], skip: '宿主的图片服务不可用，这次没法看画面' }
  const llm = ctx.get('llm')
  try {
    const routed = exec?.agent?.session?.requestHeader?.()?.config
    const provider = routed?.provider ?? exec?.agent?.options?.provider
    const model = routed?.model ?? exec?.agent?.options?.model
    const modalities = (await llm?.resolveModelInfo?.(provider, model, exec?.signal))?.inputModalities
    if (!Array.isArray(modalities)) return { refs: [], skip: `查不到模型 ${provider}/${model} 能不能看图，这次没法看画面` }
    if (!modalities.includes('image')) return { refs: [], skip: `当前模型 ${provider}/${model} 不支持看图，这次没法看画面` }
    const refs = await attachments.saveImages(images.map((i) => ({ data: Buffer.from(i.data, 'base64'), mediaType: i.mime })))
    return { refs, skip: '' }
  } catch (e) {
    return { refs: [], skip: `存画面失败：${String(e?.message ?? e).slice(0, 80)}` }
  }
}

export function apply(ctx) {
  const api = () => ctx.get('ttFishApi') ?? globalThis[API]

  for (const spec of TOOL_SPECS) {
    const tool = buildTool({
      name: spec.name,
      description: spec.description,
      params: spec.params,
      render: spec.images ? renderWithImages : undefined,
      async execute(args, exec) {
        const host = api()
        if (!host) return { ok: false, code: 'HOST_MISSING', error: '宿主插件还没就绪（重启一下 DSH）' }
        const value = await host.invoke(spec.name, args, exec)
        if (!spec.images || !value?.ok) return JSON.parse(JSON.stringify(value))
        const { images, ...rest } = value
        const { refs, skip } = await attachImages(ctx, exec, images)
        return JSON.parse(JSON.stringify({ ...rest, images: refs, ...(skip ? { imageSkipReason: skip } : {}) }))
      },
    })
    ctx.effect(() => ctx.tools.register(tool), `tt-fish: ${spec.name}`)
  }
}
