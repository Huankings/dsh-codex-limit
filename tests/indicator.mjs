import assert from 'node:assert/strict'
import { resolve } from 'node:path'

// Read the actual SVG paths mounted by DSH, including their browser-computed geometry.
export async function checkIndicator(page, api, sync, initial) {
  const svg = page.locator('.dcl-icon button svg')
  const samples = []
  const save = async (cfg) => {
    const { revision } = await api()
    await api('save', { revision, cfg })
    await sync()
  }
  const only = async (five, week) =>
    save({
      ...initial.cfg,
      enabled: true,
      warnings: false,
      five: { ...initial.cfg.five, on: five },
      week: { ...initial.cfg.week, on: week },
    })
  async function inspect() {
    return svg.evaluate((el) =>
      Object.fromEntries(
        Array.from(el.querySelectorAll('[data-quota]'), (group) => {
          const track = group.firstElementChild
          const fill = group.querySelector('[stroke-dasharray]')
          const length = track.getTotalLength()
          const mid = track.getPointAtLength(length / 2)
          return [
            group.dataset.quota,
            {
              type: track.localName,
              length,
              y: mid.y,
              percent: fill ? parseFloat(fill.getAttribute('stroke-dasharray')) : 0,
              color: getComputedStyle(group).color,
            },
          ]
        }),
      ),
    )
  }
  async function capture(label, caption) {
    const icon = await svg.evaluate((el) => {
      const copy = el.cloneNode(true)
      copy.style.color = getComputedStyle(el).color
      return copy.outerHTML
    })
    samples.push({ label, caption, icon })
  }
  await save({
    ...initial.cfg,
    enabled: true,
    warnings: false,
    week: { ...initial.cfg.week, mode: 'tokens', tokens: 1_000_000 },
  })
  const full = await inspect()
  assert.equal(full.five.type, 'path')
  assert.equal(full.week.type, 'path')
  assert(full.five.y < 4 && full.week.y > 24)
  assert(full.week.length > 2 * full.five.length)
  assert(full.week.length + full.five.length < 2 * Math.PI * 11 - 4)
  assert.equal(full.five.percent, 100)
  assert.equal(full.week.percent, 100)
  await capture('同时开启', '两项均为 100%')
  await api('simulate', { target: 'week', percent: 24 })
  await api('simulate', { target: 'five', percent: 88 })
  await sync()
  const partial = await inspect()
  assert.equal(partial.five.percent, 88)
  assert.equal(partial.week.percent, 24)
  assert.equal(partial.five.length, full.five.length)
  assert.equal(partial.week.length, full.week.length)
  await capture('同时开启', '5 小时 88% · 每周 24%')
  const button = page.locator('.dcl-icon button')
  const tip = page.locator('.dcl-tip[role=tooltip]')
  const menu = page.locator('.dcl-pop')
  const rows = menu.locator('.mini')
  const screenshot = async (name, width, height) => {
    await page.waitForTimeout(260)
    await page.screenshot({
      path: resolve('artifacts', name + '.png'),
      clip: { x: 0, y: page.viewportSize().height - height, width, height },
    })
  }
  const hoverRing = async (expected) => {
    assert.equal(await button.getAttribute('title'), null)
    await button.hover()
    await tip.waitFor()
    assert.equal(await tip.textContent(), expected)
    const trigger = await button.boundingBox()
    const box = await tip.boundingBox()
    assert(box.y + box.height < trigger.y)
    assert(Math.abs(box.x + box.width / 2 - trigger.x - trigger.width / 2) < 2)
    assert.equal(await tip.evaluate((el) => getComputedStyle(el).pointerEvents), 'none')
  }
  await hoverRing('5 小时限额 · 剩余 88%\n每周限额 · 剩余 24%')
  await screenshot('hover-dual', 402, 154)
  await button.click()
  await menu.waitFor()
  await tip.waitFor({ state: 'detached' })
  for (const [index, expected] of [
    [0, '5 小时后重置\n已用 ¥0.60 / ¥5.00'],
    [1, '7 天后重置\n已用 760K / 1M Token'],
  ]) {
    const row = rows.nth(index)
    assert.equal(await row.getAttribute('title'), null)
    await row.hover()
    await tip.waitFor()
    await page.waitForTimeout(260)
    assert.equal(await tip.textContent(), expected)
    assert.equal(await row.getAttribute('aria-description'), expected)
    const panel = await menu.boundingBox(),
      r = await row.boundingBox(),
      box = await tip.boundingBox()
    assert(box.x > panel.x + panel.width)
    assert(Math.abs(box.y + box.height / 2 - r.y - r.height / 2) < 2)
    assert.notEqual(await row.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
    await screenshot(index === 0 ? 'hover-five' : 'hover-token', 610, 310)
    const pointerX = Math.floor(r.x + r.width - 2)
    await page.mouse.move(pointerX, r.y + r.height / 2)
    await page.waitForTimeout(60)
    assert((await tip.boundingBox()).x >= pointerX + 43)
  }
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await tip.waitFor({ state: 'detached' })
  await page.mouse.move(560, 400)
  // Use the actual settings UI and reopen it to check persisted state, not just a draft.
  const switches = {
    hoverDetails: '悬浮时显示用量详情',
    compactHoverMoney: '简化悬浮金额',
    compactHoverTokens: '简化悬浮 Token 用量',
  }
  const prefs = { hoverDetails: true, compactHoverMoney: true, compactHoverTokens: true }
  async function updateSettings(patch) {
    await page.getByLabel('账号菜单', { exact: true }).click()
    await page.getByText('设置', { exact: true }).first().click()
    await page.getByText('Codex 额度管理', { exact: true }).first().click()
    const control = (key) => page.getByRole('switch', { name: switches[key], exact: true })
    await control('compactHoverMoney').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(300)
    for (const key of Object.keys(switches)) {
      assert.equal(await control(key).getAttribute('aria-checked'), String(prefs[key]))
    }
    if (patch.hoverDetails === false) {
      const line = (key) => page.locator('.dcl-settings .line').filter({ has: control(key) })
      const first = await line('hoverDetails').boundingBox()
      const last = await line('compactHoverTokens').boundingBox()
      await page.screenshot({
        path: resolve('artifacts', 'hover-formats.png'),
        clip: { x: first.x - 14, y: first.y, width: first.width + 28, height: last.y + last.height - first.y },
      })
    }
    for (const [key, on] of Object.entries(patch)) {
      await control(key).click()
      assert.equal(await control(key).getAttribute('aria-checked'), String(on))
      prefs[key] = on
    }
    await page.getByText('保存设置', { exact: true }).click()
    await page.getByText('设置已同步', { exact: true }).waitFor()
    const { cfg } = await api()
    for (const key of Object.keys(switches)) assert.equal(cfg[key], prefs[key])
    if (patch.hoverDetails === true)
      await page
        .locator('.dcl-settings .line')
        .filter({ has: control('hoverDetails') })
        .screenshot({ path: resolve('artifacts', 'hover-setting.png') })
    await page.keyboard.press('Escape')
    await page.locator('.dcl-settings').waitFor({ state: 'detached' })
    await sync()
  }
  await api('simulate', { target: 'five', used: 1_236_543_210 })
  const { windows } = await api('simulate', { target: 'week', used: 761_234 })
  await sync()
  for (const [patch, money, tokens] of [
    [{ hoverDetails: false }, '', ''],
    [{ hoverDetails: true }, '¥1.24 / ¥5.00', '761.23K / 1M Token'],
    [{ compactHoverMoney: false }, '¥1.236543 / ¥5.00', '761.23K / 1M Token'],
    [{ compactHoverMoney: true, compactHoverTokens: false }, '¥1.24 / ¥5.00', '761,234 / 1,000,000 Token'],
    [{ compactHoverTokens: true }, '¥1.24 / ¥5.00', '761.23K / 1M Token'],
  ]) {
    await updateSettings(patch)
    assert.deepEqual((await api()).windows, windows)
    await button.click()
    for (const [i, amount] of [money, tokens].entries()) {
      const expected = (i ? '7 天后重置' : '5 小时后重置') + (amount && '\n已用 ' + amount)
      await rows.nth(i).hover()
      await tip.waitFor()
      assert.equal(await tip.textContent(), expected)
      assert.equal(await rows.nth(i).getAttribute('aria-description'), expected)
      if (patch.hoverDetails === true) await screenshot(i ? 'compact-tokens' : 'compact-money', 620, 310)
    }
    if (!money) await screenshot('hover-countdown', 510, 310)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
  }
  console.log('OK · 悬浮详情、金额和 Token 格式独立切换、重开保持、原始精度不变')
  await api('simulate', { target: 'five', percent: 88 })
  await api('simulate', { target: 'week', percent: 24 })
  await sync()
  // Exercise the same menu against a tight right boundary, without changing DSH's sidebar preferences.
  await button.click()
  await menu.evaluate((el) => {
    el.style.left = 'auto'
    el.style.right = '8px'
  })
  await rows.first().hover()
  await tip.waitFor()
  await page.waitForTimeout(250)
  assert.equal(await tip.textContent(), '5 小时后重置\n已用 ¥0.60 / ¥5.00')
  const flipped = await tip.boundingBox()
  assert(flipped.x >= 8 && flipped.x + flipped.width < (await menu.boundingBox()).x)
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await api('simulate', { target: 'five', percent: 0 })
  await sync()
  const empty = await inspect()
  assert.equal(empty.five.percent, 0)
  assert.equal(empty.week.percent, 24)
  assert.notEqual(empty.five.color, empty.week.color)
  await api('clear')
  for (const key of ['five', 'week']) {
    await only(key === 'five', key === 'week')
    const single = await inspect()
    assert.deepEqual(Object.keys(single), [key])
    assert.equal(single[key].type, 'circle')
    assert(Math.abs(single[key].length - 2 * Math.PI * 11) < 0.5)
    assert.equal(single[key].percent, 100)
    const percent = key === 'five' ? 75 : 55
    await api('simulate', { target: key, percent })
    await sync()
    assert.equal((await inspect())[key].percent, percent)
    await capture(key === 'five' ? '仅 5 小时' : '仅每周', '剩余 ' + percent + '%')
    await hoverRing((key === 'five' ? '5 小时限额' : '每周限额') + ' · 剩余 ' + percent + '%')
    if (key === 'week') {
      await screenshot('hover-ring', 402, 128)
      await button.click()
      await rows.first().hover()
      assert.equal(await tip.textContent(), '7 天后重置\n已用 ¥13.50 / ¥30.00')
      await screenshot('hover-week', 570, 300)
      await page.mouse.move(480, 400)
      await tip.waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
    } else {
      await page.mouse.move(480, 400)
      await tip.waitFor({ state: 'detached' })
    }
  }
  await only(false, false)
  assert.deepEqual(await inspect(), {})
  await api('reset', { target: 'all' })
  await save(initial.cfg)
  assert.deepEqual(await inspect(), full)
  await button.hover()
  await tip.waitFor()
  await page.evaluate(() => window.fireUpdate('downloading'))
  await tip.waitFor({ state: 'detached' })
  await page.mouse.move(500, 400)
  await page.evaluate(() => window.fireUpdate('idle'))
  await button.waitFor()
  console.log('OK · 圆环上方、菜单右侧、重置时间、指针避让、移出、Esc 与更新提示')
  // Place the four captured icons next to each other for an enlarged comparison.
  const preview = await page.context().browser().newPage({ deviceScaleFactor: 1.5 })
  try {
    await preview.setContent(`<style>
      body{margin:0;background:#1c1c1e;color:#f5f5f6;font:15px "Microsoft YaHei",sans-serif}
      main{display:flex;width:760px;padding:28px 12px 25px}
      section{flex:1;text-align:center}section+section{border-left:1px solid #ffffff17}
      svg{width:82px;height:82px;display:block;margin:0 auto 16px}
      small{display:block;color:#b1b2b8;font-size:13px;margin-top:7px}
    </style><main>${samples.map((s) => '<section>' + s.icon + s.label + '<small>' + s.caption + '</small></section>').join('')}</main>`)
    await preview.locator('main').screenshot({ path: resolve('artifacts', 'rings.png') })
  } finally {
    await preview.close()
  }
  console.log('OK · 双开满额、独立消耗、单段耗尽、两种单开、全关及恢复')
}
