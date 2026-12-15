import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {
  PRESETS, PUSH_TYPES, NOTIFY_TYPES, validateNotifyUrl, clipBytes, dingtalkSign, feishuSign, buildRequest, notifyOwner, notifyTest,
} from '../lib/notify.mjs'
import { readSecrets, writeSecrets, clearNotifySecrets, notifySecretInfo, migrateLegacyNotifyUrl } from '../lib/secrets.mjs'
import { writeConfig, readConfig, sanitizeConfig } from '../lib/config.mjs'
import { createRoutes } from '../lib/routes.mjs'
import { configPath, dataFile } from '../lib/paths.mjs'
import { useTmpHome, at } from './helpers.mjs'

const WECOM = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa'
const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/7f2ab0c1-aaaa-bbbb-cccc-0123456789ab'
const DING = 'https://oapi.dingtalk.com/robot/send?access_token=9f8e7d6c5b4a39281706f5e4d3c2b1a0'
const URLS = { wecom: WECOM, feishu: FEISHU, dingtalk: DING, webhook: 'https://hooks.example.com/dsh?k=abc123' }

const cfgOf = (notify = {}, persona = {}) => sanitizeConfig({ notify, persona }).config

/** 假 fetch：记下请求，按剧本回应 */
function fakeFetch(reply = { status: 200, body: '{"errcode":0,"code":0}' }) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined })
    if (reply instanceof Error) throw reply
    return { status: reply.status, ok: reply.status >= 200 && reply.status < 300, text: async () => reply.body ?? '' }
  }
  impl.calls = calls
  return impl
}

/* ───────── 地址校验：key 只会发给官方域名 ───────── */

test('地址校验：三家预设只认官方域名 + 路径 + 必需参数，且必须 https', () => {
  for (const type of ['wecom', 'feishu', 'dingtalk']) assert.equal(validateNotifyUrl(type, URLS[type]).ok, true, type)
  assert.equal(validateNotifyUrl('feishu', 'https://open.larksuite.com/open-apis/bot/v2/hook/abcdef').ok, true, 'Lark 国际版')
  const bad = {
    wecom: [
      ['http 不行', WECOM.replace('https', 'http')],
      ['域名后缀伪装', 'https://qyapi.weixin.qq.com.evil.com/cgi-bin/webhook/send?key=abc'],
      ['域名放在路径 / 片段里', 'https://evil.com/cgi-bin/webhook/send?key=abc#qyapi.weixin.qq.com'],
      ['带用户名伪装', 'https://qyapi.weixin.qq.com@evil.com/cgi-bin/webhook/send?key=abc'],
      ['路径不对', 'https://qyapi.weixin.qq.com/other?key=abc'],
      ['缺 key', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send'],
      ['带端口', 'https://qyapi.weixin.qq.com:8443/cgi-bin/webhook/send?key=abc'],
      ['填成了钉钉的', DING],
    ],
    feishu: [['缺 token', 'https://open.feishu.cn/open-apis/bot/v2/hook/'], ['域名不对', 'https://open.feishu.evil.com/open-apis/bot/v2/hook/abc']],
    dingtalk: [['缺 access_token', 'https://oapi.dingtalk.com/robot/send'], ['填成了企业微信的', WECOM]],
  }
  for (const [type, cases] of Object.entries(bad)) for (const [why, url] of cases) assert.equal(validateNotifyUrl(type, url).ok, false, `${type}: ${why}`)
  assert.equal(validateNotifyUrl('wecom', '不是网址').ok, false)
  assert.equal(validateNotifyUrl('wecom', undefined).ok, false)
})

test('地址校验：自建 webhook 只要是 http(s) 且不带用户名密码；"none" / "dm" 没有地址这回事', () => {
  assert.equal(validateNotifyUrl('webhook', 'https://hooks.example.com/x').ok, true)
  assert.equal(validateNotifyUrl('webhook', 'http://192.168.1.5:8080/x').ok, true, '家里自建的服务可以是 http')
  assert.equal(validateNotifyUrl('webhook', 'file:///etc/passwd').ok, false)
  assert.equal(validateNotifyUrl('webhook', 'ftp://x.example.com/').ok, false)
  assert.equal(validateNotifyUrl('webhook', 'https://user:pw@hooks.example.com/').ok, false)
  assert.equal(validateNotifyUrl('none', 'https://x.example.com').ok, false)
  assert.equal(validateNotifyUrl('dm', 'https://x.example.com').ok, false)
  assert.deepEqual(NOTIFY_TYPES, ['none', 'dm', 'wecom', 'feishu', 'dingtalk', 'webhook'])
  assert.deepEqual(PUSH_TYPES, ['wecom', 'feishu', 'dingtalk', 'webhook'])
})

/* ───────── 文字、加签、报文 ───────── */

test('按字节截断：不把汉字截成两半；企业微信上限 2000 字节', () => {
  assert.equal(clipBytes('短', 100), '短')
  const clipped = clipBytes('字'.repeat(2000), 2000)
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 2000)
  assert.ok(clipped.endsWith('…'))
  assert.ok(!clipped.includes('�'))
  assert.equal(Buffer.from(clipped, 'utf8').toString('utf8'), clipped, '往返无损')
})

