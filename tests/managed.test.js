import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Ledger } from '../src/ledger.js'
import { Monitor } from '../src/host.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const fixture = (file = ':memory:') => {
  const l = new Ledger(file)
  const monitor = new Monitor({ get: () => null, agents: { list: () => [] } }, l)
  const m = monitor.managed
  const info = {
    device: 9,
    user: 'U000001',
    management: {
      policy: { five: { on: true }, week: { on: true } },
      name: '云端测试',
      cards: [],
      windows: ['five', 'week'].map((key) => ({
        key,
        used: 0,
        held: 0,
        blocked: false,
        on: true,
        percent: 100,
      })),
    },
  }
  const calls = []
  let fail = ''
  const state = { info, failed: false }
  monitor.license = {
    state,
    run: async (op, b) => {
      calls.push(b)
      if (fail === b.action) throw Error('lost')
      if (b.action === 'emergency') {
        m.sync({ info: { ...info, management: null } })
        return
      }
      return { allow: b.action === 'reserve' ? 4 : b.output + 2, rates: [20, 1000, 4000] }
    },
  }
  const send = (next) =>
    Array.fromAsync(
      monitor.stream({ messages: [], model: 'deepseek-flash', provider: 'mock', sessionId: 's' }, next),
    )
  return { l, monitor, m, state, calls, fail: (a) => (fail = a), send }
}
test('managed streams extend and settle only raw counts, no conversation data or local debits', async () => {
  const { l, monitor, m, state, calls, send } = fixture()
  const before = l.snapshot()
  m.sync(state)
  await send(async function* () {
    yield { type: 'text-delta', text: 'private secret sample output' }
    yield { type: 'usage', usage: { cacheReadTokens: 4, inputTokens: 15, outputTokens: 10, totalTokens: 29 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  assert.deepEqual(
    calls.map((c) => c.action),
    ['reserve', 'extend', 'settle'],
  )
  assert.deepEqual(calls.at(-1).usage, { miss: 15, hit: 4, output: 10, total: 29 })
  assert(!JSON.stringify(calls).includes('private'))
  assert.deepEqual(l.windows(), before.windows)
  assert.equal(l.stats(1).summary.total, 29)
  assert.equal(l.sql('select count(*) n from settlements').get().n, 0)
  monitor.close()
})
test('lost reservation reply cancels the hold, does not call a provider or unlock local mode', async () => {
  const { l, monitor, m, state, calls, send, fail } = fixture()
  m.sync(state)
  fail('reserve')
  const out = await send(async function* () {
    assert.fail('must not start provider')
  })
  assert.equal(out[0].reason.kind, 'aborted')
  assert(m.locked)
  fail('')
  await m.flush()
  assert.equal(calls.at(-1).action, 'settle')
  assert.equal(calls.at(-1).usage, null)
  assert.equal(calls.at(-1).id, calls[0].id)
  monitor.close()
})
test('offline generation can spend only the authorized lease', async () => {
  const { m, monitor, calls, state, fail, send } = fixture()
  m.sync(state)
  fail('extend')
  const out = await send(async function* () {
    yield { type: 'text-delta', text: 'abc' }
    yield { type: 'text-delta', text: 'abcdefghijklmnopqrstuvwxyz' }
    assert.fail('must stop')
  })
  assert.equal(out.at(-1).reason.kind, 'aborted')
  assert.equal(calls.at(-1).usage.output, 4)
  assert.equal(out.filter((c) => c.type === 'text-delta').length, 1)
  monitor.close()
})
test('offline restart stays locked until sync and replays the same request id after a lost settlement', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'dcl-queue-')), 'test.db')
  const a = fixture(file)
  a.m.sync(a.state)
  a.fail('settle')
  await a.send(async function* () {
    yield { type: 'text-delta', text: 'ok' }
  })
  const queued = a.calls.at(-1)
  a.monitor.close()
  const b = fixture(file)
  assert.equal(b.m.locked, true)
  assert(b.m.reason)
  await b.send(async function* () {
    assert.fail('not connected')
  })
  assert.equal(b.calls.length, 0)
  b.m.sync(b.state)
  await b.m.flush()
  await b.m.flush()
  assert.deepEqual(b.calls, [queued])
  b.monitor.close()
})
test('display preferences, locked rules and explicit emergency fallback are isolated', async () => {
  const { l, m, state, monitor, fail } = fixture()
  m.sync(state)
  assert.throws(() =>
    m.display({
      revision: 0,
      preferences: { enabled: false, assistant: true, indicator: false, plan: '改写' },
    }),
  )
  for (const k of ['detailed', 'hoverDetails', 'compactHoverTokens', 'compactHoverMoney']) {
    assert.throws(() => m.display({ revision: 0, preferences: { [k]: true } }), /服务器设置/)
    assert.equal(m.snapshot(l.snapshot()).cfg[k], false)
  }
  m.display({ revision: 0, preferences: { indicator: false } })
  assert.equal(l.s.cfg.indicator, false)
  assert.equal(l.s.cfg.assistant, false)
  assert.equal(m.snapshot(l.snapshot()).cfg.plan, '云端测试')
  await assert.rejects(m.mode({ operation: 'emergency', confirm: true, phrase: 'incorrect' }))
  fail('emergency')
  await m.mode({ operation: 'emergency', confirm: true, phrase: '紧急退出' })
  assert(!m.locked)
  assert(m.emergency)
  fail('')
  m.sync(state)
  await new Promise((resolve) => setImmediate(resolve))
  assert(!m.emergency)
  monitor.close()
})
