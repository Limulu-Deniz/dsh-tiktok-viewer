import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULTS, sanitizeConfig, readConfig, writeConfig, effectiveShareChannel, mentionText, cleanHandle,
} from '../lib/config.mjs'
import { useTmpHome } from './helpers.mjs'

test('默认配置本身是合法的，且不产生警告', () => {
  const { config, warnings } = sanitizeConfig({})
  assert.deepEqual(warnings, [])
  assert.equal(config.platform, 'douyin')
  assert.equal(config.share.via, 'dm')
  assert.equal(config.share.dailyMax, 3)
  assert.equal(config.browser.headless, false)
})

test('风险参数有下限：手滑或手改文件都关不掉闸门', () => {
  const { config } = sanitizeConfig({ risk: { minGapMs: 0, writeGapSec: 1, writeHourly: 9999, readHourly: -5, writeDaily: 0 } })
  assert.equal(config.risk.minGapMs, 1500)
  assert.equal(config.risk.writeGapSec, 60)
  assert.equal(config.risk.writeHourly, 20)
  assert.equal(config.risk.readHourly, 10)
  assert.equal(config.risk.writeDaily, 1)
})

test('非法数值回到默认值，而不是 NaN', () => {
  const { config } = sanitizeConfig({ night: { skipChance: 'abc', minGapMin: null, maxVideos: 'x' }, share: { minScore: 'hello' } })
  assert.equal(config.night.skipChance, DEFAULTS.night.skipChance)
  assert.equal(config.night.minGapMin, DEFAULTS.night.minGapMin)
  assert.equal(config.night.maxVideos, DEFAULTS.night.maxVideos)
  assert.equal(config.share.minScore, DEFAULTS.share.minScore)
})

test('空值 / 布尔 / 空串不会被悄悄当成 0：回到默认值（尤其不能把分享条数改成 0）', () => {
  for (const bad of [null, '', '  ', true, false, [], {}]) {
    const { config } = sanitizeConfig({ share: { dailyMax: bad, minScore: bad }, night: { minGapMin: bad, maxVideos: bad } })
    assert.equal(config.share.dailyMax, DEFAULTS.share.dailyMax, `dailyMax=${JSON.stringify(bad)}`)
    assert.equal(config.share.minScore, DEFAULTS.share.minScore)
    assert.equal(config.night.minGapMin, DEFAULTS.night.minGapMin)
    assert.equal(config.night.maxVideos, DEFAULTS.night.maxVideos)
  }
  // 真正的 0 仍然有效（比如主动把分享条数设成 0）
  assert.equal(sanitizeConfig({ share: { dailyMax: 0 } }).config.share.dailyMax, 0)
  assert.equal(sanitizeConfig({ share: { dailyMax: '2' } }).config.share.dailyMax, 2)
})

test('分享条数 > 3 允许但警告；> 5 钳到 5', () => {
  const a = sanitizeConfig({ share: { dailyMax: 4 } })
  assert.equal(a.config.share.dailyMax, 4)
  assert.ok(a.warnings.some((w) => w.includes('刷量')))
  assert.equal(sanitizeConfig({ share: { dailyMax: 50 } }).config.share.dailyMax, 5)
})

test('作息窗口：非法的被丢弃，全非法则恢复默认并警告', () => {
  const { config, warnings } = sanitizeConfig({ night: { windows: [{ start: '25:00', end: '26:00' }, { start: 'x', end: 'y' }] } })
  assert.deepEqual(config.night.windows, DEFAULTS.night.windows)
  assert.ok(warnings.some((w) => w.includes('作息窗口无效')))
})

test('作息窗口：24:00 合法，跨午夜合法；每天醒来总次数封顶并给出警告', () => {
  const ok = sanitizeConfig({ night: { windows: [{ start: '23:00', end: '02:00', wakes: 2 }, { start: '20:00', end: '24:00', wakes: 1 }] } })
  assert.equal(ok.config.night.windows.length, 2)
  const many = sanitizeConfig({ night: { windows: [
    { start: '08:00', end: '09:00', wakes: 4 }, { start: '12:00', end: '13:00', wakes: 4 }, { start: '20:00', end: '24:00', wakes: 4 },
  ] } })
  const total = many.config.night.windows.reduce((n, w) => n + w.wakes, 0)
  assert.equal(total, 6)
  assert.ok(many.warnings.some((w) => w.includes('超过上限')))
})

test('窗口数量封顶', () => {
  const windows = Array.from({ length: 9 }, (_, i) => ({ start: `${String(i + 8).padStart(2, '0')}:00`, end: `${String(i + 8).padStart(2, '0')}:30`, wakes: 0 }))
  assert.equal(sanitizeConfig({ night: { windows } }).config.night.windows.length, 4)
})

test('silentAfterDays 必须小于 silentStopDays', () => {
  const { config } = sanitizeConfig({ share: { silentAfterDays: 10, silentStopDays: 5 } })
  assert.ok(config.share.silentAfterDays < config.share.silentStopDays)
})

