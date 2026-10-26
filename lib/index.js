// 骨架：先验证「能装能跑」。真正的实现在后续提交里叠上去。
export const name = 'tt-fish'
export const inject = ['webServer']

export function apply(ctx) {
  const dispose = ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-tt/api/ping',
    handler: async (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, plugin: 'dsh-tiktok-viewer' }))
    },
  })
  ctx.effect(() => dispose, 'tt-fish: ping route')
  console.log('[tt-fish] skeleton mounted')
}
