import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Ledger } from '../src/ledger.js'
import { assistantRequest, price, defaults, measure, amount, config, YUAN } from '../src/rules.js'
import { Monitor, handler } from '../src/host.js'

const hour = 3600000,
  day = hour * 24
const meta = { session: 's', workspace: 'w', model: 'deepseek-flash', purpose: '对话' }
const exact = (n = 10) => measure({ inputTokens: n, outputTokens: n }, [0, 1000, 4000])
const change = (l, patch) => l.change({ action: 'save', cfg: { ...l.s.cfg, ...patch }, revision: l.s.revision })
const grant = (l, target = 'all', count = 1, expiry = 0) => l.change({ action: 'grant', target, count, expiry })
const apply = (l, n) => {
  const u = exact(n),
    r = l.begin(meta, u)
  l.finish(r, u)
  return r
}
const sim = (l, percent, target = 'five') => l.change({ action: 'simulate', percent, target })
function setup(t) {
  let time = Date.UTC(2026, 11, 21)
  const l = new Ledger(':memory:', () => time)
  t.after(() => l.close())
  return { l, advance: (ms) => (time += ms) }
}
test('defaults are opt-in and switching labels preserves limits', (t) => {
  const { l } = setup(t)
  const s = l.snapshot()
  assert.equal(s.cfg.enabled, false)
  assert.equal(s.cfg.assistant, false)
  assert.deepEqual(
    s.windows.map((w) => w.limit),
    [5 * YUAN, 30 * YUAN],
  )
  assert.equal(s.cfg.plan, 'Pro')
  apply(l, 10)
  change(l, { plan: 'Plus' })
  assert.equal(l.windows()[0].used, 50000)
  assert.equal(l.cards().length, 0)
})
test('hover details default on, save independently and survive reopening without affecting usage', () => {
  const { hoverDetails, compactHoverMoney, compactHoverTokens, ...old } = defaults
  assert.equal(config(old).hoverDetails, true)
  assert.equal(config(old).compactHoverMoney, true)
  assert.equal(config(old).compactHoverTokens, true)
  assert.throws(() => config({ ...old, compactHoverMoney: 'false' }))
  assert.throws(() => config({ ...old, compactHoverTokens: 0 }))
  assert.throws(() => config({ ...old, hoverDetails: 'false' }))
  const file = join(mkdtempSync(join(tmpdir(), 'dcl-')), 'test.db')
  const l = new Ledger(file)
  assert.equal(l.snapshot().cfg.hoverDetails, true)
  apply(l, 12)
  grant(l)
  const before = l.windows()
  change(l, { detailed: true, hoverDetails: false, compactHoverMoney: false, compactHoverTokens: true })
  l.close()
  const saved = new Ledger(file)
  try {
    const s = saved.snapshot()
    assert.equal(s.cfg.hoverDetails, false)
    assert.equal(s.cfg.compactHoverMoney, false)
    assert.equal(s.cfg.compactHoverTokens, true)
    assert.equal(s.cfg.detailed, true)
    assert.equal(s.count, 1)
    assert.deepEqual(s.windows, before)
  } finally {
    saved.close()
  }
})
test('format switches do not round near-limit values, release holds or change blocking', (t) => {
  const { l } = setup(t)
  change(l, {
    enabled: true,
    five: { ...defaults.five, money: 1 },
    week: { ...defaults.week, mode: 'tokens', tokens: 1_000_000 },
  })
  const u = measure({ inputTokens: 999_998 }, [0, 1000, 0])
  l.finish(l.begin(meta, u), u)
  const one = measure({ inputTokens: 1 }, [0, 1000, 0])
  const first = l.begin(meta, one)
  const before = l.windows()
  assert.deepEqual(before.map((w) => w.remaining), [1000, 1])
  change(l, { compactHoverMoney: false, compactHoverTokens: false })
  assert.deepEqual(l.windows(), before)
  assert.equal(l.snapshot().blocked, false)
  l.finish(first, one)
  l.finish(l.begin(meta, one), one)
  change(l, { compactHoverMoney: true, compactHoverTokens: true })
  assert.equal(l.snapshot().blocked, true)
  assert.throws(() => l.begin(meta, one), /额度已耗尽/)
})
test('disjoint usage and reasoning, peak/off-peak, aliases, explicit prices and unknown route', () => {
  const rate = price(defaults, 'test', 'deepseek-v4-flash', Date.UTC(2026, 11, 21, 2))
  assert.deepEqual(rate, [40, 2000, 8000])
  const usage = measure(
    { inputTokens: 100, outputTokens: 80, cacheReadTokens: 60, cacheWriteTokens: 30, reasoningTokens: 78 },
    rate,
  )
  assert.equal(usage.total, 270)
  assert.equal(usage.money, 902400)
  assert.equal(amount({ mode: 'tokens', scope: 'miss' }, usage), 210)
  assert.equal(amount({ mode: 'tokens', scope: 'output' }, usage), 80)
  assert.deepEqual(price(defaults, 'x', 'deepseek-v4-pro', Date.UTC(2026, 11, 20, 2)), [150, 4500, 13500])
  assert.deepEqual(
    price({ ...defaults, holidays: '2026-12-21' }, 'x', 'deepseek-flash', Date.UTC(2026, 11, 21, 2)),
    [20, 1000, 4000],
  )
  assert.equal(price(defaults, 'x', 'unknown', 1), null)
  assert.throws(() => config({ ...defaults, prices: { foo: [1] } }))
})
test('independent 5h and 168h clocks restart only on use and never double charge', (t) => {
  const { l, advance } = setup(t)
  change(l, { enabled: true, five: { ...defaults.five, mode: 'tokens', tokens: 20 } })
  const r = apply(l, 10)
  l.finish(r, exact())
  assert.ok(l.snapshot().blocked)
  assert.equal(l.stats(7).summary.requests, 1)
  assert.throws(() => apply(l, 1), /额度已耗尽/)
  advance(5 * hour)
  assert.equal(l.snapshot().windows[0].start, 0)
  advance(162 * hour)
  apply(l, 3)
  assert.deepEqual(
    l.windows().map((w) => w.used),
    [6, 65000],
  )
  advance(hour)
  assert.deepEqual(
    l.snapshot().windows.map((w) => w.used),
    [6, 0],
  )
  assert.equal(l.stats(7).summary.requests, 2)
})
test('late responses go only to original generations, including across a manual reset', (t) => {
  const { l } = setup(t)
  const req = l.begin(meta, exact())
  l.change({ action: 'reset', target: 'week' })
  l.finish(req, exact())
  assert.deepEqual(
    l.windows().map((w) => w.used),
    [50000, 0],
  )
  assert.equal(l.stats(1).summary.total, 20)
})
test('one atomic card restores both spent windows, none spent on a no-op or double click', (t) => {
  const { l } = setup(t)
  grant(l, 'all', 2)
  const id = l.cards()[0].id,
    use = () => l.change({ action: 'use', id })
  assert.throws(use)
  assert.equal(l.cards().length, 2)
  apply(l, 1)
  use()
  assert.deepEqual(
    l.windows().map((w) => w.used),
    [0, 0],
  )
  assert.throws(use)
  assert.equal(l.cards().length, 1)
  assert.equal(l.stats(7).summary.requests, 1)
})
test('expiry, revocation, manual reset without a card and rejected stale config', (t) => {
  const { l, advance } = setup(t)
  grant(l, 'week', 1, l.clock() + 1000)
  advance(1000)
  assert.equal(l.cards().length, 0)
  grant(l)
  l.change({ action: 'revoke', id: l.cards()[0].id })
  apply(l, 10)
  l.change({ action: 'reset', target: 'week' })
  assert.equal(l.windows()[0].used, 50000)
  assert.equal(l.cards().length, 0)
  assert.throws(() => l.change({ action: 'save', cfg: defaults, revision: -1 }))
  assert.throws(() => change(l, { five: { ...defaults.five, money: 0 } }))
})
test('assistant requires single explicit owner message, opt in, threshold, suitable card, unique request', (t) => {
  const { l } = setup(t)
  const msg = { source: { kind: 'user', rpcId: 'a' }, content: [{ type: 'text', text: '请使用重置卡' }] }
  assert.ok(assistantRequest(msg))
  assert.ok(!assistantRequest({ ...msg, source: { kind: 'schedule' } }))
  assert.ok(!assistantRequest({ ...msg, source: { ...msg.source, principal: 'guest' } }))
  assert.ok(!assistantRequest({ ...msg, content: [{ type: 'text', text: '演示一下请使用重置卡' }] }))
  grant(l, 'all', 2)
  sim(l, 5)
  assert.throws(() => l.assistant('a'))
  change(l, { enabled: true, assistant: true })
  sim(l, 11)
  assert.throws(() => l.assistant('a'))
  sim(l, 10)
  l.assistant('a')
  sim(l, 1)
  assert.throws(() => l.assistant('a'))
  assert.equal(l.cards().length, 1)
})
test('debug overlay is reversible while real usage continues; each switch is independent', (t) => {
  const { l, advance } = setup(t)
  change(l, { enabled: true })
  sim(l, 0, 'week')
  assert.ok(l.snapshot().blocked)
  l.change({ action: 'clear' })
  apply(l, 3)
  sim(l, 2)
  apply(l, 2)
  l.change({ action: 'clear' })
  assert.equal(l.windows()[0].used, 25000)
  change(l, { five: { ...defaults.five, on: false } })
  sim(l, 0)
  assert.equal(l.snapshot().blocked, false)
  assert.equal(l.stats(7).summary.requests, 2)
  l.change({ action: 'timer', target: 'week', end: l.clock() + 1000 })
  advance(1001)
  assert.equal(l.snapshot().windows[1].used, 0)
})
test('preflight accounts for parallel reservations; unpriced requests cannot silently pass a CNY limit', (t) => {
  const { l } = setup(t)
  change(l, { enabled: true, five: { ...defaults.five, mode: 'tokens', tokens: 30 } })
  const req = l.begin(meta, exact())
  assert.throws(() => l.begin(meta, exact()), /输入超过/)
  l.finish(req, null)
  assert.throws(() => l.begin(meta, measure({}, null)), /未配置/)
  assert.equal(l.snapshot().windows[0].start, 0)
})
test('reopening SQLite preserves cards, counters and history', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'dcl-')), 'test.db')
  const a = new Ledger(file)
  grant(a)
  apply(a, 8)
  a.close()
  const b = new Ledger(file)
  assert.equal(b.snapshot(true).history.length, 1)
  assert.equal(b.cards().length, 1)
  assert.equal(b.stats(1).summary.total, 16)
  b.close()
})
test('stream cancellation stops every active agent, kills only associated running jobs, rejects retry', async (t) => {
  const { l } = setup(t),
    cancelled = [],
    killed = []
  const agents = ['main', 'child', 'auto', 'idle'].map((id) => ({
    id,
    status: id === 'idle' ? 'idle' : 'running',
    cancel: () => cancelled.push(id),
  }))
  const jobs = {
    list: (id) => [
      { id, owner: id, status: 'running' },
      { id: 'external', status: 'running' },
      { id: 'done', owner: id, status: 'completed' },
    ],
    kill: (id) => killed.push(id),
  }
  const monitor = new Monitor(
    { agents: { list: () => agents }, get: (name) => (name === 'jobs' ? jobs : null) },
    l,
  )
  change(l, { enabled: true, five: { ...defaults.five, mode: 'tokens', tokens: 2, scope: 'output' } })
  let calls = 0
  const send = () =>
    monitor.stream({ ...meta, messages: [], provider: 'test' }, async function* () {
      calls++
      yield { type: 'text-delta', text: '12345678' }
      assert.fail('iterator must be closed')
    })
  assert.equal((await Array.fromAsync(send())).at(-1).reason.kind, 'aborted')
  assert.deepEqual(cancelled, ['main', 'child', 'auto'])
  assert.deepEqual(killed, ['main', 'child', 'auto', 'idle'])
  assert.equal((await Array.fromAsync(send()))[0].reason.failure.message, '额度已耗尽')
  assert.equal(calls, 1)
  assert.equal(l.stats(1).summary.estimated, 1)
  assert.equal((await monitor.step({ messages: [] }, () => assert.fail())).kind, 'reject')
})
test('authoritative usage replaces live estimates and unsupported clients are denied', async (t) => {
  const { l } = setup(t),
    ctx = { get: () => null, agents: { list: () => [] } },
    monitor = new Monitor(ctx, l)
  await Array.fromAsync(
    monitor.stream({ ...meta, messages: [], provider: 'test' }, async function* () {
      yield { type: 'text-delta', text: '示例' }
      yield { type: 'usage', usage: { inputTokens: 400, outputTokens: 80 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }),
  )
  assert.equal(l.stats(1).summary.total, 480)
  let status
  await handler(ctx, monitor)(
    {},
    { writeHead: (s) => (status = s), end: () => {} },
    { principal: { kind: 'guest' } },
  )
  assert.equal(status, 403)
})
