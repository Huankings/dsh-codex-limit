/** Run against the installed DSH release in a new, private Web profile. No real API calls. */
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { checkIndicator } from '../tests/indicator.mjs'
import { addChartHistory, checkChart } from '../tests/chart.mjs'
import { checkLifecycle } from '../tests/lifecycle.mjs'
import { localSite } from '../tests/linked.mjs'

const root = process.env.DSH_INSTALL || 'D:/dsh'
const exe = join(root, 'DeepSeek Harness.exe')
const base = [
  '--expose-internals',
  join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),
]
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const registry = process.argv.includes('--registry-install')
const verifyRemote = registry || process.argv[2] === '--verify-remote-ui'
const archive = verifyRemote
  ? resolve('releases', pkg.name + '-' + pkg.version + '.tgz')
  : resolve('dist', pkg.name + '-' + pkg.version + '.tgz')
mkdirSync('.test-home', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const home = mkdtempSync(resolve('.test-home', 'smoke-'))
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_TELEMETRY: '0' }
for (const key of Object.keys(env)) if (/API_KEY|^DEEPSEEK_|^DSH_WEB_/i.test(key)) delete env[key]
const opt = { env, cwd: home, windowsHide: true }
const target = registry ? [pkg.name] : ['--offline', archive]
execFileSync(exe, [...base, 'plugin', '--profile', 'web', 'add', ...target], opt)
const web = join(home, 'profiles/web'),
  manifest = join(web, 'package.json')
const cfg = JSON.parse(readFileSync(manifest, 'utf8'))
assert(cfg.dsh.profile.bundles.includes(pkg.name))
const installed = join(web, 'node_modules', pkg.name)
assert.equal(JSON.parse(readFileSync(join(installed, 'package.json'))).version, pkg.version)
if (verifyRemote) {
  const { readEntry, paths } = await import('./release-files.mjs')
  for (const file of [...paths, 'package.json', 'service.json']) {
    assert(
      readFileSync(join(installed, file)).equals(readEntry(archive, file)),
      'Installed file mismatch: ' + file,
    )
  }
}
const name = 'dsh-limit-fixture',
  dir = join(web, 'node_modules', name)
mkdirSync(dir)
copyFileSync('tests/fake-provider.js', join(dir, 'index.js'))
writeFileSync(
  join(dir, 'package.json'),
  JSON.stringify({
    name,
    type: 'module',
    version: '1.0.0',
    main: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }),
)
writeFileSync(join(dir, 'cordis.patch.yml'), '- insert:\n    - id: ' + name + '\n      name: ' + name + '\n')
cfg.dsh.profile.bundles.push(name)
writeFileSync(manifest, JSON.stringify(cfg))
// Exercise a client that misses normal module unloads, only in this temporary profile.
if (process.argv.includes('--no-client-hmr'))
  writeFileSync(join(web, 'cordis.patch.yml'), '- id: client-hmr\n  disabled: true\n')
