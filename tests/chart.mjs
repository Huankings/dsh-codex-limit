import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

// Fixture history goes only into the new smoke profile, never the desktop ledger.
export function addChartHistory(home) {
  assert(home.startsWith(resolve('.test-home', 'smoke-')))
  const db = new DatabaseSync(join(home, 'dsh-codex-limit', 'ledger.sqlite'))
  try {
    const insert = db.prepare('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    const now = Date.now()
    const label = [
      ['聊天', '用户消息', '桌面端', 'deepseek-flash'],
      ['子智能体', '子智能体', '子智能体', 'deepseek-v4-pro'],
      ['自动化任务', '已安排的跟进', '自动化任务', 'deepseek-flash'],
      ['侧边会话', '继续执行的任务', '网页端', 'deepseek-flash'],
      ['上下文压缩', '上下文压缩', '后台服务', 'deepseek-flash'],
      ['自动授权审查', '自动授权审查', '后台服务', 'deepseek-v4-pro'],
    ]
    const meta = db.prepare('INSERT INTO usage_meta(request,feature,initiated,surface) VALUES(?,?,?,?)')
    for (let day = 0; day < 41; day++) {
      if (day === 4) continue
      const count = [4, 8, 5, 3, 0, 6, 2][day] ?? 1 + ((day * 17) % 9)
      for (let j = 0; j < count; j++) {
        const at = now - (day * 24 + 1.5 + j * 3) * 3600000
        const [feature, initiated, surface, model] = label[[0, 0, 1, 0, 2, 0, 1, 3, 4, 5][(j + day * 2) % 10]]
        insert.run(
          'chart-' + day + '-' + j,
          at,
          '示例会话 ' + (1 + (day % 4)),
          '示例工作区',
          model,
          '对话',
          82000,
          60000,
          20000,
          2000,
          100000000,
          0,
          0,
        )
        meta.run('chart-' + day + '-' + j, feature, initiated, surface)
      }
    }
  } finally {
    db.close()
  }
}

export async function checkChart(page, section, api) {
  const root = page.locator('.dcl-page .chart')
  const plot = root.locator('.bars')
  const bars = plot.locator('.bar')
  const value = root.locator('.chart-value')
  const caption = root.locator('.chart-caption')
  const capture = async (name) => {
    await page.waitForTimeout(150)
    await root.screenshot({ path: resolve('artifacts', name + '.png') })
  }
  await plot.waitFor()
  await root.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(300)
  assert.equal(await page.locator('.dcl [title], .dcl[title]').count(), 0)
  assert.equal(await bars.count(), 7)
  if (section === 'analysis') {
    await checkAnalysis(page, api, root, bars, plot, value, caption, capture)
    return
  }
  const total = await value.textContent()
  await bars.nth(0).hover({ position: { x: 1, y: 2 } })
  assert.equal(await value.textContent(), '¥0.20')
  assert.match(await caption.textContent(), /月.*日.*:.* – .*:.*2 次请求 · 164,000 Token/)
  const first = await caption.textContent()
  const bounds = await plot.boundingBox()
  for (const [i, expected] of [
    [1, '¥0.60'],
    [2, '¥0.00'],
    [4, '¥0.50'],
  ]) {
    await page.mouse.move(bounds.x + ((i + 0.5) * bounds.width) / 7, bounds.y + 6)
    await page.waitForTimeout(50)
    assert.equal(await value.textContent(), expected)
    assert.equal(await bars.nth(i).getAttribute('aria-selected'), 'true')
    assert.equal(await plot.locator('[aria-selected=true]').count(), 1)
    assert.notEqual(await caption.textContent(), first)
    assert.equal((await plot.boundingBox()).y, bounds.y)
  }
  assert.equal(await page.locator('.dcl-tip').count(), 0)
  if (section === 'overview') await capture('chart-hover')
  await page.mouse.move(bounds.x + 40, bounds.y - 16)
  assert.equal(await value.textContent(), total)
  assert.match(await caption.textContent(), /过去 7 天合计/)
}

async function checkAnalysis(page, api, root, bars, plot, value, caption, capture) {
  const view = page.locator('.analysis')
  const choose = async (label) => view.getByText(label, { exact: true }).first().click()
  const data = await api('history', { days: 7, page: 0 })
  assert(
    data.data.some((r) => r.initiated === '用户消息' && r.model === 'deepseek-flash' && r.surface === '网页端'),
  )
  assert(data.data.some((r) => r.feature === '聊天标题'))
  const legend = view.locator('.share-name')
  const options = view.locator('.group-picker > button')
  const select = async (key) => {
    await options.click()
    if (key === '按模型') await captureMenu()
    await view.getByRole('menuitemradio', { name: key }).click()
    assert.equal(await options.textContent(), key)
  }
  async function captureMenu() {
    await page.waitForTimeout(180)
    await page.screenshot({ path: resolve('artifacts', 'history-menu.png') })
  }
  const range = page.locator('.period-nav > span')
  const original = await range.textContent()
  await view
    .locator('h2')
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(200)
  await page.mouse.move(50, 40)
  assert.equal(await options.textContent(), '按功能')
  assert((await legend.allTextContents()).includes('聊天'))
  assert(await view.locator('.share-list').evaluate((el) => el.scrollHeight > el.clientHeight))
  assert(await view.locator('.stack').evaluateAll((nodes) => nodes.some((n) => n.children.length > 1)))
  const expected = data.data.filter((r) => r.slot === 4).reduce((n, r) => n + r.money, 0)
  await bars.nth(4).hover()
  assert.equal(
    await value.textContent(),
    '¥' + (expected / 1e9).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 }),
  )
  assert.equal(await view.locator('[aria-selected=true]').count(), 1)
  assert.match(await caption.textContent(), /月.*日/)
  await page.mouse.move(50, 40)
  await page.waitForTimeout(150)
  await page.screenshot({ path: resolve('artifacts', 'history-feature.png') })
  await select('按模型')
  assert.deepEqual((await legend.allTextContents()).sort(), ['deepseek-flash', 'deepseek-v4-pro'])
  await capture('history-model')
  await select('按界面')
  assert((await legend.allTextContents()).includes('网页端'))
  await select('按轮次发起方式')
  assert((await legend.allTextContents()).includes('已安排的跟进'))
  await capture('history-trigger')
  await root.getByText('Token', { exact: true }).click()
  await bars.nth(3).hover()
  const n = data.data.filter((r) => r.slot === 3).reduce((n, r) => n + r.total, 0)
  assert.equal(await value.textContent(), n.toLocaleString('zh-CN') + ' Token')
  await plot.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  assert.equal(await bars.nth(1).getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Escape')
  assert.match(await caption.textContent(), /合计/)
  const next = page.getByRole('button', { name: '下一时段' })
  const prev = page.getByRole('button', { name: '上一时段' })
  await view
    .locator('h2')
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await page.waitForTimeout(240)
  const navTop = (await prev.boundingBox()).y
  assert(navTop > 65 && navTop < 300)
  assert(await next.isDisabled())
  await prev.click()
  await page.waitForFunction(
    (o) =>
      document.querySelector('.period-nav > span')?.textContent &&
      document.querySelector('.period-nav > span').textContent !== o,
    original,
  )
  assert(await next.isEnabled())
  assert(
    Math.abs((await prev.boundingBox()).y - navTop) < 2,
    '翻页定位 ' + navTop + ' -> ' + (await prev.boundingBox()).y,
  )
  await next.click()
  await view.getByText(original, { exact: true }).waitFor()
  for (const [label, count] of [
    ['24 小时', 24],
    ['30 天', 30],
    ['7 天', 7],
  ]) {
    await choose(label)
    await plot.waitFor()
    assert(
      Math.abs((await prev.boundingBox()).y - navTop) < 2,
      label + ' 定位 ' + navTop + ' -> ' + (await prev.boundingBox()).y,
    )
    assert.equal(await bars.count(), count)
    const index = count === 24 ? 13 : count - 2
    await bars.nth(index).hover()
    assert.equal(await bars.nth(index).getAttribute('aria-selected'), 'true')
    if (count === 24) {
      assert.equal(await value.textContent(), '82,000 Token')
      await capture('chart-hour')
    }
    if (count === 30) {
      await capture('chart-month')
      await prev.click()
      await plot.waitFor()
      assert(await next.isEnabled())
      await prev.click()
      await plot.waitFor()
      assert(await prev.isDisabled())
      assert(await view.locator('.empty-history').isVisible())
    }
  }
  assert(await next.isDisabled())
  assert.equal(await page.locator('.dcl [title]').count(), 0)
  console.log('OK · 四种分组、堆叠、图例、排行、24 小时/7 天/30 天、翻页与空历史')
}
