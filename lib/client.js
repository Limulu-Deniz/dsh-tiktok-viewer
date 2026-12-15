/**
 * dsh-tiktok-viewer —— 浏览器半端：DSH「设置」里的 **养鱼**（抖音 / TikTok）。
 *
 * 版式照 dsh-bili-whale 的「养鱼」页：平铺的分组 + 一行一个设置（左边名字和说明，右边控件）+ 底部一个保存条。
 * 没有任何图形 / 动画——"养鱼"养的是 DeepSeek 那个 agent，不是电子宠物。
 *
 * ── 一个「养鱼」，不是两个 ──────────────────────────────────────────────
 * DSH 的设置左侧导航里每个插件一项。如果已经装了另一个「养鱼」（目前认 dsh-bili-whale，section id = bili-whale），
 * 这里就**不再多开一项**，而是把抖音 / TikTok 的设置接在它那一页的最下面（见 mountGuest）。
 * 人设 / 口味 / 作息 / 日记推送在宿主半端直接沿用它那份（lib/companion.mjs），所以这里不重复问。
 *   · 没有别的「养鱼」→ 自己注册一项，叫「养鱼」
 *   · 有别的、但认不出怎么接进去 → 自己注册一项，叫「养鱼·抖音/TikTok」（免得两项同名分不清）
 *   · 它晚于我们加载 / 之后卸载 → 订阅 settings.section 的变化，随时在上面几种之间切换
 *
 * client bundle 不是 ESM，是自注册脚本：window.__ModuleLoader__.load({ id, factory })，
 * id 必须等于 package.json 的 name；factory 拿到 require('react')，返回 { inject, apply }。
 *
 * 数据流：本页 ⇄ /dsh-tt/api/*（同源 fetch，过 DSH 的信任栅栏）⇄ 宿主插件。
 * 配置类字段是"先改在本地、点保存才落盘"；动作类（开启 / 试运行 / 登录 / 现在就去刷一轮 / 👍👎）立即生效。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tiktok-viewer',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { createElement: h, useState, useEffect, useCallback, useRef } = React

    const API = '/dsh-tt/api'
    const NS = 'tt-fish'
    const LABEL = '养鱼'
    const LABEL_DISAMBIGUATED = '养鱼·抖音/TikTok'
    const CSS_TAG = 'dsh-tiktok-viewer/section.css'

    /** 认得怎么接进去的「养鱼」页：section id → 那一页渲染出来的根元素。 */
    const HOSTS = { 'bili-whale': '.blw' }

    /* ───────────────────────── 样式（照 bili-whale 的版式，类名用自己的前缀） ───────────────────────── */
    const CSS = [
      '.ttw{max-width:760px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:6px;container-type:inline-size}',
      '.ttw *{box-sizing:border-box}',
      '.ttw-title{margin:0;font-size:16px;font-weight:500;line-height:24px}',
      '.ttw-intro{color:var(--dsw-alias-label-tertiary);margin:0 0 4px;font-size:13px;line-height:20px}',
      '.ttw-group{margin-top:14px;font-size:13px;font-weight:600;line-height:20px}',
      '.ttw-guest{margin-top:22px;padding-top:6px;border-top:.5px solid var(--dsw-alias-border-l2)}',
      '.ttw-guest>.ttw-title{font-size:14px;font-weight:600}',
      '.ttw-rows{display:flex;flex-direction:column}',
      '.ttw-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px 20px;padding:10px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);flex-wrap:wrap}',
      '.ttw-row:last-child{border-bottom:none}',
      '.ttw-row>div:first-child{flex:1;min-width:190px}',
      '.ttw-label{font-size:13px;line-height:19px}',
      '.ttw-hint{color:var(--dsw-alias-label-tertiary);margin-top:3px;font-size:11.5px;line-height:17px}',
      '.ttw-hint.ttw-pre{white-space:pre-line}',
      '.ttw-input,.ttw-select{background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;color:var(--dsw-alias-label-primary);font-size:12.5px;height:28px;padding:0 8px;min-width:180px;outline:none;font-family:inherit}',
      '.ttw-input:focus-visible,.ttw-select:focus-visible,.ttw-text:focus-visible{border-color:var(--dsw-alias-brand-primary)}',
      '.ttw-input.ttw-wide{min-width:260px}',
      '.ttw-input.ttw-n{min-width:0;width:84px}',
      '.ttw-input.ttw-s{min-width:0;width:64px}',
      '.ttw-text{width:100%;min-height:96px;background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1.6;padding:8px;resize:vertical;outline:none}',
      '.ttw-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}',
      // 主按钮文字要用与 brand-primary 配对的 label-primary-foreground：深色主题下 brand-primary 近白，写死 #fff 会白底白字
      '.ttw-btn{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground,#fff);border:none;border-radius:6px;font-size:12.5px;height:30px;padding:0 12px;cursor:pointer;white-space:nowrap;font-family:inherit}',
      '.ttw-btn:disabled{opacity:.5;cursor:default}',
      '.ttw-btn2{background:transparent;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}',
      '.ttw-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
      '.ttw-out{white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);background:rgba(127,127,127,.08);border-radius:8px;padding:10px 12px;max-height:240px;overflow:auto;margin-top:10px}',
      '.ttw-err{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;margin-top:8px;white-space:pre-line}',
      '.ttw-warn{color:var(--dsw-alias-state-warn-primary,#c98206);font-size:12px;line-height:18px;margin-top:8px;white-space:pre-line}',
      '.ttw-ok{color:var(--dsw-alias-state-success-primary,#22a55b);font-size:12px;line-height:18px;margin-top:8px;white-space:pre-line}',
      '.ttw-badge{display:inline-block;font-size:11px;line-height:16px;padding:1px 7px;border-radius:999px;background:rgba(127,127,127,.14);color:var(--dsw-alias-label-secondary);margin-left:6px}',
      '.ttw-stack{display:flex;flex-direction:column;gap:8px;min-width:250px}',
      '.ttw-table{width:100%;border-collapse:collapse;font-size:12px}',
      '.ttw-table td{text-align:left;padding:4px 6px;border-top:.5px solid var(--dsw-alias-border-l2);vertical-align:top}',
      '.ttw-link{color:var(--dsw-alias-link,inherit)}',
      '.ttw-fb button{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;border-radius:6px;height:26px;padding:0 9px;cursor:pointer;font-size:13px}',
      '.ttw-fb button[data-on]{background:rgba(127,127,127,.22)}',
      '.ttw-fb button:disabled{opacity:.5;cursor:default}',
      '.ttw-save{position:sticky;bottom:0;background:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-layer-1,Canvas))}',
      '.ttw details>summary{cursor:pointer;margin-top:8px}',
      // 内容区很窄时（dsh 的设置对话框在窄窗口下只给插件留一小条）：说明在上、控件在下，输入框占满
      '@container (max-width:540px){.ttw-row>div:first-child{min-width:0;flex-basis:100%}.ttw-input,.ttw-select,.ttw-input.ttw-wide{min-width:0;width:100%}.ttw-input.ttw-n,.ttw-input.ttw-s{width:78px}.ttw-stack{min-width:0;width:100%}}',
    ].join('')

    function useStyleOnce() {
      useEffect(() => {
        if (typeof document === 'undefined' || document.getElementById(CSS_TAG)) return
        const el = document.createElement('style')
        el.id = CSS_TAG
        el.textContent = CSS
        document.head.appendChild(el)
      }, [])
    }

    /* ───────────────────────── 工具 ───────────────────────── */
    const asJson = async (res) => {
      if (res.ok) return res.json()
      let why = ''
      try { why = (await res.json())?.error || '' } catch { /* 不是 JSON */ }
      const hint = res.status === 401 ? '（未登录 / 没权限）' : res.status === 403 ? '（被宿主拦了）' : ''
      throw new Error(`HTTP ${res.status}${hint}${why ? ' ' + why : ''}`)
    }
    const jget = async (p) => asJson(await fetch(API + p, { credentials: 'same-origin' }))
    const jpost = async (p, body) => asJson(await fetch(API + p, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    }))

    const clone = (o) => JSON.parse(JSON.stringify(o))
    const getIn = (o, path) => path.reduce((a, k) => (a == null ? a : a[k]), o)
    const setIn = (o, path, v) => {
      const next = clone(o)
      let cur = next
      path.slice(0, -1).forEach((k) => { cur = cur[k] = cur[k] && typeof cur[k] === 'object' ? cur[k] : {} })
      cur[path[path.length - 1]] = v
      return next
    }
    const listOf = (text) => String(text).split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean)
    const SAFE_LINK = /^https:\/\/(www\.)?(douyin|tiktok)\.com\//
    const hhmm = (w) => `${w.start}–${w.end}${w.wakes > 1 ? ` ×${w.wakes}` : ''}`

    /* ───────────────────────── 「并进别人的养鱼页」：判断 + 挂载 ───────────────────────── */

    const labelOf = (e) => {
      const l = e && e.options && e.options.label
      try { return String(typeof l === 'function' ? l() : l == null ? '' : l).trim() } catch { return '' }
    }

    /**
     * 纯判断：给定 settings.section 现在登记了哪些，我们该怎么待着。
     *   { mode: 'guest', hostId }                 接进 hostId 那一页
     *   { mode: 'own', ownLabel }                 自己注册一项（ownLabel 是导航上显示的名字）
     */
    function decideMode(entries, { ownId = NS, hosts = HOSTS, canMount = true } = {}) {
      const others = (entries || []).filter((e) => e && e.options && e.options.id && e.options.id !== ownId)
      const host = others.find((e) => Object.prototype.hasOwnProperty.call(hosts, e.options.id))
      if (host && canMount) return { mode: 'guest', hostId: host.options.id, hostLabel: labelOf(host) }
      const foreignFish = others.some((e) => labelOf(e) === LABEL)
      return { mode: 'own', ownLabel: foreignFish ? LABEL_DISAMBIGUATED : LABEL }
    }

    /**
     * 把我们的面板挂到别人的「养鱼」页里。它那一页是它自己的 React 树，我们不碰它的组件，
     * 只在它渲染出来的根元素最后面追加一个节点，里面另起一棵 React 树。
     *   · 它那一页打开时才存在于 DOM：用 MutationObserver 等它出现，消失（切走 / 关设置）就卸载我们这棵
     *   · 它重新渲染时可能把新节点追加到我们后面：发现我们不在最后了就挪回去
     * 返回停止函数。
     */
    function mountGuest({ hostId, hostLabel = LABEL, createRoot, Panel, onBroken = () => {}, doc = document, win = window, waitMs = 2500 }) {
      const selector = HOSTS[hostId]
      let mount = null // { host, el, root }
      let frame = 0
      let watchdog = 0

      const teardown = () => {
        if (!mount) return
        const { el, root } = mount
        mount = null
        try { root.unmount() } catch { /* 已经卸掉了 */ }
        if (el.parentNode) el.parentNode.removeChild(el)
      }
      const sync = () => {
        frame = 0
        const host = doc.querySelector(selector)
        if (!host) { teardown(); return }
        if (mount && mount.host !== host) teardown()
        if (!mount) {
          const el = doc.createElement('div')
          el.setAttribute('data-tt-fish-guest', '')
          host.appendChild(el)
          const root = createRoot(el)
          mount = { host, el, root }
          root.render(h(Panel, { mode: 'guest' }))
        } else if (host.lastElementChild !== mount.el) {
          host.appendChild(mount.el)
        }
      }
      // 聊天流式输出时 DOM 变得很频繁：同一帧里合并成一次检查
      const schedule = () => { if (!frame) frame = win.requestAnimationFrame(sync) }
      const observer = new win.MutationObserver(schedule)
      observer.observe(doc.body, { childList: true, subtree: true })
      schedule()

      // 它那一页要是改版了（根元素找不到），我们的设置就会悄悄消失——所以盯着：
      // 使用者点了导航里它那一项、过了 waitMs 还是没出现它的根元素 → 认为接不进去，交给上层改成自己开一项。
      const onClick = (e) => {
        const btn = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('button') : null
        if (!btn || String(btn.textContent || '').trim() !== hostLabel) return
        win.clearTimeout(watchdog)
        watchdog = win.setTimeout(() => { if (!doc.querySelector(selector)) onBroken() }, waitMs)
      }
      doc.addEventListener('click', onClick, true)

      return () => {
        doc.removeEventListener('click', onClick, true)
        win.clearTimeout(watchdog)
        observer.disconnect()
        if (frame) win.cancelAnimationFrame(frame)
        teardown()
      }
    }

    /* ───────────────────────── 小组件 ───────────────────────── */
    const Row = ({ label, hint, badge, children }) => h('div', { className: 'ttw-row' },
      h('div', null, h('div', { className: 'ttw-label' }, label, badge ? h('span', { className: 'ttw-badge' }, badge) : null), hint ? h('div', { className: 'ttw-hint ttw-pre' }, hint) : null),
      children)
    const Group = ({ title, children }) => [h('div', { key: 'g', className: 'ttw-group' }, title), h('div', { key: 'r', className: 'ttw-rows' }, ...[].concat(children))]

    /** 逗号分隔的列表输入：本地保留文本，逗号能打、末尾逗号不会乱跳 */
    function ListInput({ value, onChange, placeholder }) {
      const [text, setText] = useState((value || []).join('，'))
      const last = useRef(JSON.stringify(value))
      useEffect(() => { if (JSON.stringify(value) !== last.current) { last.current = JSON.stringify(value); setText((value || []).join('，')) } }, [value])
      return h('input', {
        className: 'ttw-input ttw-wide', value: text, placeholder,
        onChange: (e) => { setText(e.target.value); const arr = listOf(e.target.value); last.current = JSON.stringify(arr); onChange(arr) },
      })
    }

    /* ───────────────────────── 页面 ───────────────────────── */
    function Panel({ mode }) {
      useStyleOnce()
      const [st, setSt] = useState(null)
      const [cfg, setCfg] = useState(null)
      const [saved, setSaved] = useState('')
      const [busy, setBusy] = useState('')
      const [msg, setMsg] = useState(null) // { kind: 'err' | 'ok' | 'warn', text }
      const [login, setLogin] = useState({ state: 'idle', text: '' })
      const [selftest, setSelftest] = useState(null)
      const [diaryKind, setDiaryKind] = useState('owner')
      const [diary, setDiary] = useState('')
      const [persona, setPersona] = useState('')
      const [personaSaved, setPersonaSaved] = useState('')
      const [overrides, setOverrides] = useState('')
      const [warnings, setWarnings] = useState([])
      const [hookUrl, setHookUrl] = useState('')
      const [hookSecret, setHookSecret] = useState('')
      const loginTimer = useRef(null)
      const dirtyRef = useRef(false)

      const flash = (kind, text) => setMsg({ kind, text })

      const refresh = useCallback(async (first) => {
        try {
          const s = await jget('/state')
          setSt(s)
          if (first || !dirtyRef.current) { setCfg(clone(s.config)); setSaved(JSON.stringify(s.config)) }
        } catch (e) { flash('err', '读取状态失败：' + e.message) }
      }, [])

      useEffect(() => {
        refresh(true)
        jget('/persona').then((p) => { setPersona(p.text || ''); setPersonaSaved(p.text || '') }).catch(() => {})
        jget('/overrides').then((o) => setOverrides(o.text || '{}')).catch(() => {})
        const t = setInterval(() => refresh(false), 10000)
        return () => { clearInterval(t); clearInterval(loginTimer.current) }
      }, [refresh])

      const wakes = st && st.fish && st.fish.counters ? st.fish.counters.wakes : 0
      useEffect(() => { jget('/diary?kind=' + diaryKind).then((d) => setDiary(d.text || '')).catch(() => setDiary('')) }, [diaryKind, wakes])

      const dirty = !!cfg && JSON.stringify(cfg) !== saved
      dirtyRef.current = dirty
      const set = (path, v) => setCfg((c) => setIn(c, path, v))

      const act = async (key, fn, okText) => {
        setBusy(key); setMsg(null)
        try {
          const r = await fn()
          if (r && r.ok === false) flash('err', r.error || r.hint || ('失败：' + (r.code || '')))
          else if (okText) flash('ok', okText)
          return r
        } catch (e) { flash('err', e.message) } finally { setBusy(''); refresh(false) }
        return null
      }

      const save = () => act('save', async () => {
        const r = await jpost('/config', cfg)
        setCfg(clone(r.config)); setSaved(JSON.stringify(r.config)); setWarnings(r.warnings || [])
        return r
      }, '已保存 ✓（保存即生效）')

      /** 立即生效的开关：只提交这一项，不连带保存页面上其它没保存的改动 */
      const applyNow = (key, patch, okText) => act(key, async () => {
        const r = await jpost('/config', patch)
        setCfg((c) => { let n = c; for (const [path, v] of flatten(patch)) n = setIn(n, path, getIn(r.config, path) ?? v); return n })
        setSaved((s) => { let n = JSON.parse(s); for (const [path] of flatten(patch)) n = setIn(n, path, getIn(r.config, path)); return JSON.stringify(n) })
        return r
      }, okText)

      const setEnabled = (on) => {
        if (on && !cfg.owner.handle) flash('warn', '还没填你的账号：它可以先只写日记；想让它分享给你，去「你（主人）」填上。')
        applyNow('enable', { enabled: on }, on ? '已开启：它会按作息自己醒来' : '已关闭：它不会再醒来')
      }
      const setDryRun = (on) => {
        if (!on && !window.confirm('关掉「试运行」之后，它会真的发私信 / 评论。\n\n建议先试运行几天，看日记里它挑的东西靠不靠谱、体检全绿，再关。\n确定要关吗？')) return
        applyNow('dry', { share: { dryRun: on } }, on ? '已回到试运行：只演练，不真发' : '已切到真发')
      }

      /* 登录：打开窗口 → 轮询登录态 → 好了自动关窗 */
      const checkLogin = () => jget('/login/status').catch((e) => ({ ok: false, error: e.message }))
      const startLogin = () => act('login', async () => {
        const r = await jpost('/login/open')
        if (r.ok === false) return r
        setLogin({ state: 'waiting', text: r.hint || '已打开浏览器窗口，请在里面扫码登录' })
        clearInterval(loginTimer.current)
        let tries = 0
        loginTimer.current = setInterval(async () => {
          tries += 1
          const w = await checkLogin()
          if (w.ok && w.loggedIn) {
            clearInterval(loginTimer.current)
            await jpost('/login/close').catch(() => {})
            setLogin({ state: 'done', text: '登录成功 ✓ 登录态保存在你本机的浏览器 profile 里' })
            refresh(false)
          } else if (tries > 100) { clearInterval(loginTimer.current); setLogin({ state: 'idle', text: '等了 5 分钟没检测到登录，重新点「扫码登录」' }) }
        }, 3000)
        return r
      })
      const detectLogin = () => act('detect', async () => {
        const w = await checkLogin()
        setLogin(w.ok && w.loggedIn ? { state: 'done', text: '已登录 ✓' } : { state: 'idle', text: w.hint || w.error || '还没登录' })
        return { ok: true }
      })
      const closeLogin = () => { clearInterval(loginTimer.current); return act('closelogin', async () => { await jpost('/login/close'); setLogin({ state: 'idle', text: '已关闭登录窗口' }); return { ok: true } }) }
      const runSelftest = () => act('selftest', async () => { setSelftest(null); const r = await jpost('/selftest'); setSelftest(r); return { ok: true } })

      const wake = () => act('wake', () => jpost('/wake'), '已经叫它去刷一轮了：结果会写进日记，稍后刷新看看')
      const toggleStop = () => act('stop', () => jpost('/stop', { stopped: !(st && st.scheduler.stopped) }), st && st.scheduler.stopped ? '已解除紧急停手' : '已紧急停手：它不会再被叫醒')
      const feedback = (id, kind) => act('fb', () => jpost('/feedback', { id, kind }))
      const savePersona = () => act('persona', async () => { const r = await jpost('/persona', { text: persona }); setPersonaSaved(persona); return r }, '人设已保存（下次叫醒起生效，取前 3000 字）')
      /* 机器人地址是凭据：只写不回显，所以不走"改在本地、点保存"那条路，输入框用完就清空 */
      const saveHook = () => act('hook', async () => {
        const r = await jpost('/notify/url', { type: cfg.notify.type, url: hookUrl, ...(hookSecret ? { secret: hookSecret } : {}) })
        if (r.ok) { setHookUrl(''); setHookSecret('') }
        return r
      }, '地址已保存（存在数据目录的 secrets.json，不会再显示出来）')
      const clearHook = () => act('hookclear', () => jpost('/notify/clear'), '已清除地址和密钥')
      const testHook = () => act('hooktest', () => jpost('/notify/test'), '测试消息已发出，去看看你的群 / 手机有没有收到')
      const saveOverrides = () => act('ovr', async () => { const r = await jpost('/overrides', { text: overrides }); if (r.ok) setWarnings(r.warnings || []); return r }, '覆盖已保存（下一次页面操作起生效）')

      const head = h('h3', { className: 'ttw-title' }, mode === 'guest' ? '抖音 / TikTok' : '养鱼')
      if (!st || !cfg) return h('div', { className: 'ttw' + (mode === 'guest' ? ' ttw-guest' : '') }, head, h('div', { className: 'ttw-hint' }, msg ? msg.text : '读取中…'))

      const tr = st.traffic
      const ch = st.channel
      const comp = st.companion
      const shared = !!(comp && comp.found && cfg.companion.useShared)
      const sh = shared ? comp.shared : null
      const spec = st.platforms[cfg.platform]

      // 输入控件：一行一个，改的都是本地 cfg，点保存才落盘
      const text = (path, props) => h('input', { className: 'ttw-input', value: getIn(cfg, path) ?? '', onChange: (e) => set(path, e.target.value), ...props })
      const num = (path, props) => h('input', { className: 'ttw-input ttw-n', type: 'number', value: getIn(cfg, path) ?? '', onChange: (e) => set(path, e.target.value === '' ? '' : Number(e.target.value)), ...props })
      const chk = (path, props) => h('input', { type: 'checkbox', checked: !!getIn(cfg, path), onChange: (e) => set(path, e.target.checked), ...props })

      const nt = st.notify || { urlSet: false, urlHost: '', secretSet: false, urlOk: false, presets: {} }
      const pushPreset = nt.presets[cfg.notify.type] || null

      const sharedSummary = sh ? [
        `读自 ${comp.file}`,
        `「${sh.persona.name || '（没起名字）'}」· 称呼你「${sh.persona.ownerTitle}」· 自称「${sh.persona.selfClaim}」${sh.personaChars ? ` · 人设 ${sh.personaChars} 字` : ''}`,
        `爱看：${sh.like.join('、') || '（空）'}　不爱看：${sh.dislike.join('、') || '（空）'}`,
        `作息：${sh.night.windows.map(hhmm).join('，')}；今天不看的概率 ${Math.round(sh.night.skipChance * 100)}%；每次最多看 ${sh.night.maxVideos} 条`,
        `日记摘要推送：${sh.diaryPush ? '开' : '关'}`,
      ].join('\n') : ''

      const groups = []

      /* —— 运行 —— */
      groups.push(h(Group, { key: 'run', title: '运行' },
        h(Row, { label: '开启', hint: '总开关，默认关着。开了它才会按作息自己醒来去刷；关着就一直待在那儿。立即生效。' }, h('input', { type: 'checkbox', checked: !!cfg.enabled, disabled: !!busy, onChange: (e) => setEnabled(e.target.checked) })),
        h(Row, { label: '试运行', hint: cfg.share.dryRun ? '开着：它走完全部判断和页面流程，但停在输入框、不点发送。先看几天日记，觉得靠谱再关。立即生效。' : '已关：现在会真的发私信 / 评论。立即生效。' }, h('input', { type: 'checkbox', checked: !!cfg.share.dryRun, disabled: !!busy, onChange: (e) => setDryRun(e.target.checked) })),
        h('div', { key: 'status', className: 'ttw-row' }, h('div', null,
          h('div', { className: 'ttw-hint ttw-pre', style: { marginTop: 0 } }, [
            ch.via === 'dm' ? `分享：私信 → ${cfg.owner.name || cfg.owner.handle}` : ch.via === 'comment' ? `分享：评论区 ${st.mention}` : `分享：暂时没有通道（${ch.reason}）`,
            cfg.share.dryRun ? '现在是试运行（不会真发）' : '现在是真发',
            st.scheduler.next ? `下次醒来：${st.scheduler.next.at}${st.scheduler.next.action === 'skip' ? '（掷到今天不看）' : ''}` : (cfg.enabled ? '下次醒来：还没排上' : ''),
            `累计：醒来 ${st.fish.counters.wakes} 次 · 读细 ${st.fish.counters.deepReads} 条 · 分享 ${st.fish.counters.shares} 条 · 👍 ${st.fish.counters.likes} / 👎 ${st.fish.counters.dislikes}`,
            st.fish.silence.band !== 'normal' ? `你已经 ${st.fish.silence.days} 天没理它了：${st.fish.silence.band === 'quiet' ? '它会少说话（今天最多分享 1 条）' : '它这几天不会再分享，只写日记'}。给任意一条鱼获点个 👍 / 👎 就算回应。` : '',
          ].filter(Boolean).join('\n')),
          st.scheduler.lastError ? h('div', { className: 'ttw-err' }, '上次叫醒失败：' + st.scheduler.lastError) : null,
          st.scheduler.stopped ? h('div', { className: 'ttw-warn' }, '已紧急停手（数据目录里有 STOP 文件）：它不会被叫醒，直到你点「解除紧急停手」。') : null),
          h('div', { className: 'ttw-btns' },
            h('button', { className: 'ttw-btn ttw-btn2', onClick: wake, disabled: !!busy || !cfg.enabled }, '现在就去刷一轮'),
            h('button', { className: 'ttw-btn ttw-btn2', onClick: toggleStop, disabled: !!busy }, st.scheduler.stopped ? '解除紧急停手' : '紧急停手')))))

      /* —— 沿用同伴「养鱼」的设置 —— */
      if (comp && comp.found) {
        groups.push(h(Group, { key: 'comp', title: '共用设置' },
          h(Row, { label: `沿用「${comp.label}」的人设 / 口味 / 作息 / 日记推送`, hint: cfg.companion.useShared ? sharedSummary + '\n在那一页里改，两边都生效。' : '已关：下面用这个插件自己的这几项。' },
            h('input', { type: 'checkbox', checked: !!cfg.companion.useShared, onChange: (e) => set(['companion', 'useShared'], e.target.checked) }))))
      } else if (mode === 'guest') {
        groups.push(h(Group, { key: 'comp', title: '共用设置' },
          h(Row, { label: '人设 / 口味 / 作息 / 日记推送', hint: '上面那个「养鱼」还没保存过设置——先用这里的默认值。在上面保存一次之后，这几项会自动共用。' })))
      }

      /* —— 它是谁 —— */
      if (!shared) {
        groups.push(h(Group, { key: 'who', title: '它是谁' },
          h(Row, { label: '角色名', hint: '它怎么被称呼；留空就不给它起名' }, text(['persona', 'name'])),
          h(Row, { label: '它怎么称呼你', hint: '日记里叫你什么，例如「主人」（提示词里一律用「使用者」，除非你写了别的称呼）' }, text(['persona', 'ownerTitle'])),
          h(Row, { label: '它怎么自称', hint: '例如「我」/「人家」' }, text(['persona', 'selfClaim']))))
        groups.push(h(Group, { key: 'persona', title: '它的人设（只属于它）' },
          h('div', { key: 'p', className: 'ttw-row' }, h('div', { style: { flexBasis: '100%' } },
            h('div', { className: 'ttw-label' }, '人设正文'),
            h('div', { className: 'ttw-hint' }, '写到数据目录里的 persona.md，只影响这条（不影响别的会话）。每次唤醒都会附在提示里。建议写：身份与来历 / 说话腔调 / 在意什么、怕什么 / 明确不要的行为。上限 ' + st.persona.max + ' 字，注入时只取前 3000 字。'),
            h('textarea', { className: 'ttw-text', rows: 8, style: { marginTop: 8 }, placeholder: '例如：\n它的名字是…\n它说话时会…\n它在意…\n它绝对不会…', value: persona, onChange: (e) => setPersona(e.target.value) }),
            h('div', { className: 'ttw-hint' }, `当前 ${persona.length} 字${persona !== personaSaved ? '（有改动没注入）' : ''}${persona.length > st.persona.max ? '（超过上限 ✗）' : ''}`),
            h('button', { className: 'ttw-btn', style: { marginTop: 8 }, onClick: savePersona, disabled: !!busy || persona === personaSaved || persona.length > st.persona.max }, busy === 'persona' ? '注入中…' : '注入人设')))))
      }

      /* —— 你（主人） —— */
      groups.push(h(Group, { key: 'owner', title: '你（主人）' },
        h(Row, { label: `你的${spec}号`, hint: '抖音号 / TikTok 用户名（不带 @）。必填，否则它没有收件人；也用来认「谁回过它」。发给谁只由这里决定，模型改不了。' }, text(['owner', 'handle'], { placeholder: '你的号' })),
        h(Row, { label: '你的昵称', hint: '抖音在评论区 @ 人用昵称；TikTok 用用户名，可以不填。' }, text(['owner', 'name'])),
        h(Row, { label: '你的主页链接（可选）', hint: '抖音按昵称找人不太可靠，直接给主页链接最准（必须是平台官网的 https 链接）。' }, text(['owner', 'profileUrl'], { className: 'ttw-input ttw-wide', placeholder: 'https://www.douyin.com/user/…' }))))

      /* —— 口味 —— */
      if (!shared) {
        groups.push(h(Group, { key: 'taste', title: '口味' },
          h(Row, { label: '爱看', hint: '逗号分隔。你的口味决定它看什么——排序里偏好命中的权重最高，播放量几乎不看。' }, h(ListInput, { value: cfg.preferences.like, onChange: (v) => set(['preferences', 'like'], v), placeholder: '猫咪、修理、冷知识' })),
          h(Row, { label: '不爱看', hint: '逗号分隔' }, h(ListInput, { value: cfg.preferences.dislike, onChange: (v) => set(['preferences', 'dislike'], v), placeholder: '带货、标题党' }))))
      }
      groups.push(h(Group, { key: 'kw', title: shared ? '口味（抖音 / TikTok 专属）' : '搜索关键词' },
        h(Row, { label: '关键词（可选）', hint: '填了就用搜索而不是刷首页推荐，一个词一轮。' }, h(ListInput, { value: cfg.preferences.keywords, onChange: (v) => set(['preferences', 'keywords'], v), placeholder: '修台灯、猫窝' })),
        st.fish.learnedTop.length ? h('div', { key: 'learned', className: 'ttw-row' }, h('div', null, h('div', { className: 'ttw-label' }, '它从你的 👍 / 👎 里学到的'), h('div', { className: 'ttw-hint' }, st.fish.learnedTop.map(([k, w]) => `${w > 0 ? '+' : ''}${w} ${k}`).join('　')))) : null))

      /* —— 作息 —— */
      if (!shared) {
        const wins = cfg.night.windows
        groups.push(h(Group, { key: 'sched', title: '作息' },
          ...wins.map((w, i) => h('div', { key: 'w' + i, className: 'ttw-row' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { className: 'ttw-hint', style: { margin: 0, minWidth: 18 } }, String(i + 1)),
              h('input', { className: 'ttw-input ttw-s', value: w.start, placeholder: '20:00', onChange: (e) => set(['night', 'windows', i, 'start'], e.target.value) }),
              h('span', { className: 'ttw-hint', style: { margin: 0 } }, '–'),
              h('input', { className: 'ttw-input ttw-s', value: w.end, placeholder: '24:00', onChange: (e) => set(['night', 'windows', i, 'end'], e.target.value) }),
              h('span', { className: 'ttw-hint', style: { margin: 0 } }, '醒来'),
              h('input', { className: 'ttw-input ttw-s', type: 'number', min: 0, max: 4, style: { width: 56 }, value: w.wakes, onChange: (e) => set(['night', 'windows', i, 'wakes'], e.target.value === '' ? '' : Number(e.target.value)) }),
              h('span', { className: 'ttw-hint', style: { margin: 0 } }, '次')),
            h('button', { className: 'ttw-btn ttw-btn2', disabled: wins.length <= 1, onClick: () => set(['night', 'windows'], wins.filter((_, j) => j !== i)), title: '删掉这个窗口' }, '×'))),
          h('div', { key: 'add', className: 'ttw-hint ttw-pre' }, '每个窗口 = 每天允许醒来的时段，它在里面随机挑一个时刻（整点规律最像机器）。结束写 24:00 = 到午夜；结束比开始早 = 跨午夜。每天醒来总次数最多 6 次。'),
          wins.length < 4 ? h('div', { key: 'addb', style: { marginTop: 8 } }, h('button', { className: 'ttw-btn ttw-btn2', onClick: () => set(['night', 'windows'], [...wins, { start: '12:00', end: '13:00', wakes: 1 }]) }, '+ 添加窗口')) : null,
          h(Row, { label: '今天不想看的概率', hint: '0–0.95。它也有权利不看——掷到了也会写日记说明为什么。' }, h('input', { className: 'ttw-input ttw-n', type: 'number', step: 0.05, min: 0, max: 0.95, value: cfg.night.skipChance, onChange: (e) => set(['night', 'skipChance'], e.target.value === '' ? '' : Number(e.target.value)) })),
          h(Row, { label: '最小唤醒间隔（分钟）', hint: '窗口放不下就少醒几次，而不是把间隔压扁。最低 5。' }, num(['night', 'minGapMin'], { min: 5 })),
          h(Row, { label: '单次醒来看几条', hint: '初筛的候选数；筛完只挑 2–3 条读细。越少越省 token、越不容易被风控。' }, num(['night', 'maxVideos'], { min: 1, max: 10 }))))
      }

      /* —— 分享 —— */
      groups.push(h(Group, { key: 'share', title: '分享（把值得的送给你）' },
        h(Row, { label: '开启', hint: '关掉 = 它只看不说，只写日记。' }, chk(['share', 'enabled'])),
        h(Row, { label: '分享方式（二选一）', hint: '私信：不打扰别人，但需要两个号互相关注（首次要手动互关，插件不会自动关注任何人）。\n评论区 @：公开评论，不需要第二个号，但会在别人的视频底下留言，算在它的账号上。' },
          h('select', { className: 'ttw-select', value: cfg.share.via, onChange: (e) => set(['share', 'via'], e.target.value) }, h('option', { value: 'dm' }, '私信我'), h('option', { value: 'comment' }, '评论区 @ 我'))),
        ch.via === 'none' && ch.reason ? h('div', { key: 'nochan', className: 'ttw-warn' }, '现在没有分享通道：' + ch.reason) : null,
        h(Row, { label: '评分阈值（0–20）', hint: '它给每条打分，不到阈值就是"今天没有值得发的"——这是合法结果。' }, num(['share', 'minScore'], { min: 0, max: 20 })),
        h(Row, { label: '每天上限', hint: '超过 3 条看起来像刷量，平台可能限流。最多 5。' }, num(['share', 'dailyMax'], { min: 0, max: 5 })),
        h(Row, { label: '同一视频几天内只分享一次' }, num(['share', 'sameVideoDays'], { min: 1, max: 90 })),
        h(Row, { label: '沉默衰减（天）', hint: '你连续这么多天没给反馈（点 👍 👎 或跟它聊天），它先少说，再只写日记（日记照写）。' },
          h('div', { className: 'ttw-btns' }, h('input', { className: 'ttw-input ttw-s', type: 'number', min: 1, value: cfg.share.silentAfterDays, onChange: (e) => set(['share', 'silentAfterDays'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', { className: 'ttw-hint', style: { margin: 0 } }, '天 → 变安静；'), h('input', { className: 'ttw-input ttw-s', type: 'number', min: 2, value: cfg.share.silentStopDays, onChange: (e) => set(['share', 'silentStopDays'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', { className: 'ttw-hint', style: { margin: 0 } }, '天 → 不再分享')))))

      /* —— 日记与推送 —— */
      groups.push(h(Group, { key: 'diary', title: '日记与推送' },
        !shared ? h(Row, { key: 'push', label: '推送日记摘要', hint: '关掉 = 它照写两本日记，但不推给你（日记本身不能关）。' }, chk(['diary', 'push'])) : null,
        h(Row, { key: 'notify', label: '推送方式', hint: '每次出海回来，把给你的信摘要推给你（每天最多 3 次）。企业微信 / 飞书 / 钉钉走它们的群机器人（官方支持主动推送，手机装了对应 App 就会提醒）；私信走平台；自建 webhook 走你自己的地址。\n个人微信和 QQ 没有给个人用的官方主动推送接口（社区的微信方案只能回复你先发来的消息），所以这里没有。' },
          h('div', { className: 'ttw-stack' },
            h('select', { className: 'ttw-select', value: cfg.notify.type, onChange: (e) => set(['notify', 'type'], e.target.value) },
              h('option', { value: 'none' }, '不推送'), h('option', { value: 'wecom' }, '企业微信群机器人'), h('option', { value: 'feishu' }, '飞书 / Lark 群机器人'), h('option', { value: 'dingtalk' }, '钉钉群机器人'), h('option', { value: 'webhook' }, '自建 webhook'), h('option', { value: 'dm' }, `私信（走${spec}）`)))),
        pushPreset ? h(Row, { key: 'hook', label: `${pushPreset.label}的地址`, badge: nt.urlSet ? '已保存' : '未设置',
          hint: [
            '这是凭据（地址里带 key，谁拿到都能冒充机器人发消息）：只写入、不回显，存在数据目录的 secrets.json（权限 0600），不进配置文件。',
            pushPreset.hosts ? `只认 ${pushPreset.hosts.join(' / ')} 的 https 地址，例如 ${pushPreset.example}` : '支持 http(s)；会收到 {"text", "source", "fish", "at"} 的 JSON。',
            nt.urlSet ? `当前已保存：${nt.urlHost}（${nt.urlOk ? '和上面选的类型对得上' : '⚠ 和上面选的类型对不上，重新粘一个'}）` : '',
          ].filter(Boolean).join('\n') },
          h('div', { className: 'ttw-stack' },
            h('input', { className: 'ttw-input ttw-wide', type: 'password', autoComplete: 'off', placeholder: nt.urlSet ? '要换地址就粘一个新的' : '粘贴机器人的 Webhook 地址', value: hookUrl, onChange: (e) => setHookUrl(e.target.value) }),
            pushPreset.signs ? h('input', { className: 'ttw-input ttw-wide', type: 'password', autoComplete: 'off', placeholder: nt.secretSet ? '加签密钥已保存（要换就粘新的）' : '加签密钥（机器人开了「加签」才需要，SEC 开头）', value: hookSecret, onChange: (e) => setHookSecret(e.target.value) }) : null,
            h('div', { className: 'ttw-btns' },
              h('button', { className: 'ttw-btn', onClick: saveHook, disabled: !!busy || !hookUrl }, busy === 'hook' ? '保存中…' : '保存地址'),
              h('button', { className: 'ttw-btn ttw-btn2', onClick: testHook, disabled: !!busy || dirty || !nt.urlSet, title: dirty ? '先点最下面的「保存」，测试用的是已保存的设置' : '' }, busy === 'hooktest' ? '发送中…' : '发测试消息'),
              h('button', { className: 'ttw-btn ttw-btn2', onClick: clearHook, disabled: !!busy || !nt.urlSet }, '清除')),
            dirty ? h('div', { className: 'ttw-hint', style: { marginTop: 0 } }, '页面上有没保存的改动：先点最下面的「保存」，再发测试消息。') : null)) : null,
        pushPreset ? h(Row, { key: 'prefix', label: '消息前缀（关键词）', hint: '钉钉 / 飞书的机器人常开着「自定义关键词」校验——消息里没有关键词会被拒。在这里填同一个词，每条消息前面都会带上。不用就留空。' },
          h('input', { className: 'ttw-input', maxLength: 20, value: cfg.notify.prefix || '', onChange: (e) => set(['notify', 'prefix'], e.target.value) })) : null))

      /* —— 请求保护 —— */
      groups.push(h(Group, { key: 'risk', title: '请求保护' },
        h('div', { key: 'usage', className: 'ttw-row' }, h('div', { style: { flexBasis: '100%' } },
          h('div', { className: 'ttw-hint', style: { marginTop: 0 } }, '默认值按"刚注册的小号"定，宁可慢、宁可少说。下限写死在代码里，调不到更激进；你的号够老够干净才考虑调大。'),
          h('table', { className: 'ttw-table', style: { marginTop: 8 } }, h('tbody', null,
            h('tr', null, h('td', null, '今天读取'), h('td', null, `${tr.read.day} / ${tr.read.dayMax}`), h('td', null, '这一小时'), h('td', null, `${tr.read.hour} / ${tr.read.hourMax}`)),
            h('tr', null, h('td', null, '今天写入'), h('td', null, `${tr.write.day} / ${tr.write.dayMax}`), h('td', null, '这一小时'), h('td', null, `${tr.write.hour} / ${tr.write.hourMax}`)))),
          tr.paused ? h('div', { className: 'ttw-err' }, tr.manual ? `需要人工处理：${tr.manual.reason}\n处理好（登录 / 过验证码）之后点下面的「恢复」。插件不会尝试绕过验证。` : `暂停到 ${new Date(tr.until).toLocaleTimeString()}：${tr.reason || ''}`) : null,
          tr.paused ? h('div', { style: { marginTop: 8 } }, h('button', { className: 'ttw-btn', onClick: () => act('resume', () => jpost('/traffic/resume'), '已恢复'), disabled: !!busy }, '恢复')) : null,
          tr.unknownOps.length ? h('div', null, h('div', { className: 'ttw-warn' }, '有「结果不确定」的发送：点了发送但没确认发出去，为防重复已禁止自动重发。请去平台里看一眼，再在这里定案：'),
            tr.unknownOps.map((o) => h('div', { key: o.id, className: 'ttw-btns', style: { marginTop: 6 } }, h('code', { className: 'ttw-hint', style: { margin: 0 } }, o.id), h('button', { className: 'ttw-btn ttw-btn2', onClick: () => act('res', () => jpost('/traffic/resolve', { opId: o.id, outcome: 'confirmed' })), disabled: !!busy }, '已经发出去了'), h('button', { className: 'ttw-btn ttw-btn2', onClick: () => act('res', () => jpost('/traffic/resolve', { opId: o.id, outcome: 'not-sent' })), disabled: !!busy }, '没发出去')))) : null)),
        h(Row, { label: '页面操作最小间隔（毫秒）', hint: '最低 1500。' }, num(['risk', 'minGapMs'], { min: 1500 })),
        h(Row, { label: '读取上限（每小时 / 每天）' }, h('div', { className: 'ttw-btns' }, h('input', { className: 'ttw-input ttw-s', type: 'number', value: cfg.risk.readHourly, onChange: (e) => set(['risk', 'readHourly'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', null, '/'), h('input', { className: 'ttw-input ttw-s', type: 'number', value: cfg.risk.readDaily, onChange: (e) => set(['risk', 'readDaily'], e.target.value === '' ? '' : Number(e.target.value)) }))),
        h(Row, { label: '写入上限（每小时 / 每天）', hint: '私信 / 评论都算写入。' }, h('div', { className: 'ttw-btns' }, h('input', { className: 'ttw-input ttw-s', type: 'number', value: cfg.risk.writeHourly, onChange: (e) => set(['risk', 'writeHourly'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', null, '/'), h('input', { className: 'ttw-input ttw-s', type: 'number', value: cfg.risk.writeDaily, onChange: (e) => set(['risk', 'writeDaily'], e.target.value === '' ? '' : Number(e.target.value)) }))),
        h(Row, { label: '两次写入之间至少隔（秒）', hint: '最低 60。' }, num(['risk', 'writeGapSec'], { min: 60 }))))

      /* —— 登录 —— */
      groups.push(h(Group, { key: 'login', title: `${spec}登录` },
        h(Row, { label: '平台' }, h('select', { className: 'ttw-select', value: cfg.platform, onChange: (e) => set(['platform'], e.target.value) }, Object.entries(st.platforms).map(([k, v]) => h('option', { key: k, value: k }, v)))),
        h(Row, { label: '它自己的账号', hint: '抖音号 / TikTok 用户名（不带 @）。用来判断它是不是你本人——同一个号不能给自己发私信。建议给它单独用一个小号。' }, text(['self', 'handle'], { placeholder: '它的号' })),
        h(Row, { label: login.state === 'done' ? '已登录' : '连接账号', hint: '点「扫码登录」会弹出一个浏览器窗口（你自己的 Chrome / Edge，独立 profile），在里面扫码或输入账号；登录好了自动关。登录态只保存在你本机，插件不碰账号密码，也不读 cookie 的值。' },
          h('div', { className: 'ttw-stack' },
            h('div', { className: 'ttw-btns' },
              h('button', { className: 'ttw-btn', onClick: startLogin, disabled: !!busy }, '扫码登录'),
              h('button', { className: 'ttw-btn ttw-btn2', onClick: detectLogin, disabled: !!busy }, '检测登录'),
              h('button', { className: 'ttw-btn ttw-btn2', onClick: closeLogin, disabled: !!busy }, '关闭窗口')),
            login.text ? h('div', { className: login.state === 'done' ? 'ttw-ok' : 'ttw-hint', style: { marginTop: 0 } }, login.text) : null)),
        h(Row, { label: '浏览器', hint: '默认用本机的 Chrome（找不到再试 Edge）。有头窗口扫码更方便，也不容易被当成自动化。' },
          h('div', { className: 'ttw-stack' },
            h('div', { className: 'ttw-btns' },
              h('select', { className: 'ttw-select', style: { minWidth: 110 }, value: cfg.browser.channel, onChange: (e) => set(['browser', 'channel'], e.target.value) }, [['chrome', 'Chrome'], ['msedge', 'Edge'], ['chromium', 'Chromium']].map(([v, l]) => h('option', { key: v, value: v }, l))),
              h('label', { className: 'ttw-hint', style: { margin: 0, display: 'inline-flex', gap: 6, alignItems: 'center' } }, h('input', { type: 'checkbox', checked: !!cfg.browser.headless, onChange: (e) => set(['browser', 'headless'], e.target.checked) }), '无头')),
            h('input', { className: 'ttw-input ttw-wide', placeholder: '浏览器路径（可选）', value: cfg.browser.executablePath, onChange: (e) => set(['browser', 'executablePath'], e.target.value) })))))

      /* —— 鱼获 —— */
      groups.push(h(Group, { key: 'catches', title: '鱼获' },
        h('div', { key: 'sub', className: 'ttw-hint', style: { marginTop: 0 } }, `读细过 / 分享过的视频。点 👍 / 👎 就是在回应它——它会据此调整往哪偏，也不会觉得你不理它。今天已分享 ${st.shares.today} 条，累计 ${st.shares.total} 条。`),
        st.catches.length ? st.catches.slice(0, 12).map((c) => h('div', { key: c.id, className: 'ttw-row' },
          h('div', null,
            h('div', { className: 'ttw-label' }, c.url && SAFE_LINK.test(c.url) ? h('a', { className: 'ttw-link', href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.title || c.id) : (c.title || c.id),
              h('span', { className: 'ttw-badge' }, c.shared ? (c.via === 'dm' ? '已私信' : '已评论') : c.dry ? '试运行：本来会发' : '读过')),
            h('div', { className: 'ttw-hint' }, [c.author, c.score != null ? `${c.score}/20` : '', new Date(c.at).toLocaleDateString(), ...(c.tags || []).slice(0, 3).map((t) => '#' + t)].filter(Boolean).join(' · ')),
            c.reason ? h('div', { className: 'ttw-hint' }, c.reason) : null),
          h('div', { className: 'ttw-fb ttw-btns' },
            h('button', { 'aria-label': '喜欢', 'data-on': c.feedback === 'like' ? '' : undefined, onClick: () => feedback(c.id, 'like'), disabled: !!busy }, '👍'),
            h('button', { 'aria-label': '不喜欢', 'data-on': c.feedback === 'dislike' ? '' : undefined, onClick: () => feedback(c.id, 'dislike'), disabled: !!busy }, '👎')))) : h('div', { key: 'none', className: 'ttw-hint' }, '还没有鱼获。开启之后，它读细的视频会出现在这里。')))

      /* —— 日记 —— */
      groups.push(h(Group, { key: 'diaryview', title: '日记' },
        h('div', { key: 'tabs', className: 'ttw-btns', style: { marginBottom: 8 } },
          [['owner', '给你的信'], ['private', '它自己的']].map(([k, l]) => h('button', { key: k, className: 'ttw-btn' + (diaryKind === k ? '' : ' ttw-btn2'), onClick: () => setDiaryKind(k) }, l))),
        h('div', { key: 'text', className: 'ttw-out', style: { marginTop: 0 } }, diary || '（还没写过）')))

      /* —— 高级 —— */
      groups.push(h('details', { key: 'adv' },
        h('summary', { className: 'ttw-hint' }, '高级：平台选择器 / 接口覆盖'),
        h('div', { className: 'ttw-hint' }, '平台网页版改版（接口 / 页面结构变了）是常有的事。体检哪一条没过，就在这里用选择器覆盖修它，不用改插件代码。\n格式：{"douyin": {"selectors": {"profileMessage": ["button.new-dm"]}, "api": {"feed": "/aweme/v1/web/new/feed/"}}}。selectors 的候选会插到最前面；api 的值是正则源码。'),
        h('textarea', { className: 'ttw-text', style: { fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12, marginTop: 8 }, value: overrides, onChange: (e) => setOverrides(e.target.value) }),
        h('div', { style: { marginTop: 8 } }, h('button', { className: 'ttw-btn ttw-btn2', onClick: saveOverrides, disabled: !!busy }, '保存覆盖')),
        h('div', { className: 'ttw-hint' }, `配置：${st.paths.config}`), h('div', { className: 'ttw-hint' }, `数据：${st.paths.data}（日记、账本、调试截图都在这里；放一个名叫 STOP 的文件 = 紧急停手）`)))

      return h('div', { className: 'ttw' + (mode === 'guest' ? ' ttw-guest' : '') },
        head,
        mode === 'guest'
          ? h('p', { className: 'ttw-intro' }, '这一块是抖音 / TikTok 的设置，和上面的「养鱼」放在同一页：人设、口味、作息、日记推送共用，登录、分享、请求保护各管各的。两边各有自己的会话和日记。')
          : h('p', { className: 'ttw-intro' }, '让 agent 自己按作息刷抖音 / TikTok、看懂视频、写两本日记，把值得的私信给你、或在评论区 @ 你。所有值写进 ', h('code', null, st.paths.config), '（不含任何凭据）。'),
        ...groups,

        h('div', { className: 'ttw-actions ttw-save' },
          h('button', { className: 'ttw-btn', onClick: save, disabled: !!busy || !dirty }, busy === 'save' ? '保存中…' : '保存'),
          dirty ? h('span', { style: { color: '#ffb020', fontSize: 13 } }, '● 有改动还没保存（改了不点保存 = 没生效 ✗）') : null,
          dirty ? h('button', { className: 'ttw-btn ttw-btn2', onClick: () => setCfg(JSON.parse(saved)) }, '放弃改动') : null,
          h('button', { className: 'ttw-btn ttw-btn2', onClick: runSelftest, disabled: !!busy }, busy === 'selftest' ? '体检中…（约 1 分钟）' : '体检'),
          h('button', { className: 'ttw-btn ttw-btn2', onClick: () => refresh(true), disabled: !!busy }, '重新读取')),

        msg ? h('div', { className: msg.kind === 'ok' ? 'ttw-ok' : msg.kind === 'warn' ? 'ttw-warn' : 'ttw-err' }, msg.text) : null,
        warnings.length ? h('div', { className: 'ttw-warn' }, warnings.join('\n')) : null,
        selftest ? (selftest.checks
          ? h('div', { className: 'ttw-out' }, selftest.checks.map((c) => `${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? '　' + c.detail : ''}`).join('\n') + '\n\n' + (selftest.ok ? '全部通过 ✓' : '有检查没通过：哪一条对不上，去最下面「高级」里用选择器覆盖修一下（平台网页版改版时很常见）。'))
          : h('div', { className: 'ttw-err' }, (selftest.code || '') + ' ' + (selftest.error || ''))) : null,
        h('div', { className: 'ttw-hint' }, '装完先点「体检」：登录 / 推荐流 / 视频详情 / 评论 / 抽帧 / 评论入口 / 私信入口 都 ✅ 再开启；入口检查永远是试运行，不会发任何东西。'))
    }

    /** { a: { b: 1 }, c: 2 } → [[['a','b'],1], [['c'],2]] */
    function flatten(obj, prefix = []) {
      return Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flatten(v, [...prefix, k]) : [[[...prefix, k], v]]))
    }

    const OwnSection = () => h(Panel, { mode: 'own' })

    /* ───────────────────────── 装配 ───────────────────────── */
    const inject = ['slots']

    function apply(ctx) {
      let createRoot = null
      try { createRoot = require('react-dom/client').createRoot } catch { /* 拿不到就没法并进别人的页面：自己开一项 */ }
      const canObserve = typeof ctx.slots.entries === 'function' && typeof ctx.slots.subscribe === 'function'

      let current = null // 当前状态：{ mode, hostId, hostLabel, ownLabel }
      let offOwn = null
      let offGuest = null
      const broken = new Set() // 试过、发现接不进去的「养鱼」页（本次页面生命周期内不再试）

      const leave = () => {
        if (offOwn) { offOwn(); offOwn = null }
        if (offGuest) { offGuest(); offGuest = null }
        current = null
      }
      const reconcile = () => {
        const hosts = Object.fromEntries(Object.entries(HOSTS).filter(([id]) => !broken.has(id)))
        const want = canObserve ? decideMode(ctx.slots.entries('settings.section'), { hosts, canMount: !!createRoot }) : { mode: 'own', ownLabel: LABEL }
        if (current && current.mode === want.mode && current.hostId === want.hostId && current.ownLabel === want.ownLabel) return
        leave()
        current = want
        if (want.mode === 'guest') {
          offGuest = mountGuest({ hostId: want.hostId, hostLabel: want.hostLabel, createRoot, Panel, onBroken: () => { broken.add(want.hostId); sync() } })
        } else {
          offOwn = ctx.slots.inject('settings.section', () =>
            ctx.slots.register({ name: 'settings.section', id: NS, order: 6, label: () => want.ownLabel }, OwnSection),
          'tt-fish: settings section')
        }
      }
      // 登记 / 撤销我们自己那一项会同步触发订阅回调：不能在做到一半时再进来一次（会把刚挂好的东西拆掉）。
      // 嵌套进来的通知只记一笔，等这一轮做完再重新判断一次（判断是幂等的）。
      let reconciling = false
      let again = false
      const sync = () => {
        if (reconciling) { again = true; return }
        reconciling = true
        try { do { again = false; reconcile() } while (again) } finally { reconciling = false }
      }

      ctx.effect(() => {
        sync()
        // 别的插件晚于我们加载 / 之后卸载：登记变了就重新判断（我们自己的登记变化会触发一次，但判断结果不变，不会折腾）
        const off = canObserve ? ctx.slots.subscribe('settings.section', sync) : null
        return () => { if (off) off(); leave() }
      }, 'tt-fish: settings section')
    }

    exports.inject = inject
    exports.apply = apply
    exports.Panel = Panel
    exports.decideMode = decideMode
    exports.mountGuest = mountGuest
    return module.exports
  },
})
