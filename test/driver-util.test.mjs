import test from 'node:test'
import assert from 'node:assert/strict'
import { matchesPerson, clamp, jitter, isPublicHttpsUrl } from '../driver/util.mjs'
import { detectRisk, RiskStop } from '../driver/risk.mjs'
import { launchPlan } from '../driver/browser.mjs'
import douyin from '../driver/platforms/douyin.mjs'

/* ───────── 认人：这是"别发给陌生人"的最后一道闸，测得细一点 ───────── */

test('认人：抖音号 / 用户名作为独立片段出现才算', () => {
  const owner = { handle: 'owner1', name: '小明' }
  assert.equal(matchesPerson('小明\nowner1', owner), true)
  assert.equal(matchesPerson('小明 (owner1)', owner), true)
  assert.equal(matchesPerson('抖音号：owner1', owner), true)
  assert.equal(matchesPerson('@owner1', owner), true)
  assert.equal(matchesPerson('/user/x?uid=OWNER1', owner), true, '大小写不敏感')
})

test('认人：抖音号只是别人的前缀 / 后缀 / 子串，不算', () => {
  const owner = { handle: 'owner1', name: '' }
  assert.equal(matchesPerson('owner12', owner), false)
  assert.equal(matchesPerson('myowner1', owner), false)
  assert.equal(matchesPerson('owner1.official', owner), false, '后面接 . 说明是另一个号')
  assert.equal(matchesPerson('not_owner1', owner), false)
})

test('认人：昵称必须整行相等——"小明的朋友"不是"小明"', () => {
  assert.equal(matchesPerson('小明的朋友\nother_user', { name: '小明' }), false)
  assert.equal(matchesPerson('大小明\nsomeone', { name: '小明' }), false)
  assert.equal(matchesPerson('小明\nsomeone', { name: '小明' }), true)
  assert.equal(matchesPerson('@小明', { name: '小明' }), true)
  assert.equal(matchesPerson('小明 · 1.2万粉丝', { name: '小明' }), true, '昵称后面跟着分隔符的统计信息')
})

test('认人：没给任何身份信息 → 谁都不是', () => {
  assert.equal(matchesPerson('小明 owner1', {}), false)
  assert.equal(matchesPerson('小明 owner1', { handle: '', name: '' }), false)
  assert.equal(matchesPerson(undefined, { handle: 'a' }), false)
})

test('认人：抖音号里的正则元字符不会被当成通配', () => {
  assert.equal(matchesPerson('abXcd', { handle: 'ab.cd' }), false)
  assert.equal(matchesPerson('ab.cd', { handle: 'ab.cd' }), true)
  assert.equal(matchesPerson('a+b', { handle: 'a+b' }), true)
  assert.equal(matchesPerson('aab', { handle: 'a+b' }), false)
})

/* ───────── 其它小工具 ───────── */

test('clamp / jitter', () => {
  assert.equal(clamp(50, 1, 10, 5), 10)
  assert.equal(clamp('abc', 1, 10, 5), 5)
  assert.equal(clamp(0, 1, 10, 5), 1)
  for (let i = 0; i < 50; i += 1) {
    const v = jitter(1000, 0.3)
    assert.ok(v >= 700 && v <= 1300)
  }
  assert.equal(jitter(1000, 0.3, () => 0.5), 1000)
})

test('浏览器启动计划：配置的 channel 优先，然后 Edge、Chrome；填了路径就只用路径', () => {
  assert.deepEqual(launchPlan({ channel: 'chrome', executablePath: '' }).map((s) => s.label), ['chrome', 'msedge'])
  assert.deepEqual(launchPlan({ channel: 'msedge', executablePath: '' }).map((s) => s.label), ['msedge', 'chrome'])
  assert.deepEqual(launchPlan({ channel: 'chromium', executablePath: '' }).map((s) => s.label), ['chromium'])
  const plan = launchPlan({ channel: 'chrome', executablePath: '/opt/x/chrome' })
  assert.equal(plan.length, 1)
  assert.equal(plan[0].opts.executablePath, '/opt/x/chrome')
})

/* ───────── 风险检测（用假 page，不开浏览器） ───────── */

const fakePage = ({ url = 'https://www.douyin.com/', visible = [], text = '' } = {}) => ({
  url: () => url,
  locator: (sel) => ({ first: () => ({ isVisible: async () => visible.includes(sel) }) }),
  evaluate: async () => text,
})

test('风险：验证码元素可见 → manual', async () => {
  const r = await detectRisk(fakePage({ visible: ['#captcha_container'] }), douyin)
  assert.equal(r.signal, 'manual')
  assert.match(r.detail, /验证码|滑块/)
})

test('风险：页面文字提示安全验证 → manual；提示频繁 → risk', async () => {
  assert.equal((await detectRisk(fakePage({ text: '请完成安全验证后继续' }), douyin)).signal, 'manual')
  assert.equal((await detectRisk(fakePage({ text: '操作太频繁，请稍后再试' }), douyin)).signal, 'risk')
})

test('风险：被带到登录 / 验证页面 → manual', async () => {
  assert.equal((await detectRisk(fakePage({ url: 'https://www.douyin.com/passport/web/login/' }), douyin)).signal, 'manual')
  assert.equal((await detectRisk(fakePage({ url: 'https://www.tiktok.com/login?redirect=1' }), douyin)).signal, 'manual')
})

test('风险：正常页面 → null；页面正在跳转（evaluate 抛错）也不误报', async () => {
  assert.equal((await detectRisk(fakePage({ text: '今天的推荐视频' }), douyin)).signal, null)
  const flaky = { ...fakePage(), evaluate: async () => { throw new Error('Execution context was destroyed') } }
  assert.equal((await detectRisk(flaky, douyin)).signal, null)
})

test('RiskStop 带信号和默认文案', () => {
  assert.equal(new RiskStop('manual').message, '需要人工处理')
  assert.equal(new RiskStop('risk').signal, 'risk')
  assert.equal(new RiskStop('risk', '自定义').message, '自定义')
})

/* ───────── 字幕地址的 SSRF 防护 ───────── */

test('字幕地址：只放行 https + 公网主机名', () => {
  for (const ok of ['https://v16-webapp.tiktok.com/sub/a.vtt', 'https://cdn.example.com/x.vtt?sig=1']) assert.equal(isPublicHttpsUrl(ok), true, ok)
})

test('字幕地址：http / 本机 / 内网 / IP 字面量 / 奇怪写法一律拒绝', () => {
  const bad = [
    'http://cdn.example.com/a.vtt', 'ftp://cdn.example.com/a.vtt', 'file:///etc/passwd', 'javascript:alert(1)',
    'https://localhost/a.vtt', 'https://foo.localhost/a.vtt', 'https://printer.local/a.vtt', 'https://svc.internal/a.vtt',
    'https://127.0.0.1/a.vtt', 'https://169.254.169.254/latest/meta-data/', 'https://10.0.0.5/a.vtt', 'https://192.168.1.1/a.vtt',
    'https://[::1]/a.vtt', 'https://[fe80::1]/a.vtt', 'https://0x7f000001/a.vtt', 'https://2130706433/a.vtt',
    'https://intranet/a.vtt', '', 'not a url', undefined, null,
  ]
  for (const u of bad) assert.equal(isPublicHttpsUrl(u), false, String(u))
})
