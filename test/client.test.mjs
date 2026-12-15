import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

// client bundle 是自注册脚本，不是 ESM。这里没有真浏览器：用一个很小的假 DOM / 假 React，
// 检查"会注册、会判断该并进谁的页面、挂载 / 卸载 / 挪位置的逻辑对不对"。
// 真正的渲染和交互在真实 DSH 的 web 界面里用浏览器验证（见 README「已验证 / 未验证」）。
const SRC = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

/** 够 mountGuest 用的假 DOM：元素有 children / appendChild / removeChild / lastElementChild */
function fakeDom() {
  const makeEl = () => {
    const el = {
      children: [], parent: null, attrs: {},
      appendChild(c) { if (c.parent) c.parent.removeChild(c); c.parent = el; el.children.push(c); return c },
      removeChild(c) { el.children = el.children.filter((x) => x !== c); c.parent = null },
      setAttribute(k, v) { el.attrs[k] = v },
      get lastElementChild() { return el.children.at(-1) ?? null },
      get parentNode() { return el.parent },
    }
    return el
  }
  const state = { host: null }
  const queue = []
  const observers = []
  const listeners = []
  const timers = []
  const doc = {
    body: makeEl(), createElement: makeEl, querySelector: (sel) => (sel === '.blw' ? state.host : null),
    addEventListener: (type, fn) => { listeners.push({ type, fn }) },
    removeEventListener: (type, fn) => { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1) },
  }
  const win = {
    setTimeout: (fn, ms) => { timers.push({ fn, ms, dead: false }); return timers.length },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].dead = true },
    MutationObserver: class { constructor(cb) { this.cb = cb; this.dead = false; observers.push(this) } observe() {} disconnect() { this.dead = true } },
    requestAnimationFrame: (f) => { queue.push(f); return queue.length },
    cancelAnimationFrame() {},
  }
  return {
    doc, win, makeEl, observers,
    setHost: (el) => { state.host = el },
    /** 模拟"DOM 变了"：观察者回调 → 下一帧检查 */
    mutate: () => { for (const o of observers) if (!o.dead) o.cb([]) },
    flush: () => { while (queue.length) queue.shift()() },
    /** 使用者点了某个按钮（捕获阶段的监听都会收到） */
    click: (text) => { for (const l of [...listeners]) if (l.type === 'click') l.fn({ target: { closest: () => ({ textContent: text }) } }) },
    /** 让还没取消的计时器到点 */
    elapse: () => { for (const t of timers.splice(0)) if (!t.dead) t.fn() },
    listenerCount: () => listeners.length,
  }
}

function fakeRoots() {
  const roots = []
  const createRoot = (el) => {
    const r = { el, renders: [], unmounted: false, render(node) { r.renders.push(node) }, unmount() { r.unmounted = true } }
    roots.push(r)
    return r
  }
  return { roots, createRoot }
}

function load({ dom = fakeDom(), createRoot } = {}) {
  const loaded = []
  const fakeReact = { createElement: (type, props, ...kids) => ({ type, props, kids }), useState: (v) => [v, () => {}], useEffect() {}, useCallback: (f) => f, useRef: (v) => ({ current: v }) }
  vm.runInNewContext(SRC, { window: { __ModuleLoader__: { load: (m) => loaded.push(m) }, ...dom.win }, document: dom.doc })
  assert.equal(loaded.length, 1)
  const mod = loaded[0].factory((n) => {
    if (n === 'react') return fakeReact
    if (n === 'react-dom/client' && createRoot) return { createRoot }
    throw new Error(`没有这个模块：${n}`)
  })
  return { entry: loaded[0], mod, dom }
}

const sec = (id, label) => ({ options: { id, label: typeof label === 'function' ? label : () => label } })

test('自注册：id 等于包名；暴露 inject / apply', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  const { entry, mod } = load()
  assert.equal(entry.id, pkg.name)
  assert.deepEqual([...mod.inject], ['slots'])
  assert.equal(typeof mod.apply, 'function')
})

test('没有任何图形 / 动画 / 养成：客户端里不再有鱼的 SVG、经验、阶段、心情', () => {
  for (const gone of ['<svg', 'keyframes', 'dangerouslySetInnerHTML', 'fishMarkup']) assert.equal(SRC.includes(gone), false, `不该再出现：${gone}`)
  for (const word of ['xp', 'stage', 'hunger', 'mood']) assert.equal(new RegExp(`\\b${word}\\b`).test(SRC), false, `不该再出现：${word}`)
})

