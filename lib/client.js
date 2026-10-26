window.__ModuleLoader__.load({
  id: 'dsh-tiktok-viewer',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')
    const h = React.createElement
    const Section = () => h('div', null, '养鱼（骨架）')
    exports.inject = ['slots']
    exports.apply = (ctx) => {
      ctx.effect(() => ctx.slots.inject('settings.section', () =>
        ctx.slots.register({ name: 'settings.section', id: 'tt-fish', order: 6, label: () => '养鱼·抖音/TikTok' }, Section),
      'tt-fish: settings section'), 'tt-fish: settings section')
    }
    return module.exports
  },
})