test('加签：钉钉 = urlencode(base64(HMAC-SHA256(key=secret, "毫秒\\nsecret")))；飞书 = base64(HMAC-SHA256(key="秒\\nsecret", 空))', () => {
  const secret = 'SEC1234567890abcdef'
  const ms = 1_700_000_000_123
  const expectDing = encodeURIComponent(crypto.createHmac('sha256', secret).update(`${ms}\n${secret}`).digest('base64'))
  assert.equal(dingtalkSign(secret, ms), expectDing)
  const sec = 1_700_000_000
  assert.equal(feishuSign(secret, sec), crypto.createHmac('sha256', `${sec}\n${secret}`).update('').digest('base64'))
})

test('报文：四种各自的 JSON 形状；钉钉加签进查询串、飞书加签进 body；没有密钥就不带签名', () => {
  const ms = 1_700_000_000_123
  assert.deepEqual(buildRequest('wecom', WECOM, '', '你好', { nowMs: ms }).body, { msgtype: 'text', text: { content: '你好' } })
  assert.deepEqual(buildRequest('feishu', FEISHU, '', '你好', { nowMs: ms }).body, { msg_type: 'text', content: { text: '你好' } })
  const ding = buildRequest('dingtalk', DING, '', '你好', { nowMs: ms })
  assert.deepEqual(ding.body, { msgtype: 'text', text: { content: '你好' } })
  assert.equal(ding.url, DING, '没密钥：地址原样')

  const signedDing = buildRequest('dingtalk', DING, 'SECabcdef123', '你好', { nowMs: ms })
  const u = new URL(signedDing.url)
  assert.equal(u.searchParams.get('access_token'), '9f8e7d6c5b4a39281706f5e4d3c2b1a0')
  assert.equal(u.searchParams.get('timestamp'), String(ms))
  assert.equal(u.searchParams.get('sign'), crypto.createHmac('sha256', 'SECabcdef123').update(`${ms}\nSECabcdef123`).digest('base64'), '解码后就是 base64 的 HMAC')

  const signedFeishu = buildRequest('feishu', FEISHU, 'SECabcdef123', '你好', { nowMs: ms })
  assert.equal(signedFeishu.body.timestamp, String(Math.floor(ms / 1000)))
  assert.equal(signedFeishu.body.sign, feishuSign('SECabcdef123', Math.floor(ms / 1000)))

  const hook = buildRequest('webhook', URLS.webhook, '', '你好', { fish: '阿鱼', nowMs: ms })
  assert.deepEqual(hook.body, { text: '你好', source: 'dsh-tiktok-viewer', fish: '阿鱼', at: new Date(ms).toISOString() })
})

/* ───────── 发送：成败看返回的 errcode / code，不只看 HTTP ───────── */