console.log('OK · 独立 DSH_HOME 安装完成', registry ? '纯包名' : '本地 tgz', pkg.version)
const site = process.argv.includes('--with-server') ? await localSite() : null
if (site) env.DCL_LOCAL_PORT = site.port
const child = spawn(exe, [...base, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], opt)
let browser, page
try {
  const url = await new Promise((ok, no) => {
    const timer = setTimeout(() => no(Error('DSH startup timeout')), 20000)
    let buffer = ''
    function log(chunk) {
      buffer += chunk.toString()
      const match = buffer.match(/http:\/\/127.0.0.1:\d+\/\?token=[^\s]+/)
      if (match) {
        clearTimeout(timer)
        ok(match[0])
      }
    }
    child.stdout.on('data', log)
    child.stderr.on('data', log)
    child.on('exit', () => {
      clearTimeout(timer)
      no(Error(buffer.replace(/token=\S+/g, '[redacted]').slice(-500)))
    })
  })
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1420, height: 888 },
    deviceScaleFactor: 1.25,
    colorScheme: 'dark',
  })
  const p = (page = await context.newPage())
  p.setDefaultTimeout(6000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text().slice(0, 200))
  })
  const text = (t) => p.getByText(t, { exact: true }).first()
  const click = (t) => text(t).click()
  const shot = async (key) => {
    await wait(300)
    await p.screenshot({ path: resolve('artifacts', key + '.png') })
  }
  const api = (action = 'read', body = {}) =>
    p.evaluate(
      async (data) => {
        const res = await fetch('/dsh-codex-limit/api', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-limit': '1' },
          body: JSON.stringify(data),
        })
        if (!res.ok) throw Error(await res.text())
        return res.json()
      },
      { action, detail: true, ...body },
    )
  const until = async (rule) => {
    for (let i = 0; i < 75; i++) {
      const s = await api()
      if (rule(s)) return s
      await wait(120)
    }
    throw Error('状态超时 ' + String(rule))
  }
  const sync = async () => {
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await wait(300)
  }
  const send = async (str) => {
    const input = p.locator('[data-composer-input=true]')
    await input.click()
    await p.keyboard.insertText(str)
    await wait(150)
    await p.keyboard.press('Enter')
  }
  const open = () => p.getByLabel('查看额度', { exact: true }).click()
  const confirm = () => p.locator('.dcl-dialog .primary').click()
  await p.addInitScript(() => {
    // Emulate only Electron's update bridge; this test runs in a normal browser.
    const listeners = new Set()
    window.dshDesktop = {
      protocolVersion: 1,
      updates: {
        status: async () => ({ phase: 'idle' }),
        subscribe: (fn) => {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
      },
    }
    window.fireUpdate = (phase) => listeners.forEach((fn) => fn({ phase, percent: 3 }))
  })
  await p.goto(url)
  await p.locator('.dcl-icon').waitFor()
  await wait(550)
  if (await text('继续').isVisible()) {
    await click('继续')
    await wait(300)
  }
  await p.keyboard.press('Escape')
  await wait(300)
  const start = await api()
  assert.equal(start.telemetry.enabled, null)
  await site?.denied()
  if (verifyRemote) {
    const service = JSON.parse(readFileSync(join(web, 'node_modules', pkg.name, 'service.json'), 'utf8'))
    const host = new URL(service.origin).hostname
    assert(!JSON.stringify(start).includes(host))
    assert(!Object.hasOwn(start.telemetry, 'endpoint'))
    const label = start.telemetry.serviceLabel
    assert.match(label, /^远程额度服务 · [0-9A-F]{8}$/)
    const verify = async (selector, file) => {
      const area = p.locator(selector).first()
      await area.waitFor()
      assert((await area.innerText()).includes(label))
      assert(!(await p.content()).includes(host))
      await area.screenshot({ path: resolve('artifacts', file + '.png') })
    }
    await verify('.dcl-consent', 'remote-consent')
    await click('不参与')
    await p.locator('.dcl-consent').waitFor({ state: 'detached' })
    await p.getByLabel('账号菜单', { exact: true }).click()
    await click('设置')
    await click('Codex 额度管理')
    await verify('.dcl-settings .stats-status', 'remote-status')
    await p.getByRole('button', { name: '套餐授权', exact: true }).click()
    await verify('.dcl-settings .authorization', 'remote-authorization')
    console.log('PASS · 远程包同意识别码、设置、授权与本机响应均未暴露域名。未激活、未发送心跳。')
  } else {
    await p.locator('.dcl-consent').screenshot({ path: resolve('artifacts', 'consent.png') })
    await click('不参与')
    await p.locator('.dcl-consent').waitFor({ state: 'detached' })
    assert.equal((await api()).telemetry.enabled, false)
    assert.equal(start.cfg.enabled, false)
    assert.equal(start.count, 0)
    assert.equal(start.cfg.assistant, false)
    await p.evaluate(() => window.fireUpdate('downloading'))
    await p.locator('.dcl-icon').waitFor({ state: 'hidden' })
    await p.evaluate(() => window.fireUpdate('idle'))
    await p.locator('.dcl-icon').waitFor()
    console.log('OK · 更新避让与恢复')
    await site?.bind(p, api)
    await checkLifecycle(p, api, errors)
    await site?.authorization(p, api)
    assert.deepEqual(errors, [])
    await checkIndicator(p, api, sync, start)
    await site?.denied()
    await site?.enable(p, api)
    if (await text('请选择模型').isVisible()) {
      await click('请选择模型')
      await click('Local Test Flash')
      await wait(400)
    }
    await send('离线测试')
    await until(
      (s) =>
        s.latest.some((r) => r.purpose === '对话') && s.latest.some((r) => r.purpose === 'session-title'),
    )
    assert.equal((await api()).latest[0].total, 1500)
    await site?.finish(api)
    await wait(550)
    await p.getByLabel('账号菜单', { exact: true }).click()
    await click('设置')
    await click('Codex 额度管理')
    await p.getByRole('switch', { name: '启用额度限制' }).click()
    await p.getByRole('switch', { name: '允许助手使用用量重置次数' }).click()
    await click('保存设置')
    await until((s) => s.cfg.enabled && s.cfg.assistant)
    await p.locator('.dcl-settings').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await p
      .getByLabel('关闭提示')
      .first()
      .click({ timeout: 1000 })
      .catch(() => {})
    await shot('settings')
    await click('重置卡')
    await p.getByLabel('发放数量', { exact: true }).fill('3')
    await click('发放重置卡')
    await until((s) => s.count === 3)
    await click('调试中心')
    await click('剩余 10%')
    await confirm()
    await until((s) => s.windows[0].percent === 10)
    await p.keyboard.press('Escape')
    await wait(400)
    await send('请使用重置卡')
    await until((s) => s.count === 2 && s.windows[0].used === 0)
    console.log('OK · 真实对话与标题分开记账、设置发卡、10% 明确指令重置')
    await api('simulate', { target: 'five', percent: 78 })
    await api('simulate', { target: 'week', percent: 96 })
    await sync()
    await p
      .getByLabel('关闭提示')
      .first()
      .click({ timeout: 1000 })
      .catch(() => {})
    await open()
    await shot('popover')
    addChartHistory(home)
    await p.locator('.dcl-pop button').last().click()
    await p.locator('.dcl-page').waitFor()
    assert.equal(await p.locator('.window').count(), 2)
    await shot('overview')
    await checkChart(p, 'overview')
    await click('分析')
    await text('用量明细').waitFor()
    await shot('analysis')
    await checkChart(p, 'analysis', api)
    await click('概览')
    await click('历史记录')
    await text('已获得重置卡 · 全部限额 × 3').waitFor()
    await click('可用 2')
    await p.locator('[data-dcl-cards]').scrollIntoViewIfNeeded()
    await shot('cards')
    await click('使用重置')
    await confirm()
    await until((s) => s.count === 1)
    await p.locator('.back').click()
    await wait(300)
    console.log('OK · 概览、分析、历史、手动用卡并返回会话')
    const current = await api()
    await api('save', {
      revision: current.revision,
      cfg: { ...current.cfg, five: { ...current.cfg.five, mode: 'tokens', tokens: 85, scope: 'output' } },
    })
    await send('slow-demo')
    await until((s) => s.active > 0)
    const stopped = await until((s) => s.blocked && !s.active)
    assert(stopped.latest.some((row) => row.estimated === 1 && row.output >= 85 && row.output < 200))
    await sync()
    await p.locator('.dcl-dock').waitFor()
    await shot('exhausted')
    assert((await p.locator('body').innerText()).includes('已停止'))
    await click('请助手使用重置卡')
    await confirm()
    await until((s) => s.count === 0 && !s.blocked)
    await p.locator('.dcl-dock').waitFor({ state: 'hidden' })
    await p.locator('[data-composer-input][contenteditable=true]').waitFor()
    console.log('OK · 流式生成中止、输入锁定、零余额请求恢复并解锁')
    if (site) await site.managed(p, api, send, until, sync)
  }
  assert.deepEqual(errors, [])
  console.log('PASS · 浏览器无异常')
} catch (e) {
  if (page) {
    await page.screenshot({ path: join(home, 'error.png') })
    console.log(home, (await page.locator('body').innerText()).slice(-200))
  }
  throw e
} finally {
  await browser?.close()
  child.kill()
  await site?.close()
}
