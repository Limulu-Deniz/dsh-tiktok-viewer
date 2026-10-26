/**
 * dsh-tiktok-viewer —— 浏览器半端：DSH「设置」里的「养鱼」页。
 *
 * client bundle 不是 ESM，是自注册脚本：window.__ModuleLoader__.load({ id, factory })，
 * id 必须等于 package.json 的 name；factory 拿到 require('react')，返回 { inject, apply }。
 * 设置页分区通过 slots.inject('settings.section', ...) 挂进去，跟其它插件的设置页长得一样。
 *
 * 数据流：本页 ⇄ /dsh-tt/api/*（同源 fetch，过 DSH 的信任栅栏）⇄ 宿主插件。
 * 配置类字段是"先改在本地、点保存才落盘"；动作类（放鱼入海 / 登录 / 现在就去游一圈 / 👍👎 / 恢复）立即生效。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tiktok-viewer',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { createElement: h, useState, useEffect, useCallback, useRef, useMemo } = React

    const API = '/dsh-tt/api'
    const NS = 'tt-fish'
    const LABEL = '养鱼·抖音/TikTok'

    /* ───────────────────────── 样式 ───────────────────────── */
    const CSS = `
.ttf{max-width:780px;container-type:inline-size;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:18px;padding-bottom:84px}
.ttf *{box-sizing:border-box}
.ttf-h{font-size:13px;font-weight:600;margin:0 0 6px}
.ttf-sec{display:flex;flex-direction:column;gap:6px;border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25));border-radius:12px;padding:14px 16px}
.ttf-sec>.ttf-title{font-size:14px;font-weight:600;margin:0 0 2px;display:flex;align-items:center;gap:8px}
.ttf-sub{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:18px;margin:0 0 4px}
.ttf-row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px 18px;padding:8px 0;border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));flex-wrap:wrap}
.ttf-row:first-of-type{border-top:none}
.ttf-row>.ttf-lab{flex:1;min-width:180px}
.ttf-label{font-size:13px;line-height:19px}
.ttf-hint{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:11.5px;line-height:17px;margin-top:2px}
.ttf-input,.ttf-select,.ttf-text{background:transparent;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.35));border-radius:7px;color:inherit;font:inherit;font-size:12.5px;padding:0 9px;height:30px;min-width:170px;outline:none}
.ttf-input.w{min-width:260px}.ttf-input.n{min-width:0;width:84px;text-align:center}.ttf-input.s{min-width:0;width:74px;text-align:center}
.ttf-text{height:auto;min-height:90px;padding:8px 9px;line-height:18px;resize:vertical;width:100%;font-family:inherit}
.ttf-input:focus-visible,.ttf-select:focus-visible,.ttf-text:focus-visible{border-color:var(--dsw-alias-brand-primary,#3b82f6)}
.ttf-btn{background:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-label-primary-foreground,#fff);border:none;border-radius:7px;font:inherit;font-size:12.5px;height:30px;padding:0 13px;cursor:pointer;white-space:nowrap}
.ttf-btn.ghost{background:transparent;color:inherit;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.35))}
.ttf-btn.danger{background:#d64545;color:#fff}
.ttf-btn:disabled{opacity:.5;cursor:default}
.ttf-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ttf-sw{flex:none;width:38px;height:22px;border-radius:11px;border:0;cursor:pointer;position:relative;background:rgba(127,127,127,.4);transition:background .15s;padding:0}
.ttf-sw[data-on]{background:var(--dsw-alias-brand-primary,#3b82f6)}
.ttf-sw i{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground,#fff);transition:left .15s;display:block}
.ttf-sw:not([data-on]) i{background:#fff}
.ttf-sw[data-on] i{left:19px}
.ttf-sw:disabled{opacity:.5;cursor:default}
.ttf-chip{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;line-height:16px;padding:2px 9px;border-radius:999px;background:rgba(127,127,127,.14);color:var(--dsw-alias-label-secondary,inherit)}
.ttf-chip.ok{background:rgba(34,197,94,.16);color:#22a55b}.ttf-chip.warn{background:rgba(245,158,11,.18);color:#c98206}.ttf-chip.bad{background:rgba(214,69,69,.16);color:#d64545}
.ttf-msg{font-size:12px;line-height:18px;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,.1);white-space:pre-line;word-break:break-word}
.ttf-msg.bad{background:rgba(214,69,69,.12);color:#d64545}.ttf-msg.good{background:rgba(34,197,94,.12);color:#22a55b}.ttf-msg.warn{background:rgba(245,158,11,.14);color:#c98206}
.ttf-banner{border-radius:12px;padding:10px 14px;font-size:12.5px;line-height:19px;background:rgba(245,158,11,.14);color:#c98206;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}

/* 鱼缸 */
.ttf-tank{position:relative;overflow:hidden;border-radius:16px;padding:16px;display:grid;grid-template-columns:200px 1fr;gap:18px;align-items:center;background:linear-gradient(180deg,rgba(76,170,255,.16),rgba(47,125,225,.06))}
.ttf-fishbox{position:relative;height:150px;display:flex;align-items:center;justify-content:center}
.ttf-fishbox svg{width:100%;height:100%;overflow:visible}
.ttf-swim{animation:ttf-swim 4.2s ease-in-out infinite;transform-origin:80px 50px}
.ttf-tailw{animation:ttf-tail .9s ease-in-out infinite;transform-origin:28px 50px}
.ttf-fin{animation:ttf-fin 1.2s ease-in-out infinite;transform-origin:82px 56px}
.ttf-bub{animation:ttf-rise 3.6s ease-in infinite;opacity:0}
.ttf-bub.b2{animation-delay:1.2s}.ttf-bub.b3{animation-delay:2.4s}
.ttf-slow .ttf-swim{animation-duration:7s}.ttf-slow .ttf-tailw{animation-duration:1.8s}
@keyframes ttf-swim{0%,100%{transform:translateY(0) rotate(-1.5deg)}50%{transform:translateY(-6px) rotate(1.5deg)}}
@keyframes ttf-tail{0%,100%{transform:rotate(-7deg)}50%{transform:rotate(9deg)}}
@keyframes ttf-fin{0%,100%{transform:rotate(0)}50%{transform:rotate(-12deg)}}
@keyframes ttf-rise{0%{transform:translateY(0);opacity:0}15%{opacity:.85}100%{transform:translateY(-46px);opacity:0}}
@media(prefers-reduced-motion:reduce){.ttf-swim,.ttf-tailw,.ttf-fin,.ttf-bub{animation:none}.ttf-bub{opacity:.5}}
.ttf-name{font-size:18px;font-weight:700;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ttf-bar{height:7px;border-radius:4px;background:rgba(127,127,127,.22);overflow:hidden;margin:6px 0 3px}
.ttf-bar>i{display:block;height:100%;background:linear-gradient(90deg,#4aa3f0,#2f7de1);border-radius:4px}
.ttf-kv{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);margin-top:6px}
.ttf-big{display:flex;align-items:center;gap:12px;margin-top:10px;flex-wrap:wrap}

/* 清单 */
.ttf-steps{display:flex;flex-direction:column;gap:6px}
.ttf-step{display:flex;align-items:center;gap:10px;font-size:13px}
.ttf-dot{flex:none;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;background:rgba(127,127,127,.2)}
.ttf-dot.done{background:#22a55b;color:#fff}

/* 表 / 列表 */
.ttf-table{width:100%;border-collapse:collapse;font-size:12px}
.ttf-table td,.ttf-table th{text-align:left;padding:5px 6px;border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));vertical-align:top}
.ttf-win{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
.ttf-tabs{display:flex;gap:4px;padding:3px;border-radius:9px;background:rgba(127,127,127,.12);width:max-content;max-width:100%}
.ttf-tab{border:0;background:transparent;color:inherit;font:inherit;font-size:12.5px;padding:5px 12px;border-radius:7px;cursor:pointer}
.ttf-tab[aria-selected=true]{background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.9));box-shadow:0 1px 2px rgba(0,0,0,.15);font-weight:600}
.ttf-diary{white-space:pre-wrap;font-size:12.5px;line-height:20px;max-height:300px;overflow:auto;padding:10px 12px;border-radius:9px;background:rgba(127,127,127,.09)}
.ttf-pre{white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:17px;word-break:break-all}

/* 鱼获 */
.ttf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px}
.ttf-card{min-width:0;display:flex;flex-direction:column;overflow:hidden;border-radius:12px;border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.05))}
.ttf-cover{width:100%;aspect-ratio:3/4;object-fit:cover;background:rgba(127,127,127,.16);display:block}
.ttf-cover.none{display:flex;align-items:center;justify-content:center;font-size:34px}
.ttf-cb{padding:9px 11px;display:flex;flex-direction:column;gap:5px;min-width:0}
.ttf-ct{font-size:12.5px;font-weight:600;line-height:17px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.ttf-ct a{color:inherit;text-decoration:none}.ttf-ct a:hover{text-decoration:underline}
.ttf-cm{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}
.ttf-cr{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,inherit);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.ttf-fb{display:flex;gap:6px;margin-top:2px}
.ttf-fb button{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.35));background:transparent;border-radius:7px;padding:2px 10px;cursor:pointer;font-size:14px}
.ttf-fb button[data-on]{background:rgba(74,163,240,.22);border-color:#4aa3f0}

.ttf-save{position:sticky;bottom:0;display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 0;margin-top:8px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.25));background:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-layer-1,Canvas))}
@container (max-width:540px){
.ttf-tank{grid-template-columns:1fr}
.ttf-fishbox{height:120px}
.ttf-row>.ttf-lab{min-width:0;flex-basis:100%}
.ttf-input,.ttf-select,.ttf-text,.ttf-input.w{min-width:0;width:100%}
.ttf-input.n,.ttf-input.s{width:78px}
.ttf-grid{grid-template-columns:minmax(0,1fr)}
.ttf-step{align-items:flex-start;flex-wrap:wrap}
}
`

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
    const SAFE_IMG = /^https:\/\//

    const MOOD_TEXT = {
      content: '心情不错',
      hungry: '有点饿——好久没出去游了',
      quiet: '有点安静',
      lonely: '有点孤单',
    }

    /* ───────────────────────── 小鱼 SVG ───────────────────────── */
    // 全是我们自己拼的静态标记（stage / mood 都是固定枚举），不含任何用户输入。
    function fishMarkup(stage, mood) {
      const lonely = mood === 'lonely'
      const c1 = lonely ? '#9db3cc' : stage === 'whale' ? '#4f7fd8' : '#6cc4ff'
      const c2 = lonely ? '#6e86a3' : stage === 'whale' ? '#2c55b0' : '#2f7de1'
      const fin = lonely ? '#7f97b3' : stage === 'whale' ? '#3a67c4' : '#4aa3f0'
      const scale = { fry: 0.55, small: 0.78, fat: 1, whale: 1.12 }[stage] || 1
      const rx = stage === 'fat' ? 58 : stage === 'whale' ? 60 : 50
      const ry = stage === 'fat' ? 36 : stage === 'whale' ? 34 : 30
      const eyeR = stage === 'fry' ? 7 : 5.5
      const eye = mood === 'quiet'
        ? '<path d="M104 42q5 4 10 0" stroke="#1b2a4a" stroke-width="2.6" fill="none" stroke-linecap="round"/>'
        : lonely
          ? '<circle cx="108" cy="42" r="' + eyeR + '" fill="#fff"/><circle cx="109" cy="44" r="2.8" fill="#1b2a4a"/><path d="M108 50q-4 7 0 10q4 -3 0 -10z" fill="#bfe3ff"/>'
          : '<circle cx="108" cy="42" r="' + eyeR + '" fill="#fff"/><circle cx="109.5" cy="42.5" r="3" fill="#1b2a4a"/><circle cx="110.6" cy="41.2" r="1.1" fill="#fff"/>'
      const mouth = mood === 'hungry'
        ? '<ellipse cx="127" cy="55" rx="3.2" ry="4" fill="#1b2a4a"/>'
        : mood === 'content'
          ? '<path d="M120 55q6 6 12 -1" stroke="#1b2a4a" stroke-width="2.2" fill="none" stroke-linecap="round"/>'
          : '<path d="M121 57h9" stroke="#1b2a4a" stroke-width="2.2" fill="none" stroke-linecap="round"/>'
      const blush = mood === 'content' || stage === 'fat' ? '<ellipse cx="104" cy="56" rx="5" ry="3" fill="#ff9aa8" opacity=".55"/>' : ''
      const tail = stage === 'whale'
        ? '<path class="ttf-tailw" d="M30 50C14 36 6 26 4 18c8 2 14 6 18 10c-2 -8 -2 -14 0 -20c8 8 10 18 8 28z" fill="' + c2 + '"/><path class="ttf-tailw" d="M30 52C14 64 6 74 4 82c8 -2 14 -6 18 -10c-2 8 -2 14 0 20c8 -8 10 -18 8 -28z" fill="' + c2 + '"/>'
        : '<path class="ttf-tailw" d="M32 50L6 28Q14 50 6 72Z" fill="' + c2 + '"/>'
      const spout = stage === 'whale' && mood !== 'lonely'
        ? '<g class="ttf-bub" stroke="#bfe3ff" stroke-width="2.4" stroke-linecap="round" fill="none"><path d="M82 20v-10"/><path d="M82 20l-8-7"/><path d="M82 20l8-7"/></g>'
        : ''
      const dorsal = stage === 'whale' ? '' : '<path d="M72 21Q88 4 106 23Q90 26 72 21Z" fill="' + c2 + '"/>'
      const bub = lonely ? '' : mood === 'quiet'
        ? '<circle class="ttf-bub" cx="138" cy="44" r="3" fill="#bfe3ff"/>'
        : '<circle class="ttf-bub" cx="138" cy="44" r="3" fill="#bfe3ff"/><circle class="ttf-bub b2" cx="144" cy="38" r="2.2" fill="#bfe3ff"/><circle class="ttf-bub b3" cx="134" cy="36" r="1.8" fill="#bfe3ff"/>'
      const sleepZ = mood === 'quiet' ? '<text x="118" y="26" font-size="13" fill="#7aa7d9" font-weight="700">z</text><text x="128" y="16" font-size="10" fill="#7aa7d9" font-weight="700">z</text>' : ''
      const hungryDots = mood === 'hungry' ? '<text x="112" y="24" font-size="14" fill="#7aa7d9" font-weight="700">…</text>' : ''
      return '<svg viewBox="0 0 160 100" role="img" aria-label="小鱼"><defs><linearGradient id="ttfb-' + stage + mood + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient></defs>'
        + '<g class="ttf-swim" transform="translate(80 50) scale(' + scale + ') translate(-80 -50)">'
        + tail + dorsal
        + '<ellipse cx="82" cy="50" rx="' + rx + '" ry="' + ry + '" fill="url(#ttfb-' + stage + mood + ')"/>'
        + '<path d="M44 58Q82 84 124 58Q82 72 44 58Z" fill="#e8f6ff" opacity=".78"/>'
        + '<path class="ttf-fin" d="M80 56Q70 76 92 72Q94 62 80 56Z" fill="' + fin + '"/>'
        + eye + mouth + blush + spout + hungryDots + sleepZ
        + '</g>' + bub + '</svg>'
    }

    function Fish({ stage, mood }) {
      return h('span', {
        className: 'ttf-fishbox' + (mood === 'lonely' || mood === 'quiet' ? ' ttf-slow' : ''),
        dangerouslySetInnerHTML: { __html: fishMarkup(stage, mood) },
      })
    }

    /* ───────────────────────── 小组件 ───────────────────────── */
    function Switch({ on, onChange, disabled, label }) {
      return h('button', { type: 'button', className: 'ttf-sw', role: 'switch', 'aria-checked': !!on, 'aria-label': label, 'data-on': on ? '' : undefined, disabled, onClick: () => onChange(!on) }, h('i'))
    }
    const Row = ({ label, hint, children }) => h('div', { className: 'ttf-row' },
      h('div', { className: 'ttf-lab' }, h('div', { className: 'ttf-label' }, label), hint ? h('div', { className: 'ttf-hint' }, hint) : null),
      h('div', null, children))
    const Sec = ({ title, sub, right, children }) => h('section', { className: 'ttf-sec' },
      h('div', { className: 'ttf-title' }, title, right || null), sub ? h('p', { className: 'ttf-sub' }, sub) : null, children)
    const Chip = ({ kind, children }) => h('span', { className: 'ttf-chip' + (kind ? ' ' + kind : '') }, children)
    const Msg = ({ kind, children }) => (children ? h('div', { className: 'ttf-msg' + (kind ? ' ' + kind : '') }, children) : null)

    /** 逗号分隔的列表输入：本地保留文本，失焦 / 输入时同步数组，避免光标乱跳 */
    function ListField({ value, onChange, placeholder }) {
      const [text, setText] = useState((value || []).join('、'))
      const last = useRef(JSON.stringify(value))
      useEffect(() => { if (JSON.stringify(value) !== last.current) { last.current = JSON.stringify(value); setText((value || []).join('、')) } }, [value])
      return h('input', {
        className: 'ttf-input w', value: text, placeholder,
        onChange: (e) => { setText(e.target.value); const arr = listOf(e.target.value); last.current = JSON.stringify(arr); onChange(arr) },
      })
    }

    const ago = (hours) => (hours == null ? '从没出去过' : hours < 1 ? '刚刚出去过' : hours < 48 ? `${hours} 小时前出去过` : `${Math.round(hours / 24)} 天前出去过`)

    /* ───────────────────────── 页面 ───────────────────────── */
    function Section() {
      const [st, setSt] = useState(null)
      const [cfg, setCfg] = useState(null)
      const [saved, setSaved] = useState('')
      const [busy, setBusy] = useState('')
      const [note, setNote] = useState(null) // { kind, text }
      const [login, setLogin] = useState({ state: 'idle', text: '' })
      const [selftest, setSelftest] = useState(null)
      const [diaryKind, setDiaryKind] = useState('owner')
      const [diary, setDiary] = useState('')
      const [persona, setPersona] = useState('')
      const [personaSaved, setPersonaSaved] = useState('')
      const [overrides, setOverrides] = useState('')
      const [warnings, setWarnings] = useState([])
      const loginTimer = useRef(null)
      const dirtyRef = useRef(false)

      const flash = (kind, text) => setNote({ kind, text })

      const refresh = useCallback(async (first) => {
        try {
          const s = await jget('/state')
          setSt(s)
          if (first || !dirtyRef.current) { setCfg(clone(s.config)); setSaved(JSON.stringify(s.config)) }
        } catch (e) { flash('bad', '读取状态失败：' + e.message) }
      }, [])

      useEffect(() => {
        refresh(true)
        jget('/persona').then((p) => { setPersona(p.text || ''); setPersonaSaved(p.text || '') }).catch(() => {})
        jget('/overrides').then((o) => setOverrides(o.text || '{}')).catch(() => {})
        const t = setInterval(() => refresh(false), 10000)
        return () => { clearInterval(t); clearInterval(loginTimer.current) }
      }, [refresh])

      useEffect(() => { jget('/diary?kind=' + diaryKind).then((d) => setDiary(d.text || '')).catch(() => setDiary('')) }, [diaryKind, st && st.fish && st.fish.counters && st.fish.counters.wakes])

      const dirty = !!cfg && JSON.stringify(cfg) !== saved
      dirtyRef.current = dirty
      const set = (path, v) => setCfg((c) => setIn(c, path, v))

      const act = async (key, fn, okText) => {
        setBusy(key); setNote(null)
        try { const r = await fn(); if (r && r.ok === false) flash('bad', r.error || r.hint || ('失败：' + (r.code || ''))); else if (okText) flash('good', okText); return r } catch (e) { flash('bad', e.message) } finally { setBusy(''); refresh(false) }
        return null
      }

      const save = () => act('save', async () => {
        const r = await jpost('/config', cfg)
        setCfg(clone(r.config)); setSaved(JSON.stringify(r.config)); setWarnings(r.warnings || [])
        return r
      }, '已保存 ✓（保存即生效）')

      const setEnabled = (on) => act('enable', async () => {
        if (on && st && !st.config.owner.handle) { flash('warn', '还没填主人的账号：鱼可以先只写日记；想让它分享给你，去「主人与投递」填上。'); }
        const r = await jpost('/config', { enabled: on })
        setCfg((c) => ({ ...c, enabled: r.config.enabled })); setSaved(JSON.stringify({ ...JSON.parse(saved), enabled: r.config.enabled }))
        return r
      }, on ? '鱼已入海 🐟 它会按作息自己醒来' : '已收鱼')

      const setDryRun = (on) => {
        if (!on && !window.confirm('关掉「试运行」之后，鱼会真的发私信 / 评论。\n\n建议先试运行几天，看日记里它挑的东西靠不靠谱、体检全绿，再关。\n确定要关吗？')) return
        act('dry', async () => {
          const r = await jpost('/config', { share: { dryRun: on } })
          setCfg((c) => setIn(c, ['share', 'dryRun'], r.config.share.dryRun)); setSaved(JSON.stringify({ ...JSON.parse(saved), share: { ...JSON.parse(saved).share, dryRun: r.config.share.dryRun } }))
          return r
        }, on ? '已回到试运行：只演练，不真发' : '已切到真发')
      }

      /* 登录：打开窗口 → 轮询登录态 → 好了自动关窗 */
      const checkLogin = async () => {
        const r = await jget('/login/status').catch((e) => ({ ok: false, error: e.message }))
        return r
      }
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

      const wake = () => act('wake', () => jpost('/wake'), '已经叫它去游一圈了：结果会写进日记，稍后刷新看看')
      const toggleStop = () => act('stop', () => jpost('/stop', { stopped: !(st && st.scheduler.stopped) }), st && st.scheduler.stopped ? '已解除紧急停手' : '已紧急停手：鱼不会再被叫醒')
      const feedback = (id, kind) => act('fb', () => jpost('/feedback', { id, kind }))
      const savePersona = () => act('persona', async () => { const r = await jpost('/persona', { text: persona }); setPersonaSaved(persona); return r }, '人设已保存（下次叫醒起生效，取前 3000 字）')
      const saveOverrides = () => act('ovr', async () => { const r = await jpost('/overrides', { text: overrides }); if (r.ok) setWarnings(r.warnings || []); return r }, '覆盖已保存（下一次页面操作起生效）')

      if (!st || !cfg) return h('div', { className: 'ttf' }, h('style', null, CSS), h('div', { className: 'ttf-sub' }, '加载中…'), note ? h(Msg, { kind: note.kind }, note.text) : null)

      const fish = st.fish
      const tr = st.traffic
      const ownerOk = !!cfg.owner.handle
      const nextStage = fish.next
      const pct = nextStage ? Math.min(100, Math.round(((fish.xp - fish.stage.min) / (nextStage.min - fish.stage.min)) * 100)) : 100
      const ch = st.channel
      const steps = [
        { done: login.state === 'done' || selftest?.checks?.some((c) => c.name === '登录态' && c.ok), text: `登录${st.platforms[cfg.platform]}账号（给鱼用的号）`, act: h('button', { className: 'ttf-btn ghost', onClick: startLogin, disabled: !!busy }, '扫码登录') },
        { done: ownerOk, text: '填上你自己的账号（鱼要分享给谁）', act: null },
        { done: !!selftest?.ok, text: '跑一次体检，看每一步能不能走通', act: h('button', { className: 'ttf-btn ghost', onClick: runSelftest, disabled: !!busy }, busy === 'selftest' ? '体检中…' : '体检') },
        { done: cfg.enabled, text: '放鱼入海（建议先保持「试运行」几天）', act: null },
      ]

      return h('div', { className: 'ttf' },
        h('style', null, CSS),

        /* —— 鱼缸 —— */
        h('div', { className: 'ttf-tank' },
          h(Fish, { stage: fish.stage.id, mood: fish.mood }),
          h('div', null,
            h('div', { className: 'ttf-name' }, fish.name, h(Chip, null, fish.stage.label), h(Chip, { kind: fish.mood === 'content' ? 'ok' : fish.mood === 'lonely' ? 'bad' : 'warn' }, MOOD_TEXT[fish.mood])),
            h('div', { className: 'ttf-bar', title: `经验 ${fish.xp}` }, h('i', { style: { width: pct + '%' } })),
            h('div', { className: 'ttf-hint' }, nextStage ? `再 ${nextStage.need} 点经验长成「${nextStage.label}」（被你点赞、分享出去、读细视频都会长）` : '已经是最大的鲸鱼了 🐋'),
            h('div', { className: 'ttf-kv' },
              h('span', null, '🍤 ' + ago(fish.hunger.hours)),
              h('span', null, `🗓 来了 ${fish.ageDays} 天`),
              h('span', null, `📚 读细 ${fish.counters.deepReads} 条`),
              h('span', null, `💌 分享 ${fish.counters.shares} 条`),
              h('span', null, `👍 ${fish.counters.likes} / 👎 ${fish.counters.dislikes}`)),
            fish.silence.band !== 'normal' ? h('div', { className: 'ttf-hint', style: { marginTop: 6 } }, `你已经 ${fish.silence.days} 天没理它了：${fish.silence.band === 'quiet' ? '它会少说话（今天最多分享 1 条）' : '它这几天不会再分享，只写日记'}。给任意一条鱼获点个 👍 / 👎 就算回应。`) : null,
            h('div', { className: 'ttf-big' },
              h(Switch, { on: cfg.enabled, onChange: setEnabled, disabled: !!busy, label: '放鱼入海' }),
              h('b', null, cfg.enabled ? '鱼在海里（按作息自己醒来）' : '鱼在缸里（总开关关着）'),
              h('button', { className: 'ttf-btn ghost', onClick: wake, disabled: !!busy || !cfg.enabled }, '现在就去游一圈'),
              h('button', { className: 'ttf-btn ' + (st.scheduler.stopped ? '' : 'ghost'), onClick: toggleStop, disabled: !!busy }, st.scheduler.stopped ? '解除紧急停手' : '紧急停手')),
            h('div', { className: 'ttf-kv', style: { marginTop: 10 } },
              h(Chip, { kind: ch.via === 'none' ? 'warn' : 'ok' }, ch.via === 'dm' ? `私信 → ${cfg.owner.name || cfg.owner.handle}` : ch.via === 'comment' ? `评论区 ${st.mention}` : '没有分享通道'),
              h(Chip, { kind: cfg.share.dryRun ? 'warn' : 'bad' }, cfg.share.dryRun ? '试运行：只演练不真发' : '真发中'),
              h(Chip, { kind: tr.paused ? 'bad' : 'ok' }, tr.paused ? (tr.manual ? '需要人工处理' : '请求保护暂停中') : '请求保护正常'),
              st.scheduler.next ? h(Chip, null, `下次醒来 ${st.scheduler.next.at}${st.scheduler.next.action === 'skip' ? '（掷到今天不看）' : ''}`) : null,
              st.scheduler.lastError ? h(Chip, { kind: 'bad' }, '上次唤醒失败') : null))),

        note ? h(Msg, { kind: note.kind }, note.text) : null,
        st.scheduler.lastError ? h(Msg, { kind: 'bad' }, '上次叫醒失败：' + st.scheduler.lastError) : null,
        st.scheduler.stopped ? h(Msg, { kind: 'warn' }, '已紧急停手（数据目录里有 STOP 文件）：鱼不会被叫醒，直到你点「解除紧急停手」。') : null,
        cfg.share.dryRun ? h('div', { className: 'ttf-banner' }, h('span', null, '🧪 现在是「试运行」：鱼会走完全部判断和页面流程，但不会真的发私信 / 评论。先看几天日记和鱼获，觉得靠谱再切到真发。'), h('button', { className: 'ttf-btn ghost', onClick: () => setDryRun(false), disabled: !!busy }, '切到真发…')) : h('div', { className: 'ttf-banner' }, h('span', null, '🚨 现在会真的发私信 / 评论。'), h('button', { className: 'ttf-btn ghost', onClick: () => setDryRun(true), disabled: !!busy }, '回到试运行')),
        warnings.length ? h(Msg, { kind: 'warn' }, warnings.join('\n')) : null,

        /* —— 上手清单 —— */
        steps.some((s) => !s.done) ? h(Sec, { title: '先做这几步', sub: '按顺序来，每一步都有 ✓。' },
          h('div', { className: 'ttf-steps' }, steps.map((s, i) => h('div', { key: i, className: 'ttf-step' }, h('span', { className: 'ttf-dot' + (s.done ? ' done' : '') }, s.done ? '✓' : String(i + 1)), h('span', { style: { flex: 1 } }, s.text), !s.done ? s.act : null)))) : null,

        /* —— 账号 —— */
        h(Sec, { title: '账号', sub: '鱼用的是浏览器里登录的号。登录态只保存在你本机的浏览器 profile 里，插件不碰账号密码，也不读 cookie 的值。建议给鱼单独用一个小号。' },
          h(Row, { label: '平台' }, h('select', { className: 'ttf-select', value: cfg.platform, onChange: (e) => set(['platform'], e.target.value) }, Object.entries(st.platforms).map(([k, v]) => h('option', { key: k, value: k }, v)))),
          h(Row, { label: '鱼自己的账号', hint: '抖音号 / TikTok 用户名（不带 @）。用来判断它是不是你本人——同一个号不能给自己发私信。' }, h('input', { className: 'ttf-input', value: cfg.self.handle, placeholder: '鱼的号', onChange: (e) => set(['self', 'handle'], e.target.value) })),
          h(Row, { label: '登录', hint: '点「扫码登录」会弹出一个浏览器窗口，在里面扫码或输入账号。登录好了会自动关闭。' },
            h('div', { className: 'ttf-btns' },
              h('button', { className: 'ttf-btn', onClick: startLogin, disabled: !!busy }, '扫码登录'),
              h('button', { className: 'ttf-btn ghost', onClick: detectLogin, disabled: !!busy }, '检测登录'),
              h('button', { className: 'ttf-btn ghost', onClick: closeLogin, disabled: !!busy }, '关闭窗口'))),
          login.text ? h(Msg, { kind: login.state === 'done' ? 'good' : undefined }, login.text) : null,
          h(Row, { label: '浏览器', hint: '默认用本机的 Chrome（找不到再试 Edge）。有头窗口扫码更方便，也不容易被当成自动化。' },
            h('div', { className: 'ttf-btns' },
              h('select', { className: 'ttf-select', style: { minWidth: 110 }, value: cfg.browser.channel, onChange: (e) => set(['browser', 'channel'], e.target.value) }, [['chrome', 'Chrome'], ['msedge', 'Edge'], ['chromium', 'Chromium']].map(([v, l]) => h('option', { key: v, value: v }, l))),
              h('input', { className: 'ttf-input', placeholder: '浏览器路径（可选）', value: cfg.browser.executablePath, onChange: (e) => set(['browser', 'executablePath'], e.target.value) }),
              h('span', { className: 'ttf-label' }, '无头'), h(Switch, { on: cfg.browser.headless, onChange: (v) => set(['browser', 'headless'], v), label: '无头模式' }))),
          h(Row, { label: '体检', hint: '逐条核对：登录 / 推荐流 / 视频详情 / 评论 / 抽帧 / 评论入口 / 私信入口。入口检查永远是试运行，不会发任何东西。' }, h('button', { className: 'ttf-btn', onClick: runSelftest, disabled: !!busy }, busy === 'selftest' ? '体检中…（约 1 分钟）' : '开始体检')),
          selftest ? (selftest.checks ? h('div', null,
            h('table', { className: 'ttf-table' }, h('tbody', null, selftest.checks.map((c, i) => h('tr', { key: i }, h('td', { style: { width: 20 } }, c.ok ? '✅' : '❌'), h('td', null, c.name), h('td', { className: 'ttf-hint' }, c.detail || ''))))),
            h(Msg, { kind: selftest.ok ? 'good' : 'warn' }, selftest.ok ? '全部通过 ✓' : '有检查没通过：哪一条对不上，去最下面「高级」里用选择器覆盖修一下（平台网页版改版时很常见）。')) : h(Msg, { kind: 'bad' }, (selftest.code || '') + ' ' + (selftest.error || ''))) : null),

        /* —— 主人与投递 —— */
        h(Sec, { title: '主人与投递', sub: '鱼把挑出来的东西送给谁、怎么送。发给谁只由这里决定，模型改不了。' },
          h(Row, { label: '你的账号', hint: '抖音号 / TikTok 用户名（不带 @）。必填，否则鱼没有收件人。' }, h('input', { className: 'ttf-input', value: cfg.owner.handle, placeholder: '你的号', onChange: (e) => set(['owner', 'handle'], e.target.value) })),
          h(Row, { label: '你的昵称', hint: '抖音在评论区 @ 人用昵称；TikTok 用用户名，可以不填。' }, h('input', { className: 'ttf-input', value: cfg.owner.name, onChange: (e) => set(['owner', 'name'], e.target.value) })),
          h(Row, { label: '你的主页链接（可选）', hint: '抖音按昵称找人不太可靠，直接给主页链接最准（必须是平台官网的 https 链接）。' }, h('input', { className: 'ttf-input w', value: cfg.owner.profileUrl, placeholder: 'https://www.douyin.com/user/…', onChange: (e) => set(['owner', 'profileUrl'], e.target.value) })),
          h(Row, { label: '怎么分享', hint: '私信：不打扰别人，需要两个号互相关注（首次要手动互关，插件不会自动关注）。评论区 @：公开评论，不需要第二个号，但会在别人视频底下留言。' },
            h('select', { className: 'ttf-select', value: cfg.share.via, onChange: (e) => set(['share', 'via'], e.target.value) }, h('option', { value: 'dm' }, '私信我'), h('option', { value: 'comment' }, '评论区 @ 我'))),
          ch.via === 'none' && ch.reason ? h(Msg, { kind: 'warn' }, '现在没有分享通道：' + ch.reason) : null,
          h(Row, { label: '分享总开关' }, h(Switch, { on: cfg.share.enabled, onChange: (v) => set(['share', 'enabled'], v), label: '分享总开关' })),
          h(Row, { label: '评分阈值（0–20）', hint: '鱼给每条打分，不到阈值就是"今天没有值得发的"——这是合法结果。' }, h('input', { className: 'ttf-input n', type: 'number', min: 0, max: 20, value: cfg.share.minScore, onChange: (e) => set(['share', 'minScore'], e.target.value === '' ? '' : Number(e.target.value)) })),
          h(Row, { label: '每天最多分享', hint: '超过 3 条看起来像刷量，平台可能限流。最多 5。' }, h('input', { className: 'ttf-input n', type: 'number', min: 0, max: 5, value: cfg.share.dailyMax, onChange: (e) => set(['share', 'dailyMax'], e.target.value === '' ? '' : Number(e.target.value)) })),
          h(Row, { label: '同一视频几天内只分享一次' }, h('input', { className: 'ttf-input n', type: 'number', min: 1, max: 90, value: cfg.share.sameVideoDays, onChange: (e) => set(['share', 'sameVideoDays'], e.target.value === '' ? '' : Number(e.target.value)) })),
          h(Row, { label: '你不理它几天后变安静 / 不再分享', hint: '你连续这么多天没给反馈（点 👍 👎 或跟它聊天），它先少说，再只写日记。' },
            h('div', { className: 'ttf-btns' }, h('input', { className: 'ttf-input s', type: 'number', min: 1, value: cfg.share.silentAfterDays, onChange: (e) => set(['share', 'silentAfterDays'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', null, '天 →'), h('input', { className: 'ttf-input s', type: 'number', min: 2, value: cfg.share.silentStopDays, onChange: (e) => set(['share', 'silentStopDays'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', null, '天'))),
          h(Row, { label: '消息推送', hint: '每次出海回来，把给你的信摘要推给你。私信走平台，webhook 走你自己的地址（飞书 / 钉钉 / 自建）。' },
            h('div', { className: 'ttf-btns' },
              h('select', { className: 'ttf-select', style: { minWidth: 100 }, value: cfg.notify.type, onChange: (e) => set(['notify', 'type'], e.target.value) }, h('option', { value: 'none' }, '不推送'), h('option', { value: 'dm' }, '私信'), h('option', { value: 'webhook' }, 'Webhook')),
              cfg.notify.type === 'webhook' ? h('input', { className: 'ttf-input w', placeholder: 'https://…', value: cfg.notify.url, onChange: (e) => set(['notify', 'url'], e.target.value) }) : null)),
          h(Row, { label: '允许它推送日记摘要' }, h(Switch, { on: cfg.diary.push, onChange: (v) => set(['diary', 'push'], v), label: '推送日记摘要' }))),

        /* —— 作息 —— */
        h(Sec, { title: '作息', sub: '鱼在这些时段里随机挑一个时刻醒来，还有一定概率「今天不想看」——整点规律最像机器。' },
          h('div', null, cfg.night.windows.map((w, i) => h('div', { key: i, className: 'ttf-win' },
            h('input', { className: 'ttf-input s', value: w.start, placeholder: '20:00', onChange: (e) => set(['night', 'windows', i, 'start'], e.target.value) }),
            h('span', null, '到'),
            h('input', { className: 'ttf-input s', value: w.end, placeholder: '24:00', onChange: (e) => set(['night', 'windows', i, 'end'], e.target.value) }),
            h('span', null, '醒'),
            h('input', { className: 'ttf-input s', type: 'number', min: 0, max: 4, value: w.wakes, onChange: (e) => set(['night', 'windows', i, 'wakes'], e.target.value === '' ? '' : Number(e.target.value)) }),
            h('span', null, '次'),
            cfg.night.windows.length > 1 ? h('button', { className: 'ttf-btn ghost', onClick: () => set(['night', 'windows'], cfg.night.windows.filter((_, j) => j !== i)) }, '删除') : null)),
          cfg.night.windows.length < 4 ? h('button', { className: 'ttf-btn ghost', onClick: () => set(['night', 'windows'], [...cfg.night.windows, { start: '12:00', end: '13:00', wakes: 1 }]) }, '+ 加一个时段') : null,
          h('div', { className: 'ttf-hint' }, '结束写 24:00 = 到午夜；结束比开始早 = 跨午夜（如 23:00 到 02:00）。每天醒来总次数最多 6 次。')),
          h(Row, { label: '「今天不想看」的概率', hint: '0–95%。它也有权利不看——掷到了也会写日记说明为什么。' }, h('div', { className: 'ttf-btns' }, h('input', { type: 'range', min: 0, max: 95, step: 5, value: Math.round(cfg.night.skipChance * 100), onChange: (e) => set(['night', 'skipChance'], Number(e.target.value) / 100) }), h('span', null, Math.round(cfg.night.skipChance * 100) + '%'))),
          h(Row, { label: '同一时段两次醒来至少隔（分钟）' }, h('input', { className: 'ttf-input n', type: 'number', min: 5, value: cfg.night.minGapMin, onChange: (e) => set(['night', 'minGapMin'], e.target.value === '' ? '' : Number(e.target.value)) })),
          h(Row, { label: '每次最多看几条', hint: '只读文字、挑 2–3 条读细。越少越省 token、越不容易被风控。' }, h('input', { className: 'ttf-input n', type: 'number', min: 1, max: 10, value: cfg.night.maxVideos, onChange: (e) => set(['night', 'maxVideos'], e.target.value === '' ? '' : Number(e.target.value)) }))),

        /* —— 偏好 —— */
        h(Sec, { title: '你的口味', sub: '用顿号或逗号分隔。你的口味决定它看什么——排序里偏好命中的权重最高，播放量几乎不看。' },
          h(Row, { label: '爱看' }, h(ListField, { value: cfg.preferences.like, onChange: (v) => set(['preferences', 'like'], v), placeholder: '猫咪、修理、冷知识' })),
          h(Row, { label: '不爱看' }, h(ListField, { value: cfg.preferences.dislike, onChange: (v) => set(['preferences', 'dislike'], v), placeholder: '带货、标题党' })),
          h(Row, { label: '关键词（可选）', hint: '填了就用搜索而不是刷首页推荐，一个词一轮。' }, h(ListField, { value: cfg.preferences.keywords, onChange: (v) => set(['preferences', 'keywords'], v), placeholder: '修台灯、猫窝' })),
          fish.learnedTop.length ? h('div', null, h('div', { className: 'ttf-hint' }, '它从你的 👍 / 👎 里学到的：'), h('div', { className: 'ttf-btns', style: { marginTop: 4 } }, fish.learnedTop.map(([k, w]) => h(Chip, { key: k, kind: w > 0 ? 'ok' : 'bad' }, `${w > 0 ? '+' : ''}${w} ${k}`)))) : null),

        /* —— 它是谁 —— */
        h(Sec, { title: '它是谁', sub: '插件不内置任何性格——默认是个中性的小助手。想让它有性格，在这里写。' },
          h(Row, { label: '名字' }, h('input', { className: 'ttf-input', value: cfg.persona.name, onChange: (e) => set(['persona', 'name'], e.target.value) })),
          h(Row, { label: '怎么称呼你', hint: '日记里叫你什么（提示词里一律用「使用者」，除非你写了别的称呼）。' }, h('input', { className: 'ttf-input', value: cfg.persona.ownerTitle, onChange: (e) => set(['persona', 'ownerTitle'], e.target.value) })),
          h(Row, { label: '它怎么自称' }, h('input', { className: 'ttf-input', value: cfg.persona.selfClaim, onChange: (e) => set(['persona', 'selfClaim'], e.target.value) })),
          h('div', null, h('div', { className: 'ttf-label' }, '人设（persona.md）'), h('div', { className: 'ttf-hint', style: { marginBottom: 6 } }, '建议按这个顺序写：我是谁 / 说话（口头禅、哪些词不用）/ 我在意什么 / 我绝不会。只会取前 3000 字，把最重要的写前面。只影响这条鱼。'),
            h('textarea', { className: 'ttf-text', value: persona, onChange: (e) => setPersona(e.target.value), placeholder: '# 我是谁\n一条爱看冷知识的鱼……' }),
            h('div', { className: 'ttf-btns', style: { marginTop: 6 } }, h('button', { className: 'ttf-btn', onClick: savePersona, disabled: !!busy || persona === personaSaved || persona.length > st.persona.max }, '保存人设'), h('span', { className: 'ttf-hint' }, `${persona.length} / ${st.persona.max} 字${persona !== personaSaved ? ' · 有改动没保存' : ''}`)))),

        /* —— 风险保护 —— */
        h(Sec, { title: '请求保护', sub: '默认值按"刚注册的小号"定，宁可慢、宁可少说。下限写死在代码里，调不到更激进。你的号够老够干净才考虑调大。' },
          h('table', { className: 'ttf-table' }, h('tbody', null,
            h('tr', null, h('td', null, '今天读取'), h('td', null, `${tr.read.day} / ${tr.read.dayMax}`), h('td', null, '这一小时'), h('td', null, `${tr.read.hour} / ${tr.read.hourMax}`)),
            h('tr', null, h('td', null, '今天写入'), h('td', null, `${tr.write.day} / ${tr.write.dayMax}`), h('td', null, '这一小时'), h('td', null, `${tr.write.hour} / ${tr.write.hourMax}`)))),
          tr.paused ? h(Msg, { kind: 'bad' }, tr.manual ? `需要人工处理：${tr.manual.reason}\n处理好（登录 / 过验证码）之后点下面的「恢复」。插件不会尝试绕过验证。` : `暂停到 ${new Date(tr.until).toLocaleTimeString()}：${tr.reason || ''}`) : null,
          tr.paused ? h('div', { className: 'ttf-btns' }, h('button', { className: 'ttf-btn', onClick: () => act('resume', () => jpost('/traffic/resume'), '已恢复'), disabled: !!busy }, '恢复')) : null,
          tr.unknownOps.length ? h('div', null, h(Msg, { kind: 'warn' }, '有「结果不确定」的发送：点了发送但没确认发出去，为防重复已禁止自动重发。请去平台里看一眼，再在这里定案：'),
            tr.unknownOps.map((o) => h('div', { key: o.id, className: 'ttf-btns', style: { marginTop: 6 } }, h('code', { className: 'ttf-hint' }, o.id), h('button', { className: 'ttf-btn ghost', onClick: () => act('res', () => jpost('/traffic/resolve', { opId: o.id, outcome: 'confirmed' })), disabled: !!busy }, '已经发出去了'), h('button', { className: 'ttf-btn ghost', onClick: () => act('res', () => jpost('/traffic/resolve', { opId: o.id, outcome: 'not-sent' })), disabled: !!busy }, '没发出去')))) : null,
          h(Row, { label: '页面操作最小间隔（毫秒）', hint: '最低 1500。' }, h('input', { className: 'ttf-input n', type: 'number', min: 1500, value: cfg.risk.minGapMs, onChange: (e) => set(['risk', 'minGapMs'], e.target.value === '' ? '' : Number(e.target.value)) })),
          h(Row, { label: '读取上限（每小时 / 每天）' }, h('div', { className: 'ttf-btns' }, h('input', { className: 'ttf-input s', type: 'number', value: cfg.risk.readHourly, onChange: (e) => set(['risk', 'readHourly'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', null, '/'), h('input', { className: 'ttf-input s', type: 'number', value: cfg.risk.readDaily, onChange: (e) => set(['risk', 'readDaily'], e.target.value === '' ? '' : Number(e.target.value)) }))),
          h(Row, { label: '写入上限（每小时 / 每天）', hint: '私信 / 评论都算写入。' }, h('div', { className: 'ttf-btns' }, h('input', { className: 'ttf-input s', type: 'number', value: cfg.risk.writeHourly, onChange: (e) => set(['risk', 'writeHourly'], e.target.value === '' ? '' : Number(e.target.value)) }), h('span', null, '/'), h('input', { className: 'ttf-input s', type: 'number', value: cfg.risk.writeDaily, onChange: (e) => set(['risk', 'writeDaily'], e.target.value === '' ? '' : Number(e.target.value)) }))),
          h(Row, { label: '两次写入之间至少隔（秒）', hint: '最低 60。' }, h('input', { className: 'ttf-input n', type: 'number', min: 60, value: cfg.risk.writeGapSec, onChange: (e) => set(['risk', 'writeGapSec'], e.target.value === '' ? '' : Number(e.target.value)) }))),

        /* —— 鱼获 —— */
        h(Sec, { title: '鱼获', sub: `读细过 / 分享过的视频。点 👍 / 👎 就是在回应它——它会据此调整往哪偏，也不会觉得你不理它。今天已分享 ${st.shares.today} 条，累计 ${st.shares.total} 条。` },
          st.catches.length ? h('div', { className: 'ttf-grid' }, st.catches.map((c) => h('div', { key: c.id, className: 'ttf-card' },
            c.cover && SAFE_IMG.test(c.cover) ? h('img', { className: 'ttf-cover', src: c.cover, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' }) : h('div', { className: 'ttf-cover none' }, '🎞'),
            h('div', { className: 'ttf-cb' },
              h('div', { className: 'ttf-ct' }, c.url && SAFE_LINK.test(c.url) ? h('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.title || c.id) : (c.title || c.id)),
              h('div', { className: 'ttf-cm' }, [c.author, c.score != null ? `${c.score}/20` : '', new Date(c.at).toLocaleDateString()].filter(Boolean).join(' · ')),
              h('div', { className: 'ttf-btns' }, c.shared ? h(Chip, { kind: 'ok' }, c.via === 'dm' ? '已私信' : '已评论') : c.dry ? h(Chip, { kind: 'warn' }, '试运行：本来会发') : h(Chip, null, '读过'), ...(c.tags || []).slice(0, 2).map((t) => h(Chip, { key: t }, '#' + t))),
              c.reason ? h('div', { className: 'ttf-cr' }, c.reason) : null,
              h('div', { className: 'ttf-fb' }, h('button', { 'aria-label': '喜欢', 'data-on': c.feedback === 'like' ? '' : undefined, onClick: () => feedback(c.id, 'like'), disabled: !!busy }, '👍'), h('button', { 'aria-label': '不喜欢', 'data-on': c.feedback === 'dislike' ? '' : undefined, onClick: () => feedback(c.id, 'dislike'), disabled: !!busy }, '👎')))))) : h('div', { className: 'ttf-hint' }, '还没有鱼获。放鱼入海之后，它读细的视频会出现在这里。')),

        /* —— 日记 —— */
        h(Sec, { title: '日记', sub: '它每次出海回来写两本：一本给你的信，一本给它自己（含"偏好校准"）。' },
          h('div', { className: 'ttf-tabs', role: 'tablist' }, [['owner', '给你的信'], ['private', '它自己的']].map(([k, l]) => h('button', { key: k, className: 'ttf-tab', role: 'tab', 'aria-selected': diaryKind === k, onClick: () => setDiaryKind(k) }, l))),
          h('div', { className: 'ttf-diary' }, diary || '（还没写过）')),

        /* —— 高级 —— */
        h(Sec, { title: '高级', sub: '平台网页版改版（接口 / 页面结构变了）是常有的事。体检哪一条没过，就在这里用选择器覆盖修它，不用改插件代码。' },
          h('div', { className: 'ttf-hint' }, '格式：{"douyin": {"selectors": {"profileMessage": ["button.new-dm"]}, "api": {"feed": "/aweme/v1/web/new/feed/"}}}。selectors 的候选会插到最前面；api 的值是正则源码。'),
          h('textarea', { className: 'ttf-text', style: { fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12 }, value: overrides, onChange: (e) => setOverrides(e.target.value) }),
          h('div', { className: 'ttf-btns' }, h('button', { className: 'ttf-btn ghost', onClick: saveOverrides, disabled: !!busy }, '保存覆盖')),
          h('div', { className: 'ttf-hint' }, `配置：${st.paths.config}`), h('div', { className: 'ttf-hint' }, `数据：${st.paths.data}（日记、账本、调试截图都在这里；放一个名叫 STOP 的文件 = 紧急停手）`)),

        /* —— 保存条 —— */
        h('div', { className: 'ttf-save' },
          h('button', { className: 'ttf-btn', onClick: save, disabled: !!busy || !dirty }, busy === 'save' ? '保存中…' : '保存'),
          dirty ? h('span', { style: { color: '#c98206', fontSize: 13 } }, '● 有改动还没保存（改了不点保存 = 没生效）') : h('span', { className: 'ttf-hint' }, '所有改动都已保存'),
          dirty ? h('button', { className: 'ttf-btn ghost', onClick: () => { setCfg(JSON.parse(saved)) } }, '放弃改动') : null))
    }

    const inject = ['slots']
    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('settings.section', () =>
        ctx.slots.register({ name: 'settings.section', id: NS, order: 6, label: () => LABEL }, Section),
      `tt-fish: settings section`), 'tt-fish: settings section')
    }

    exports.inject = inject
    exports.apply = apply
    exports.Section = Section
    exports.fishMarkup = fishMarkup
    return module.exports
  },
})
