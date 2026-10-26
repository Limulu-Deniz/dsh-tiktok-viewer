import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useTmpHome } from './helpers.mjs'
import { writeConfig } from '../lib/config.mjs'
import { findChrome } from './mock-site.mjs'

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'tt.mjs')
const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 })

test('命令行：help 列出全部命令，退出码 0', (t) => {
  useTmpHome(t)
  const r = run(['help'])
  assert.equal(r.status, 0)
  for (const c of ['login', 'whoami', 'selftest', 'traffic', 'paths']) assert.match(r.stdout, new RegExp(c))
  assert.match(r.stdout, /试运行/)
})

test('命令行：paths 指向 DSH 家目录下的位置（不写进插件目录）', (t) => {
  const root = useTmpHome(t)
  const r = run(['paths'], { TT_FISH_HOME: '', TT_FISH_CONFIG: '' })
  assert.equal(r.status, 0)
  assert.ok(r.stdout.includes(path.join(root, 'tt-fish.config.json')), r.stdout)
  assert.ok(r.stdout.includes(path.join(root, 'tt-fish')), r.stdout)
  assert.match(r.stdout, /platform-overrides\.json/)
})

test('命令行：traffic 不起浏览器就能给出状态', (t) => {
  useTmpHome(t)
  const r = run(['traffic'])
  assert.equal(r.status, 0, r.stderr)
  const st = JSON.parse(r.stdout)
  assert.equal(st.paused, false)
  assert.ok(st.read.hourMax > 0)
})

test('命令行：traffic resolve 找不到的操作报错且退出码非 0', (t) => {
  useTmpHome(t)
  const r = run(['traffic', 'resolve', 'nope', 'confirmed'])
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /找不到/)
})

test('命令行：未知命令给出帮助并以 2 退出', (t) => {
  useTmpHome(t)
  const r = run(['frobnicate'])
  assert.equal(r.status, 2)
  assert.match(r.stdout, /未知命令/)
})

const CHROME = findChrome()
;(CHROME ? test : test.skip)('命令行：whoami 在没登录时退出码 1 并提示怎么办', (t) => {
  useTmpHome(t)
  writeConfig({ browser: { channel: 'chromium', executablePath: CHROME, headless: true } })
  const r = run(['whoami'])
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stdout, /还没登录/)
  assert.match(r.stdout, /扫码登录/)
})
