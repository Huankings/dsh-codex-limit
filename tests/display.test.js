import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cash, hoverUsage, units } from '../src/display.js'

const money = Object.freeze({ mode: 'money', used: 1_236_543_210, limit: 6_000_000_000, held: 0 })
const tokens = Object.freeze({ mode: 'tokens', used: 1_234_567, limit: 10_000_000, held: 1_500 })

test('hover formats work independently, default on for older profiles and leave other views intact', () => {
  const shortMoney = '已用 ¥1.24 / ¥6.00'
  const fullMoney = '已用 ¥1.236543 / ¥6.00'
  const shortTokens = '已用 1.23M / 10M Token\n生成中预留 1.5K Token'
  const fullTokens = '已用 1,234,567 / 10,000,000 Token\n生成中预留 1,500 Token'
  assert.equal(hoverUsage(money, {}), shortMoney)
  assert.equal(hoverUsage(tokens, {}), shortTokens)
  for (const compactHoverMoney of [false, true]) {
    for (const compactHoverTokens of [false, true]) {
      const cfg = { compactHoverMoney, compactHoverTokens }
      assert.equal(hoverUsage(money, cfg), compactHoverMoney ? shortMoney : fullMoney)
      assert.equal(hoverUsage(tokens, cfg), compactHoverTokens ? shortTokens : fullTokens)
    }
  }
  assert.equal(cash(money.used), '¥1.236543')
  assert.equal(units(tokens, tokens.used), '1,234,567 Token')
})

test('money rounds once to cents and preserves the original cap and reservation', () => {
  for (const [used, expected] of [
    [0, '0.00'],
    [4_999_999, '0.00'],
    [5_000_000, '0.01'],
    [1_004_999_999, '1.00'],
    [1_005_000_000, '1.01'],
    [1_999_999_999, '2.00'],
  ]) {
    const w = { ...money, used, limit: 6_012_340_000, held: 50_000 }
    assert.equal(hoverUsage(w, {}), '已用 ¥' + expected + ' / ¥6.01234\n生成中预留 ¥0.00005')
  }
})

test('compact token display handles small counts, rounding and unit boundaries', () => {
  for (const [used, expected] of [
    [0, '0'],
    [999, '999'],
    [1_000, '1K'],
    [1_005, '1.01K'],
    [999_994, '999.99K'],
    [999_995, '1M'],
    [1_000_000, '1M'],
    [1_235_000, '1.24M'],
    [999_995_000, '1B'],
    [1_250_000_000, '1.25B'],
    [1_000_000_000_000, '1T'],
  ]) {
    const w = { ...tokens, used, limit: 1e12, held: 0 }
    assert.equal(hoverUsage(w, {}), '已用 ' + expected + ' / 1T Token')
  }
})
