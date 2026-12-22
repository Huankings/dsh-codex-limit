import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

export async function localSite() {
  const { createApp } = await import('../../dsh-limit-server/api/app.ts')
  let now = Date.now()
  const password = randomUUID()
  const app = await createApp({ testPassword: password, clock: () => now })
  const site = await app.listen({ port: 0, host: '127.0.0.1' })
  const headers = { 'x-dcl-admin': '1', 'content-type': 'application/json' }
  const r = await fetch(site + '/api/admin/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ username: 'admin', password }),
  })
  headers.Cookie = r.headers.get('set-cookie').split(';')[0]
  const get = async (path) => (await fetch(site + '/api/admin/' + path, { headers })).json()
  const post = async (path, body) => {
    const r = await fetch(site + '/api/admin/' + path, {
      headers,
      method: 'POST',
      body: JSON.stringify(body),
    })
    if (!r.ok) throw Error('测试授权操作失败 ' + r.status)
    return r.json()
  }
  const latest = async () => (await get('catalog')).licenses[0]
  async function manage(action, fields = {}) {
    const { id, revision } = await latest()
    await post('licenses/manage', { action, id, revision, ...fields })
  }
  async function settings(page) {
    await page.getByLabel('账号菜单', { exact: true }).click()
    await page.getByText('设置', { exact: true }).first().click()
    await page.getByText('Codex 额度管理', { exact: true }).first().click()
    await page.getByRole('button', { name: '套餐授权', exact: true }).click()
  }
  const stats = async () => (await get('overview')).summary
  const until = async (test) => {
    for (let i = 0; i < 70; i++) {
      if (test(await stats())) return
      await wait(100)
    }
    throw Error('未收到预期统计 ' + JSON.stringify(await stats()))
  }
  return {
    port: new URL(site).port,
    close: () => app.close(),
    async bind(page, api) {
      const before = await api()
      const p = (await get('catalog')).plans.find((x) => x.code === 'plus')
      const issued = await post('licenses', {
        planId: p.id,
        revision: p.revision,
        term: 'trial',
        duration: 1,
        count: 1,
        capacity: 1,
        fallback: 'free',
        note: '隐藏的后台备注',
      })
      const key = issued.keys[0].value
      await settings(page)
      const panel = page.locator('.dcl-settings .authorization')
      const button = (name) => panel.getByRole('button', { name, exact: true })
      const preview = async () => {
        await panel.getByLabel('激活密钥').fill(key)
        await button('验证密钥').click()
        await button('确认激活').waitFor()
        assert.equal((await latest()).user, null)
        assert.equal((await latest()).bindings.length, 0)
      }
      await preview()
      await panel.screenshot({ path: resolve('artifacts', 'license-preview.png') })
      await button('取消预览').click()
      await preview()
      await button('确认激活').click()
      try {
        await panel.getByText('授权激活成功').waitFor()
      } catch (e) {
        console.log('授权界面状态', await panel.locator('[role=status]').allTextContents())
        throw e
      }
      await panel.screenshot({ path: resolve('artifacts', 'license-bound.png') })
      const after = await api()
      assert.equal(after.authorization.info.user, 'U000001')
      for (const k of ['cfg', 'windows', 'count', 'revision', 'telemetry'])
        assert.deepEqual(after[k], before[k])
      for (const secret of [key, '隐藏的后台备注', '"proof"', '"ticket"', '"token"'])
        assert(!JSON.stringify(after).includes(secret))
      await page.keyboard.press('Escape')
      console.log('OK · 预览与取消不分配用户，确认绑定，插件授权独立于本地套餐和统计')
    },
    async authorization(page, api) {
      await settings(page)
      const panel = page.locator('.dcl-settings .authorization')
      const sync = async (label) => {
        await panel.getByRole('button', { name: '同步授权' }).click()
        await panel.getByText(label, { exact: true }).waitFor()
      }
      await panel.getByText('U000001', { exact: true }).waitFor()
      assert.equal((await latest()).bindings.length, 1)
      await manage('pause')
      await sync('已暂停')
      await manage('resume')
      await sync('已激活')
      now += 61000
      await sync('已过期')
      await panel.getByText('免费', { exact: true }).waitFor()
      await panel.screenshot({ path: resolve('artifacts', 'license-expired.png') })
      await manage('update', { capacity: 1, extraDays: 1, note: '', fallback: 'local' })
      await sync('已激活')
      await manage('revoke')
      await sync('已失效')
      await panel.getByText('本地自定义', { exact: true }).waitFor()
      const device = (await latest()).bindings[0].id
      await manage('unbind', { device })
      await sync('本机绑定已解除。')
      assert.equal((await api()).authorization.info, null)
      assert.equal((await latest()).bindings.length, 0)
      await page.keyboard.press('Escape')
      console.log('OK · 重启用保留授权，暂停恢复、到期回退、续期、撤销、管理员解绑')
    },
    async denied() {
      assert.equal((await stats()).total, 0)
    },
    async enable(page, api) {
      const before = await api()
      await page.getByLabel('账号菜单', { exact: true }).click()
      await page.getByText('设置', { exact: true }).first().click()
      await page.getByText('Codex 额度管理', { exact: true }).first().click()
      const toggle = page.getByRole('switch', { name: '参与插件使用统计' })
      await toggle.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(350)
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      await toggle.click()
      await until((s) => s.online === 1 && s.active === 0)
      await page.locator('.stats-status').filter({ hasText: '最近同步' }).waitFor()
      await toggle.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(260)
      await page
        .locator('.dcl-settings .box')
        .filter({ has: toggle })
        .screenshot({ path: resolve('artifacts', 'stats-toggle.png') })
      assert.deepEqual((await api()).windows, before.windows)
      const row = (await get('devices')).items[0]
      assert.equal(row.plugin, pkg.version)
      assert.match(row.harness, /^\d+\./)
      const plan = page.getByLabel('套餐名称', { exact: true })
      await plan.selectOption({ label: '免费' })
      await page.getByText('保存设置', { exact: true }).click()
      await page.getByText('设置已同步', { exact: true }).waitFor()
      assert.equal((await api()).cfg.plan, '免费')
      await page.keyboard.press('Escape')
      await page.getByLabel('查看额度', { exact: true }).click()
      await page.locator('.dcl-pop').getByText(/免费/).waitFor()
      await page.waitForTimeout(200)
      await page.locator('.dcl-pop').screenshot({ path: resolve('artifacts', 'free-plan.png') })
      await page.keyboard.press('Escape')
      console.log('OK · 用户同意后首次心跳、免费套餐及版本同步', row.harness)
    },
    async managed(page, api, send, until, sync) {
      const sleep = (ms) => page.waitForTimeout(ms)
      const restore = await api()
      const p = (await get('catalog')).plans.find((x) => x.code === 'plus')
      const key = (
        await post('licenses', {
          planId: p.id,
          revision: p.revision,
          term: 'permanent',
          count: 1,
          capacity: 1,
          fallback: 'free',
          note: '托管测试',
        })
      ).keys[0]
      await api('grant', { target: 'all', count: 4, expiry: 0 })
      const before = await api()
      const preview = await api('authorization', { op: 'preview', key: key.value })
      await api('authorization', { op: 'activate', id: preview.id })
      await sync()
      await settings(page)
      const btn = (name) => page.getByRole('button', { name, exact: true }).first()
      await btn('开启服务器托管').click()
      assert.equal(await btn('确认开启托管').isDisabled(), true)
      await page.getByLabel('我已了解并自愿接受托管规则').check()
      await btn('确认开启托管').click()
      const active = await until((s) => s.managed && s.count === 2)
      assert.equal(active.windows[0].limit, undefined)
      assert.equal(active.cfg.detailed, false)
      assert.equal(active.cfg.hoverDetails, false)
      assert.equal(await btn('调试中心').count(), 0)
      await btn('显示偏好').click()
      for (const name of ['默认显示详细消耗', '悬浮时显示用量详情', '简化悬浮金额', '简化悬浮 Token 用量'])
        assert.equal(await page.getByRole('switch', { name }).count(), 0)
      await page.locator('.dcl-settings').screenshot({ path: resolve('artifacts', 'managed-settings.png') })
      await btn('重置卡').click()
      await page.getByText('服务器重置卡', { exact: true }).waitFor()
      assert.equal(await btn('发放重置卡').count(), 0)
      await page.keyboard.press('Escape')
      for (const action of ['grant', 'timer', 'simulate', 'reset', 'save', 'clear', 'revoke']) {
        const rejected = await page.request.post(new URL('/dsh-codex-limit/api', page.url()).href, {
          headers: { 'x-dsh-limit': '1', origin: new URL(page.url()).origin },
          data: { action, target: 'all' },
        })
        assert.equal(rejected.status(), 403)
        assert.match((await rejected.json()).error, /服务器托管期间/)
      }
      await sleep(300)
      await send('托管模式测试')
      await until((s) => s.managed && s.windows[0].canReset && !s.active)
      for (const action of ['history', 'stats', 'display']) {
        const denied = await page.request.post(new URL('/dsh-codex-limit/api', page.url()).href, {
          headers: { 'x-dsh-limit': '1', origin: new URL(page.url()).origin },
          data: {
            action,
            days: 7,
            page: 0,
            revision: active.revision,
            preferences: { detailed: true, hoverDetails: true },
          },
        })
        assert([400, 403].includes(denied.status()))
      }
      await btn('查看额度').click()
      const row = page.locator('.dcl-pop .mini').first()
      await row.hover()
      await page.locator('.dcl-tip').waitFor()
      assert(!/已用|¥|Token/.test(await page.locator('.dcl-tip').innerText()))
      const setVisibility = async (hoverDetails, detailed) => {
        const nowPlan = (await get('catalog')).plans.find((x) => x.id === p.id)
        await post('plans', { ...nowPlan, policy: { ...nowPlan.policy, hoverDetails, detailed } })
        await until((s) => s.cfg.hoverDetails === hoverDetails && s.cfg.detailed === detailed)
        await sync()
      }
      await setVisibility(true, false)
      assert.match(await page.locator('.dcl-tip').innerText(), /已用/)
      await setVisibility(false, true)
      assert(!/已用|¥/.test(await page.locator('.dcl-tip').innerText()))
      await page.keyboard.press('Escape')
      await btn('使用情况和计费').click()
      const view = page.locator('.dcl-page')
      const plot = view.locator('.quota-chart .bar')
      const assertPercentOnly = async () => {
        const content = await view.evaluate((el) =>
          [
            el.innerText,
            ...Array.from(
              el.querySelectorAll('[aria-label],[title]'),
              (node) => node.getAttribute('aria-label') || node.title,
            ),
          ].join(' '),
        )
        assert(!/¥|￥|Token|人民币|估算费用|CNY|已使用 [/] 上限/i.test(content), content.slice(0, 500))
        assert.equal(await view.locator('.window .extra').count(), 0)
        assert.equal(await btn('导出统计').count(), 0)
      }
      await plot.first().waitFor()
      assert.equal(await plot.count(), 7)
      await assertPercentOnly()
      const only = await api('percentHistory', { days: 7, page: 0 })
      assert(only.summary.week > 0 && only.summary.five > only.summary.week)
      assert(
        !/"(?:requests|money|total|hit|miss|output|limit|held|rates|usage|cost|token|tokens|id|ref)":/.test(
          JSON.stringify(only),
        ),
      )
      for (const action of ['history', 'stats']) {
        const r = await page.request.post(new URL('/dsh-codex-limit/api', page.url()).href, {
          headers: { 'x-dsh-limit': '1', origin: new URL(page.url()).origin },
          data: { action, days: 7, page: 0 },
        })
        assert.equal(r.status(), 403)
      }
      await setVisibility(false, false)
      await assertPercentOnly()
      await btn('分析').click()
      await view.locator('.share').first().waitFor()
      await assertPercentOnly()
      await view.getByText('5 小时限额', { exact: true }).click()
      await plot.last().hover()
      await assertPercentOnly()
      await btn('30 天').click()
      await page.waitForFunction(() => document.querySelectorAll('.dcl-page .bar').length === 30)
      await btn('24 小时').click()
      await page.waitForFunction(() => document.querySelectorAll('.dcl-page .bar').length === 24)
      await plot.last().hover()
      await assertPercentOnly()
      await btn('上一时段').click()
      await view.getByText('这个时段暂无托管消耗').waitFor()
      await btn('下一时段').click()
      await view.locator('.share').first().waitFor()
      await btn('模型').click()
      await btn('工作区').click()
      await assertPercentOnly()
      await page.locator('.back').click()
      await setVisibility(true, true)
      console.log('OK · 托管概览、分析及悬浮均为百分比，切换权限后仍不返回原始统计或导出，侧栏遵循服务器策略')
      const charged = await until((s) => s.managed && s.windows[0].used > 0 && !s.active)
      assert.equal(charged.windows[0].used, charged.windows[1].used)
      const user = charged.authorization.info.user
      const operation = async (kind, target) => {
        const pre = await post('operations/preview', {
          kind,
          target,
          scope: 'user',
          user,
          reason: '联调公告',
          count: 1,
          days: 1,
        })
        const done = await post('operations/apply', { id: pre.id, confirm: true })
        assert.equal(done.results[0].status, 'success')
      }
      await operation('reset', 'five')
      const reset = await until((s) => s.windows[0].used === 0 && s.windows[1].used > 0)
      assert.equal(reset.count, 2)
      await operation('grant', 'week')
      const granted = await until((s) => s.count === 3)
      await api('use', { id: granted.cards.find((c) => c.target === 'week').id })
      assert.equal((await api()).windows[1].used, 0)
      await operation('notice', 'all')
      await until((s) => s.authorization.info.events[0]?.text === '联调公告')
      await api('management', { operation: 'leave' })
      assert((await api()).authorization.info.management.exitAt > now)
      await api('management', { operation: 'stay' })
      await manage('delete', { confirm: true })
      const local = await until((s) => !s.managed)
      assert.deepEqual(local.windows, before.windows)
      assert.deepEqual(local.cfg, before.cfg)
      assert.deepEqual(local.cards, before.cards)
      assert.equal(local.authorization.info, null)
      assert.equal(restore.count, 0)
      console.log(
        'OK · 托管确认、配置锁定、真实离线模型结算、推送、免卡重置、发卡、用卡、退出撤回及删除密钥后本地恢复',
      )
    },
    async finish(api) {
      await until((s) => s.online === 1 && s.active === 1 && s.total === 1)
      const before = await api()
      await api('telemetry', { enabled: false, expected: true })
      assert.equal((await api()).telemetry.enabled, false)
      now += 90001
      assert.deepEqual(await stats(), { total: 1, online: 0, added: 1, active: 1 })
      await api('save', { revision: before.revision, cfg: { ...before.cfg, plan: 'Pro' } })
      console.log('OK · 调用触发活跃，上报去重、撤回、90 秒转为离线')
    },
  }
}
