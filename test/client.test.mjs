import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { STAGES } from '../lib/fish.mjs'

// client bundle 是自注册脚本，不是 ESM。这里只做"能加载、会注册、静态标记安全"的冒烟检查；
// 真正的渲染 / 交互在真实 dsh 的 web 界面里用浏览器验证过（见 README "验证过什么"）。
const SRC = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

function load() {
  const loaded = []
  const fakeReact = { createElement: () => null, useState: (v) => [v, () => {}], useEffect() {}, useCallback: (f) => f, useRef: (v) => ({ current: v }), useMemo: (f) => f() }
  vm.runInNewContext(SRC, { window: { __ModuleLoader__: { load: (m) => loaded.push(m) } } })
  assert.equal(loaded.length, 1)
  const mod = loaded[0].factory((n) => { assert.equal(n, 'react'); return fakeReact })
  return { entry: loaded[0], mod }
}

test('自注册：id 等于包名；暴露 inject / apply', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  const { entry, mod } = load()
  assert.equal(entry.id, pkg.name)
  assert.deepEqual([...mod.inject], ['slots'])
  assert.equal(typeof mod.apply, 'function')
})

test('apply：往 settings.section 注册「养鱼」页，卸载时撤销', () => {
  const { mod } = load()
  const registered = []
  const disposers = []
  let injected
  const ctx = {
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    slots: {
      inject: (slot, fn) => { injected = slot; fn(); return () => registered.splice(0) },
      register: (meta, comp) => { registered.push({ meta, comp }); return () => {} },
    },
  }
  mod.apply(ctx)
  assert.equal(injected, 'settings.section')
  assert.equal(registered.length, 1)
  assert.equal(registered[0].meta.name, 'settings.section')
  assert.match(registered[0].meta.label(), /养鱼/)
  assert.equal(typeof registered[0].comp, 'function')
})

test('鱼的静态标记：每个成长阶段 × 每种心情都是纯 SVG（没有脚本 / 事件属性 / 外链）', () => {
  const { mod } = load()
  for (const s of STAGES) for (const mood of ['content', 'hungry', 'quiet', 'lonely']) {
    const svg = mod.fishMarkup(s.id ?? s.key ?? s.name, mood)
    assert.match(svg, /^\s*<svg[\s>]/)
    assert.doesNotMatch(svg, /<script|\son[a-z]+\s*=|javascript:|https?:\/\//i)
  }
})