test('发送：三家各自发到对的地址、不跟重定向；成功返回 { ok, via }', async () => {
  for (const type of ['wecom', 'feishu', 'dingtalk', 'webhook']) {
    const f = fakeFetch()
    const r = await notifyOwner(cfgOf({ type }), '今天挑了两条', { fetchImpl: f, secrets: { url: URLS[type], secret: '' } })
    assert.deepEqual(r, { ok: true, via: type }, type)
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].url, URLS[type], type)
    assert.equal(f.calls[0].init.redirect, 'manual', '带 key 的请求不跟重定向')
    assert.match(f.calls[0].init.headers['content-type'], /application\/json/)
  }
})

test('发送：200 但 errcode / code 非 0 = 失败（key 错了、被风控了都是这样回的）；错误里有原因但没有地址', async () => {
  const cases = [
    ['wecom', '{"errcode":93000,"errmsg":"invalid webhook url"}', /errcode=93000/],
    ['dingtalk', '{"errcode":310000,"errmsg":"keywords not in content"}', /errcode=310000/],
    ['feishu', '{"code":19024,"msg":"Key Words Not Found"}', /code=19024/],
    ['feishu', '{"StatusCode":0}', null],
  ]
  for (const [type, body, expect] of cases) {
    const r = await notifyOwner(cfgOf({ type }), 'hi', { fetchImpl: fakeFetch({ status: 200, body }), secrets: { url: URLS[type], secret: '' } })
    if (expect) { assert.equal(r.ok, false, type); assert.match(r.error, expect); assert.ok(!r.error.includes('qyapi') && !r.error.includes('access_token')) } else assert.equal(r.ok, true)
  }
  const notJson = await notifyOwner(cfgOf({ type: 'wecom' }), 'hi', { fetchImpl: fakeFetch({ status: 200, body: '<html>' }), secrets: { url: WECOM, secret: '' } })
  assert.equal(notJson.ok, false)
  assert.match(notJson.error, /不是 JSON/)
})

test('发送：HTTP 错误 / 重定向（302）/ 连不上都不抛错，如实失败；报错里不出现地址 / key / 密钥', async () => {
  assert.equal((await notifyOwner(cfgOf({ type: 'webhook' }), 'hi', { fetchImpl: fakeFetch({ status: 500 }), secrets: { url: URLS.webhook, secret: '' } })).error, 'HTTP 500')
  const redirected = await notifyOwner(cfgOf({ type: 'wecom' }), 'hi', { fetchImpl: fakeFetch({ status: 302, body: '' }), secrets: { url: WECOM, secret: '' } })
  assert.equal(redirected.ok, false)
  assert.equal(redirected.error, 'HTTP 302')

  const boom = new Error(`connect ECONNREFUSED to ${WECOM} while using SECRETKEY123456`)
  const r = await notifyOwner(cfgOf({ type: 'wecom' }), 'hi', { fetchImpl: fakeFetch(boom), secrets: { url: WECOM, secret: 'SECRETKEY123456' } })
  assert.equal(r.ok, false)
  assert.ok(!r.error.includes('693a91f6') && !r.error.includes('qyapi.weixin.qq.com') && !r.error.includes('SECRETKEY123456'), r.error)
})

test('发送：前缀（钉钉 / 飞书的"关键词"校验）；企业微信按 2000 字节截断；自建 webhook 保持 1000 字截断', async () => {
  const f = fakeFetch()
  await notifyOwner(cfgOf({ type: 'dingtalk', prefix: '养鱼' }), '今天挑了两条', { fetchImpl: f, secrets: { url: DING, secret: '' } })
  assert.equal(f.calls[0].body.text.content, '养鱼 今天挑了两条')
  const g = fakeFetch()
  await notifyOwner(cfgOf({ type: 'wecom' }), '字'.repeat(900), { fetchImpl: g, secrets: { url: WECOM, secret: '' } })
  assert.ok(Buffer.byteLength(g.calls[0].body.text.content, 'utf8') <= 2000)
  const h = fakeFetch({ status: 204, body: '' })
  await notifyOwner(cfgOf({ type: 'webhook' }), '字'.repeat(5000), { fetchImpl: h, secrets: { url: URLS.webhook, secret: '' } })
  assert.equal(h.calls[0].body.text.length, 1000)
})