test('账号：去掉 @ 和空白；平台、通道限定在白名单内', () => {
  assert.equal(cleanHandle('  @some user.name '), 'someuser.name')
  const { config } = sanitizeConfig({ platform: 'weibo', share: { via: 'carrier-pigeon' }, owner: { handle: '@abc' } })
  assert.equal(config.platform, 'douyin')
  assert.equal(config.share.via, 'dm')
  assert.equal(config.owner.handle, 'abc')
})

test('试运行默认开；只有显式写 false 才是真发', () => {
  assert.equal(sanitizeConfig({}).config.share.dryRun, true)
  assert.equal(sanitizeConfig({ share: { dryRun: false } }).config.share.dryRun, false)
  for (const odd of [null, 0, '', 'false', undefined]) {
    assert.equal(sanitizeConfig({ share: { dryRun: odd } }).config.share.dryRun, true, `dryRun=${JSON.stringify(odd)} 不该被当成"真发"`)
  }
})

test('主页链接：只接受平台官网的 https 链接，并去掉查询串；别的一律清空并警告', () => {
  const ok = sanitizeConfig({ platform: 'douyin', owner: { profileUrl: 'https://www.douyin.com/user/MS4wLjAB?from=share&x=1' } })
  assert.equal(ok.config.owner.profileUrl, 'https://www.douyin.com/user/MS4wLjAB')
  assert.deepEqual(ok.warnings, [])
  const tt = sanitizeConfig({ platform: 'tiktok', owner: { profileUrl: 'https://tiktok.com/@me' } })
  assert.equal(tt.config.owner.profileUrl, 'https://tiktok.com/@me')
  for (const bad of ['http://www.douyin.com/user/x', 'https://evil.example/user/x', 'https://www.tiktok.com/@me', 'javascript:alert(1)', 'not a url']) {
    const r = sanitizeConfig({ platform: 'douyin', owner: { profileUrl: bad } })
    assert.equal(r.config.owner.profileUrl, '', bad)
    assert.ok(r.warnings.some((w) => w.includes('主页链接')), bad)
  }
  assert.equal(sanitizeConfig({ owner: { profileUrl: '' } }).config.owner.profileUrl, '')
})

test('推送：类型认这几种，不认识的降级为不推送；前缀截断；老的 notify.url 被丢掉（地址是凭据，不进配置）', () => {
  for (const type of ['none', 'dm', 'wecom', 'feishu', 'dingtalk', 'webhook']) assert.equal(sanitizeConfig({ notify: { type } }).config.notify.type, type)
  assert.equal(sanitizeConfig({ notify: { type: 'wechat-personal' } }).config.notify.type, 'none')
  assert.equal(sanitizeConfig({ notify: { type: 'wecom', prefix: '养鱼'.repeat(30) } }).config.notify.prefix.length, 20)
  const legacy = sanitizeConfig({ notify: { type: 'webhook', url: 'https://example.com/hook?key=SECRET' } }).config
  assert.deepEqual(legacy.notify, { type: 'webhook', prefix: '' })
  assert.ok(!JSON.stringify(legacy).includes('SECRET'))
})

test('会话 id 只保留安全字符', () => {
  assert.equal(sanitizeConfig({ session: { id: '../../etc/x y' } }).config.session.id, '..-..-etc-x-y')
})

test('同号时：私信通道失效并给出原因；评论通道照常', () => {
  const same = sanitizeConfig({ owner: { handle: 'me' }, self: { handle: 'me' } })
  assert.ok(same.warnings.some((w) => w.includes('同一个号')))
  assert.equal(effectiveShareChannel(same.config).via, 'none')
  const viaComment = sanitizeConfig({ owner: { handle: 'me' }, self: { handle: 'me' }, share: { via: 'comment' } })
  assert.equal(effectiveShareChannel(viaComment.config).via, 'comment')
})

test('没填主人 / 关了分享：没有收件人，通道为 none', () => {
  assert.equal(effectiveShareChannel(sanitizeConfig({}).config).via, 'none')
  const off = sanitizeConfig({ owner: { handle: 'a' }, share: { enabled: false } })
  assert.equal(effectiveShareChannel(off.config).via, 'none')
  const ok = sanitizeConfig({ owner: { handle: 'a' }, self: { handle: 'b' } })
  assert.equal(effectiveShareChannel(ok.config).via, 'dm')
})

test('@ 谁：抖音用昵称，TikTok 用用户名', () => {
  const dy = sanitizeConfig({ platform: 'douyin', owner: { handle: 'dy123', name: '小明' } }).config
  assert.equal(mentionText(dy), '@小明')
  const tt = sanitizeConfig({ platform: 'tiktok', owner: { handle: 'ming_01', name: 'Ming' } }).config
  assert.equal(mentionText(tt), '@ming_01')
  assert.equal(mentionText(sanitizeConfig({}).config), '')
})

test('读写：写入前先 sanitize；读出来的永远合法', (t) => {
  useTmpHome(t)
  const w = writeConfig({ risk: { minGapMs: 1 }, owner: { handle: '@x' } })
  assert.equal(w.config.risk.minGapMs, 1500)
  assert.equal(readConfig().owner.handle, 'x')
})