/* ───────── 判断：并进别人的「养鱼」页，还是自己开一项 ───────── */

test('判断：没有别的「养鱼」→ 自己开一项，叫「养鱼」', () => {
  const { mod } = load()
  assert.deepEqual({ ...mod.decideMode([]) }, { mode: 'own', ownLabel: '养鱼' })
  assert.deepEqual({ ...mod.decideMode([sec('general', '通用'), sec('models', '模型')]) }, { mode: 'own', ownLabel: '养鱼' })
})

test('判断：已经有 bili-whale 的「养鱼」→ 并进去（label 是字符串还是函数都行），不再多开一项', () => {
  const { mod } = load()
  assert.deepEqual({ ...mod.decideMode([sec('general', '通用'), sec('bili-whale', '养鱼')]) }, { mode: 'guest', hostId: 'bili-whale', hostLabel: '养鱼' })
  assert.deepEqual({ ...mod.decideMode([{ options: { id: 'bili-whale', label: '养鱼' } }]) }, { mode: 'guest', hostId: 'bili-whale', hostLabel: '养鱼' })
})

test('判断：自己那一项不算"别人的"；挂不上去（拿不到 react-dom）→ 自己开一项并改名避免同名', () => {
  const { mod } = load()
  assert.deepEqual({ ...mod.decideMode([sec('tt-fish', '养鱼')]) }, { mode: 'own', ownLabel: '养鱼' })
  assert.deepEqual({ ...mod.decideMode([sec('bili-whale', '养鱼')], { canMount: false }) }, { mode: 'own', ownLabel: '养鱼·抖音/TikTok' })
})

test('判断：别的叫「养鱼」但不认识怎么接 → 自己开一项，改名「养鱼·抖音/TikTok」；label 抛错也不崩', () => {
  const { mod } = load()
  assert.deepEqual({ ...mod.decideMode([sec('some-fork', '养鱼')]) }, { mode: 'own', ownLabel: '养鱼·抖音/TikTok' })
  assert.deepEqual({ ...mod.decideMode([{ options: { id: 'x', label: () => { throw new Error('boom') } } }]) }, { mode: 'own', ownLabel: '养鱼' })
  assert.deepEqual({ ...mod.decideMode(undefined) }, { mode: 'own', ownLabel: '养鱼' })
})

/* ───────── 挂载：把我们的面板接在别人那一页的最后面 ───────── */

test('挂载：它那一页出现 → 在根元素最后面追加一个节点并渲染 guest 面板；没出现就什么都不做', () => {
  const { roots, createRoot } = fakeRoots()
  const { mod, dom } = load({ createRoot })
  const stop = mod.mountGuest({ hostId: 'bili-whale', createRoot, Panel: () => null, doc: dom.doc, win: dom.win })
  dom.flush()
  assert.equal(roots.length, 0, '设置页没打开：不挂')
  const host = dom.makeEl()
  host.appendChild(dom.makeEl())
  dom.setHost(host)
  dom.mutate(); dom.flush()
  assert.equal(roots.length, 1)
  assert.equal(host.lastElementChild, roots[0].el)
  assert.ok('data-tt-fish-guest' in roots[0].el.attrs)
  assert.equal(roots[0].renders[0].props.mode, 'guest')
  dom.mutate(); dom.flush()
  assert.equal(roots.length, 1, 'DOM 再怎么变也不重复挂')
  stop()
})

test('挂载：它重新渲染、把新节点追加到我们后面 → 我们挪回最后', () => {
  const { roots, createRoot } = fakeRoots()
  const { mod, dom } = load({ createRoot })
  const host = dom.makeEl()
  dom.setHost(host)
  const stop = mod.mountGuest({ hostId: 'bili-whale', createRoot, Panel: () => null, doc: dom.doc, win: dom.win })
  dom.flush()
  host.appendChild(dom.makeEl()) // 它追加了新内容
  assert.notEqual(host.lastElementChild, roots[0].el)
  dom.mutate(); dom.flush()
  assert.equal(host.lastElementChild, roots[0].el)
  assert.equal(roots.length, 1, '只是挪位置，不重挂')
  assert.equal(roots[0].unmounted, false)
  stop()
})