test('发送：没填地址 / 地址不合这一种 / 没开 → 跳过并说原因；不发任何请求', async () => {
  const f = fakeFetch()
  const none = await notifyOwner(cfgOf({ type: 'wecom' }), 'hi', { fetchImpl: f, secrets: { url: '', secret: '' } })
  assert.equal(none.skipped, 'no-url')
  assert.match(none.hint, /企业微信群机器人/)
  const wrong = await notifyOwner(cfgOf({ type: 'wecom' }), 'hi', { fetchImpl: f, secrets: { url: DING, secret: '' } })
  assert.equal(wrong.skipped, 'bad-url')
  assert.equal((await notifyOwner(cfgOf({ type: 'none' }), 'hi', { fetchImpl: f })).skipped, 'none')
  assert.equal(f.calls.length, 0)
})

test('测试消息：固定文字、带鱼的名字，走同一条通道', async () => {
  const f = fakeFetch()
  const r = await notifyTest(cfgOf({ type: 'wecom' }, { name: '阿鲸' }), { fetchImpl: f, secrets: { url: WECOM, secret: '' } })
  assert.equal(r.ok, true)
  assert.match(f.calls[0].body.text.content, /^【测试】阿鲸 的推送通道通了/)
})

test('真的发出去：对着本地 http 服务（自建 webhook）收到的就是约定的 JSON', async (t) => {
  const seen = []
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => { seen.push(JSON.parse(b)); res.statusCode = 200; res.end('ok') }) })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => { srv.closeAllConnections?.(); srv.close() })
  const r = await notifyOwner(cfgOf({ type: 'webhook' }, { name: '阿鱼' }), '一句话', { secrets: { url: `http://127.0.0.1:${srv.address().port}/h`, secret: '' } })
  assert.deepEqual(r, { ok: true, via: 'webhook' })
  assert.equal(seen[0].text, '一句话')
  assert.equal(seen[0].fish, '阿鱼')
})

/* ───────── 凭据：单独存、0600、不回显、老配置迁移 ───────── */

test('凭据文件：写入后权限 0600；读回规整；只改传了的字段；清除；信息里没有地址', (t) => {
  useTmpHome(t)
  assert.deepEqual(readSecrets(), { notify: { url: '', secret: '' } })
  writeSecrets({ notify: { url: WECOM } })
  writeSecrets({ notify: { secret: 'S3cr3tS3cr3t' } })
  assert.deepEqual(readSecrets(), { notify: { url: WECOM, secret: 'S3cr3tS3cr3t' } }, '后一次不覆盖前一次没传的字段')
  if (process.platform !== 'win32') assert.equal(fs.statSync(dataFile('secrets.json')).mode & 0o777, 0o600)
  const info = notifySecretInfo()
  assert.deepEqual(info, { urlSet: true, urlHost: 'qyapi.weixin.qq.com', secretSet: true })
  assert.ok(!JSON.stringify(info).includes('693a91f6'))
  clearNotifySecrets()
  assert.deepEqual(notifySecretInfo(), { urlSet: false, urlHost: '', secretSet: false })
  fs.writeFileSync(dataFile('secrets.json'), '{ 坏了')
  assert.deepEqual(readSecrets(), { notify: { url: '', secret: '' } }, '文件坏了当没有，不抛')
  fs.writeFileSync(dataFile('secrets.json'), JSON.stringify({ notify: { url: 5, secret: { a: 1 } } }))
  assert.deepEqual(readSecrets(), { notify: { url: '', secret: '' } })
})

