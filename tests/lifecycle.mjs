import assert from 'node:assert/strict'

// Exercise the real manager, including windows which did not initiate the change.
export async function checkLifecycle(page, api, errors) {
  const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
  const sibling = async () => {
    const p = await page.context().newPage()
    p.setDefaultTimeout(7000)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text().slice(0, 200))
    })
    await p.goto(page.url())
    await p.locator('.dcl-icon').waitFor()
    await p.waitForTimeout(600)
    const next = p.getByText('继续', { exact: true }).first()
    if (await next.isVisible()) {
      await next.click()
      await p.waitForTimeout(300)
    }
    await p.keyboard.press('Escape')
    return p
  }
  const view = await sibling()
  const settings = await sibling()
  const pages = [page, view, settings]
  const original = await api()
  let calls = 0
  const countRequests = (r) => {
    if (r.url().endsWith('/dsh-codex-limit/api')) calls++
  }
  for (const p of pages) p.on('request', countRequests)
  const card = page.locator('[data-plugin-package="dsh-codex-limit"]')
  const toggle = card.getByRole('switch')
  async function switchTo(on) {
    assert.equal(await toggle.getAttribute('aria-checked'), String(!on))
    await toggle.click()
    await card.locator('[role=switch][aria-checked="' + on + '"]:enabled').waitFor()
    for (const p of pages) {
      if (on) await p.locator('.dcl-icon').waitFor()
      else await p.locator('.dcl').first().waitFor({ state: 'detached' })
      assert.equal(await p.locator('.dcl-icon').count(), Number(on))
      assert.equal(await p.getByRole('button', { name: '使用情况和计费', exact: true }).count(), Number(on))
      assert.equal(
        await p.evaluate(
          () =>
            [...document.querySelectorAll('style')].filter((s) => s.textContent.includes('.dcl-tip')).length,
        ),
        Number(on),
      )
    }
  }
  try {
    await button(page, '插件').click()
    await toggle.waitFor()
    await button(settings, '账号菜单').click()
    await settings.getByText('设置', { exact: true }).first().click()
    await button(settings, 'Codex 额度管理').click()
    await settings.locator('.dcl-settings').waitFor()
    await button(view, '使用情况和计费').click()
    await view.locator('.dcl-page').waitFor()
    await button(view, '分析').click()
    await view.getByText('用量明细', { exact: true }).waitFor()
    await button(view, '查看额度').click()
    await view.locator('.dcl-pop .mini').first().hover()
    await view.locator('.dcl-tip').waitFor()
    // Hold a successful read across shutdown. The old store must never reattach its panel.
    let pending
    await view.route(
      '**/dsh-codex-limit/api',
      (route) => {
        pending = route
      },
      { times: 1 },
    )
    await view.evaluate(() => window.dispatchEvent(new Event('focus')))
    await view.waitForTimeout(150)
    assert.ok(pending)
    await switchTo(false)
    await pending.fulfill({ json: original })
    await view.locator('[data-composer-input]').first().waitFor()
    assert.equal(await button(settings, 'Codex 额度管理').count(), 0)
    const stoppedAt = calls
    for (const p of pages) await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForTimeout(2800)
    assert.equal(calls, stoppedAt, 'quota polling continued after disable')
    assert.equal(await view.locator('.dcl').count(), 0)
    await switchTo(true)
    assert.equal(await button(settings, 'Codex 额度管理').count(), 1)
    await settings.keyboard.press('Escape')
    assert.deepEqual((await api()).windows, original.windows)
    console.log(
      'OK · 跨窗口停用移除设置、计费页、侧栏、圆环、菜单与提示，停止轮询，迟到响应无效，重新启用不重复',
    )

    const { revision, cfg } = await api()
    await api('save', { revision, cfg: { ...cfg, enabled: true, assistant: true } })
    await api('grant', { target: 'all', count: 1, expiry: 0 })
    await api('simulate', { target: 'five', percent: 0 })
    await view.evaluate(() => window.dispatchEvent(new Event('focus')))
    await view.locator('.dcl-dock').waitFor()
    await view.locator('.dcl-dock').getByText('请助手使用重置卡').click()
    await view.locator('.dcl-dialog[open]').waitFor()
    await switchTo(false)
    await view.locator('[data-composer-input][contenteditable=true]').first().waitFor()
    await switchTo(true)
    await view.locator('.dcl-dock').waitFor()
    assert.equal(await view.locator('.dcl-dialog').count(), 0)
    const blocked = await api()
    assert.equal(blocked.blocked, true)
    assert.equal(blocked.count, 1)
    await api('clear')
    await api('revoke', { id: blocked.cards[0].id })
    await api('reset', { target: 'all' })
    await api('save', { cfg: original.cfg, revision: blocked.revision })
    await view.evaluate(() => window.dispatchEvent(new Event('focus')))
    await view.locator('.dcl-dock').waitFor({ state: 'detached' })
    await button(page, '使用情况和计费').click()
    await page.locator('.dcl-page .back').click()
    await page.locator('[data-composer-input]').first().waitFor()
    console.log('OK · 停用关闭确认框并解除输入限制，再启用按原额度恢复，未自动用卡')
  } catch (e) {
    for (const p of [view, settings]) console.log((await p.locator('body').innerText()).slice(-200))
    console.log(errors)
    throw e
  } finally {
    for (const p of pages) p.off('request', countRequests)
    await view.close()
    await settings.close()
  }
}