test('挂载：它那一页消失（切走 / 关设置）→ 卸载我们这棵；再出现（新元素）→ 重新挂', () => {
  const { roots, createRoot } = fakeRoots()
  const { mod, dom } = load({ createRoot })
  const host1 = dom.makeEl()
  dom.setHost(host1)
  const stop = mod.mountGuest({ hostId: 'bili-whale', createRoot, Panel: () => null, doc: dom.doc, win: dom.win })
  dom.flush()
  dom.setHost(null)
  dom.mutate(); dom.flush()
  assert.equal(roots[0].unmounted, true)
  assert.equal(host1.children.length, 0, '节点也摘掉了')
  const host2 = dom.makeEl()
  dom.setHost(host2)
  dom.mutate(); dom.flush()
  assert.equal(roots.length, 2)
  assert.equal(host2.lastElementChild, roots[1].el)
  stop()
  assert.equal(roots[1].unmounted, true)
})

test('挂载：停止后观察者断开、节点卸掉，之后 DOM 怎么变都不再动', () => {
  const { roots, createRoot } = fakeRoots()
  const { mod, dom } = load({ createRoot })
  const host = dom.makeEl()
  dom.setHost(host)
  const stop = mod.mountGuest({ hostId: 'bili-whale', createRoot, Panel: () => null, doc: dom.doc, win: dom.win })
  dom.flush()
  stop()
  assert.equal(dom.observers.every((o) => o.dead), true)
  assert.equal(host.children.length, 0)
  dom.mutate(); dom.flush()
  assert.equal(roots.length, 1)
})

/* ───────── 装配：随 settings.section 的登记变化切换 ───────── */