test('迁移：老版本放在配置文件里的 webhook 地址 → 搬进 secrets.json，配置里那一项删掉；幂等；不覆盖已有的', (t) => {
  useTmpHome(t)
  fs.mkdirSync(path.dirname(configPath()), { recursive: true })
  fs.writeFileSync(configPath(), JSON.stringify({ owner: { handle: 'o1' }, notify: { type: 'webhook', url: 'https://hooks.example.com/old?k=LEGACYKEY' } }))
  assert.deepEqual(migrateLegacyNotifyUrl(), { migrated: true })
  assert.equal(readSecrets().notify.url, 'https://hooks.example.com/old?k=LEGACYKEY')
  const raw = fs.readFileSync(configPath(), 'utf8')
  assert.ok(!raw.includes('LEGACYKEY'), '配置文件里不再有地址')
  assert.equal(JSON.parse(raw).notify.type, 'webhook', '类型保留')
  assert.equal(JSON.parse(raw).owner.handle, 'o1', '别的配置不动')
  assert.deepEqual(migrateLegacyNotifyUrl(), { migrated: false }, '幂等')

  fs.writeFileSync(configPath(), JSON.stringify({ notify: { type: 'webhook', url: 'https://hooks.example.com/other?k=OTHER' } }))
  migrateLegacyNotifyUrl()
  assert.equal(readSecrets().notify.url, 'https://hooks.example.com/old?k=LEGACYKEY', 'secrets 里已经有了就不覆盖')
  assert.ok(!fs.readFileSync(configPath(), 'utf8').includes('OTHER'))
})

/* ───────── 设置页接口 ───────── */

async function serve(t, { fetchImpl, now } = {}) {
  useTmpHome(t)
  writeConfig({ owner: { handle: 'o1' }, self: { handle: 'f1' } })
  const routes = createRoutes({
    scheduler: { status: () => ({}), invalidate() {}, wakeNow: async () => ({ ok: true }) },
    rpc: { running: false, call: async () => ({ ok: true }) },
    guard: { status: () => ({ paused: false }) },
    now: now ?? (() => at(2026, 10, 26, 21)),
    fetchImpl,
  })
  const srv = http.createServer((req, res) => routes.handle(req, res, new URL(req.url, 'http://x'), new URL(req.url, 'http://x').pathname.replace('/dsh-tt/api', '') || '/'))
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => { srv.closeAllConnections?.(); srv.close() })
  const base = `http://127.0.0.1:${srv.address().port}/dsh-tt/api`
  return async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, body: await r.json() }
  }
}

test('接口：保存地址按当前选的类型校验；错的拒绝；对的存进 secrets，不进配置；返回里只有域名', async (t) => {
  const call = await serve(t)
  assert.match((await call('POST', '/notify/url', { url: WECOM })).body.error, /先在「推送方式」/, '还没选类型')
  await call('POST', '/config', { notify: { type: 'wecom' } })
  const bad = await call('POST', '/notify/url', { url: DING })
  assert.equal(bad.body.ok, false)
  assert.match(bad.body.error, /域名/)
  assert.equal(readSecrets().notify.url, '')
  const ok = await call('POST', '/notify/url', { url: WECOM })
  assert.deepEqual(ok.body, { ok: true, urlSet: true, urlHost: 'qyapi.weixin.qq.com', secretSet: false })
  assert.equal(readSecrets().notify.url, WECOM)
  assert.ok(!fs.readFileSync(configPath(), 'utf8').includes('693a91f6'), '配置文件里没有 key')
  assert.equal((await call('POST', '/notify/url', { url: WECOM, secret: 'xxxxxxxx' })).body.ok, false, '企业微信没有加签')
})

test('接口：钉钉 / 飞书可以带加签密钥；密钥同样不回显', async (t) => {
  const call = await serve(t)
  await call('POST', '/config', { notify: { type: 'dingtalk' } })
  const r = await call('POST', '/notify/url', { url: DING, secret: 'SECabcdef123456' })
  assert.deepEqual(r.body, { ok: true, urlSet: true, urlHost: 'oapi.dingtalk.com', secretSet: true })
  assert.equal(readSecrets().notify.secret, 'SECabcdef123456')
  const s = (await call('GET', '/state')).body
  assert.equal(s.notify.secretSet, true)
  assert.ok(!JSON.stringify(s).includes('SECabcdef123456'))
})

test('接口：/state 的推送信息只有"存了没有 / 哪个域名 / 跟类型对不对得上"，整份状态里找不到地址或 key', async (t) => {
  const call = await serve(t)
  await call('POST', '/config', { notify: { type: 'wecom' } })
  await call('POST', '/notify/url', { url: WECOM })
  let s = (await call('GET', '/state')).body
  assert.equal(s.notify.urlSet, true)
  assert.equal(s.notify.urlHost, 'qyapi.weixin.qq.com')
  assert.equal(s.notify.urlOk, true)
  assert.equal(s.config.notify.url, undefined)
  assert.deepEqual(Object.keys(s.notify.presets).sort(), ['dingtalk', 'feishu', 'webhook', 'wecom'])
  assert.ok(!JSON.stringify(s).includes('693a91f6'), '状态里没有 key')
  await call('POST', '/config', { notify: { type: 'dingtalk' } })
  s = (await call('GET', '/state')).body
  assert.equal(s.notify.urlOk, false, '换成钉钉之后，原来的企业微信地址对不上')
  const cleared = await call('POST', '/notify/clear')
  assert.deepEqual(cleared.body, { ok: true, urlSet: false, urlHost: '', secretSet: false })
})

test('接口：旧客户端提交 notify.url 到 /config 也不会落进配置文件', async (t) => {
  const call = await serve(t)
  await call('POST', '/config', { notify: { type: 'webhook', url: 'https://hooks.example.com/x?k=SNEAKY' } })
  assert.ok(!fs.readFileSync(configPath(), 'utf8').includes('SNEAKY'))
  assert.equal(readConfig().notify.url, undefined)
})

test('接口：发测试消息——走真实通道、返回成败；5 秒内不重复；没开 / 没地址给原因', async (t) => {
  let clock = at(2026, 10, 26, 21)
  const f = fakeFetch()
  const call = await serve(t, { fetchImpl: f, now: () => clock })
  assert.match((await call('POST', '/notify/test')).body.error, /没有开启/)
  await call('POST', '/config', { notify: { type: 'wecom' } })
  clock += 10_000
  assert.match((await call('POST', '/notify/test')).body.error, /还没填/)
  await call('POST', '/notify/url', { url: WECOM })
  clock += 10_000
  const ok = await call('POST', '/notify/test')
  assert.deepEqual(ok.body, { ok: true, via: 'wecom' })
  assert.equal(f.calls.length, 1)
  assert.match(f.calls[0].body.text.content, /推送通道通了/)
  clock += 1000
  assert.match((await call('POST', '/notify/test')).body.error, /刚发过/)
  assert.equal(f.calls.length, 1, '限流时不发请求')
})

test('接口：测试消息失败时把对方的原因带回来，但不带地址', async (t) => {
  let clock = at(2026, 10, 26, 21)
  const call = await serve(t, { fetchImpl: fakeFetch({ status: 200, body: '{"errcode":93000,"errmsg":"invalid webhook url"}' }), now: () => clock })
  await call('POST', '/config', { notify: { type: 'wecom' } })
  await call('POST', '/notify/url', { url: WECOM })
  clock += 10_000
  const r = (await call('POST', '/notify/test')).body
  assert.equal(r.ok, false)
  assert.match(r.error, /errcode=93000/)
  assert.ok(!r.error.includes('693a91f6'))
})

test('各预设的元信息完整：标签 / 示例 / 字节上限；自建 webhook 没有固定域名', () => {
  for (const id of PUSH_TYPES) { const p = PRESETS[id]; assert.ok(p.label && p.example && p.maxBytes > 0, id) }
  assert.equal(PRESETS.webhook.hosts, null)
  assert.ok(PRESETS.wecom.hosts.every((h) => /^[a-z0-9.-]+$/.test(h)))
})