function fakeCtx() {
  const entries = []
  const listeners = new Set()
  const notify = () => { for (const l of [...listeners]) l() }
  const registered = []
  const disposers = []
  const ctx = {
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    slots: {
      entries: () => [...entries],
      subscribe: (_slot, fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      inject: (_slot, fn) => {
        const off = fn()
        return () => { off() }
      },
      register: (meta) => {
        const e = { options: meta }
        entries.push(e)
        registered.push(meta)
        notify()
        return () => { entries.splice(entries.indexOf(e), 1); notify() }
      },
    },
  }
  return {
    ctx, entries, registered, disposers,
    /** 别的插件登记 / 注销它的设置页 */
    add: (id, label) => { const e = sec(id, label); entries.push(e); notify(); return () => { entries.splice(entries.indexOf(e), 1); notify() } },
  }
}

test('装配：没有别的「养鱼」→ 登记自己那一项（叫「养鱼」）；卸载时撤掉', () => {
  const { createRoot } = fakeRoots()
  const { mod } = load({ createRoot })
  const f = fakeCtx()
  mod.apply(f.ctx)
  assert.equal(f.registered.length, 1)
  assert.equal(f.registered[0].id, 'tt-fish')
  assert.equal(f.registered[0].name, 'settings.section')
  assert.equal(f.registered[0].label(), '养鱼')
  for (const d of f.disposers) d()
  assert.equal(f.entries.length, 0)
})

test('装配：bili-whale 的「养鱼」已经在 → 不登记自己的导航项，改为并进去', () => {
  const { roots, createRoot } = fakeRoots()
  const dom = fakeDom()
  const { mod } = load({ dom, createRoot })
  const f = fakeCtx()
  f.add('bili-whale', '养鱼')
  mod.apply(f.ctx)
  assert.equal(f.registered.length, 0, '导航里不会多出第二项')
  const host = dom.makeEl()
  dom.setHost(host)
  dom.mutate(); dom.flush()
  assert.equal(roots.length, 1)
  assert.equal(host.lastElementChild, roots[0].el)
})

test('装配：bili-whale 比我们晚加载 → 撤掉自己那一项，改为并进去；之后它被卸载 → 再自己开一项', () => {
  const { roots, createRoot } = fakeRoots()
  const dom = fakeDom()
  const { mod } = load({ dom, createRoot })
  const f = fakeCtx()
  mod.apply(f.ctx)
  assert.equal(f.entries.filter((e) => e.options.id === 'tt-fish').length, 1)

  const remove = f.add('bili-whale', '养鱼')
  assert.equal(f.entries.filter((e) => e.options.id === 'tt-fish').length, 0, '自己那一项撤掉了')
  const host = dom.makeEl()
  dom.setHost(host)
  dom.mutate(); dom.flush()
  assert.equal(roots.length, 1)

  dom.setHost(null)
  remove()
  assert.equal(f.entries.filter((e) => e.options.id === 'tt-fish').length, 1, '又自己开一项')
  assert.equal(f.registered.at(-1).label(), '养鱼')
  dom.mutate(); dom.flush()
  assert.equal(roots[0].unmounted, true)
})

test('装配：我们自己的登记变化触发的订阅回调不会反复折腾（登记次数不增长）', () => {
  const { createRoot } = fakeRoots()
  const { mod } = load({ createRoot })
  const f = fakeCtx()
  mod.apply(f.ctx)
  f.add('general', '通用'); f.add('models', '模型'); f.add('x', '别的')
  assert.equal(f.registered.length, 1)
})

test('装配：拿不到 react-dom（没法并进别人的页面）→ 自己开一项，并且因为有同名的「养鱼」而改名', () => {
  const { mod } = load() // 没有 createRoot
  const f = fakeCtx()
  f.add('bili-whale', '养鱼')
  mod.apply(f.ctx)
  assert.equal(f.registered.at(-1).label(), '养鱼·抖音/TikTok')
})

test('装配：老版本的宿主没有 slots.entries / subscribe → 退回自己开一项，不抛错', () => {
  const { createRoot } = fakeRoots()
  const { mod } = load({ createRoot })
  const f = fakeCtx()
  delete f.ctx.slots.entries
  delete f.ctx.slots.subscribe
  assert.doesNotThrow(() => mod.apply(f.ctx))
  assert.equal(f.registered.at(-1).label(), '养鱼')
})

/* ───────── 看门狗：它那一页改版了，接不进去 → 自己开一项，设置不会悄悄消失 ───────── */

test('看门狗：点了它那一项、过了一会儿还是没有它的根元素 → 通知上层"接不进去"', () => {
  const { createRoot } = fakeRoots()
  const { mod, dom } = load({ createRoot })
  let broken = 0
  const stop = mod.mountGuest({ hostId: 'bili-whale', hostLabel: '养鱼', createRoot, Panel: () => null, onBroken: () => { broken += 1 }, doc: dom.doc, win: dom.win })
  dom.click('通用'); dom.elapse()
  assert.equal(broken, 0, '点的不是它那一项：不管')
  dom.click('养鱼'); dom.elapse()
  assert.equal(broken, 1)
  stop()
  assert.equal(dom.listenerCount(), 0, '停止后监听摘掉')
})

test('看门狗：点了它那一项、它的根元素在时限内出现了 → 不报；重复点只算最后一次', () => {
  const { createRoot } = fakeRoots()
  const { mod, dom } = load({ createRoot })
  let broken = 0
  const stop = mod.mountGuest({ hostId: 'bili-whale', hostLabel: '养鱼', createRoot, Panel: () => null, onBroken: () => { broken += 1 }, doc: dom.doc, win: dom.win })
  dom.click('养鱼')
  dom.setHost(dom.makeEl())
  dom.elapse()
  assert.equal(broken, 0)
  dom.setHost(null)
  dom.click('养鱼'); dom.click('养鱼'); dom.elapse()
  assert.equal(broken, 1, '连点两下只报一次')
  stop()
})

test('装配：接不进去 → 撤掉并进去的打算，自己开一项「养鱼·抖音/TikTok」（因为那一页同名）', () => {
  const { createRoot } = fakeRoots()
  const dom = fakeDom()
  const { mod } = load({ dom, createRoot })
  const f = fakeCtx()
  f.add('bili-whale', '养鱼')
  mod.apply(f.ctx)
  assert.equal(f.registered.length, 0)
  dom.click('养鱼'); dom.elapse() // 点了，但它那一页没有预期的根元素
  assert.equal(f.registered.length, 1)
  assert.equal(f.registered[0].id, 'tt-fish')
  assert.equal(f.registered[0].label(), '养鱼·抖音/TikTok')
})

/* ───────── 推送：机器人地址是凭据，设置页只写不回显 ───────── */

test('推送：页面不读 / 不显示 notify.url；地址走专门的写入接口；输入框是密码型、用完清空', () => {
  assert.equal(/cfg\.notify\.url|notify\.url\b/.test(SRC), false, '配置里已经没有 url')
  for (const must of ["'/notify/url'", "'/notify/clear'", "'/notify/test'"]) assert.ok(SRC.includes(must), must)
  assert.match(SRC, /type: 'password', autoComplete: 'off', placeholder: nt\.urlSet/, '地址输入框是密码型')
  assert.match(SRC, /if \(r\.ok\) \{ setHookUrl\(''\); setHookSecret\(''\) \}/, '保存成功后清空输入框')
})
