import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Ledger } from '../src/ledger.js'
import { Telemetry } from '../src/telemetry.js'
import { defaults, config } from '../src/rules.js'
import { setTimeout as sleep } from 'node:timers/promises'

test('local Free is display-only and old configs remain valid', () => {
  const l = new Ledger(':memory:')
  const before = l.windows()
  for (const plan of ['免费', 'Plus', 'Pro']) {
    l.change({ action: 'save', revision: l.s.revision, cfg: { ...defaults, plan } })
    assert.equal(l.snapshot().cfg.plan, plan)
    assert.deepEqual(l.windows(), before)
  }
  assert.throws(() => config({ ...defaults, plan: 'other' }))
  l.close()
})
test('no heartbeat before consent, denied, or after withdrawal, strict data minimization and opt-in retention', async () => {
  let now = Date.parse('2026-12-22T15:59:00Z')
  const l = new Ledger(':memory:', () => now)
  const hits = []
  const send = async (p) => {
    hits.push(p)
  }
  let stats = new Telemetry(l, '0.3.0-rc.4', send)
  const original = l.snapshot()
  assert.equal(stats.snapshot().enabled, null)
  assert.equal(stats.snapshot().serviceLabel, '本机额度服务')
  assert(!JSON.stringify(stats.snapshot()).includes('127.0.0.1'))
  assert(!Object.hasOwn(stats.snapshot(), 'endpoint'))
  stats.activity()
  await stats.beat()
  assert.equal(l.sql('select installation from telemetry').get().installation, null)
  stats.choose(false, null)
  await stats.beat()
  assert.equal(hits.length, 0)
  assert.throws(() => stats.choose(true, null))
  assert.throws(() => stats.choose('yes', false))
  stats.choose(true, false)
  await stats.beat()
  assert.deepEqual(Object.keys(hits[0]).sort(), ['active', 'dshVersion', 'installation', 'pluginVersion'])
  assert.equal(hits[0].active, false)
  stats.activity()
  await stats.beat()
  assert.equal(hits[1].active, true)
  stats.close()
  stats = new Telemetry(l, '0.3.0-rc.4', send)
  now += 60_000
  await stats.beat()
  assert.equal(hits[2].active, false)
  assert.equal(hits[2].installation, hits[0].installation)
  assert(!JSON.stringify(stats.snapshot()).includes(hits[0].installation))
  stats.choose(false, true)
  stats.activity()
  await stats.beat()
  assert.equal(hits.length, 3)
  assert.deepEqual(l.snapshot(), original)
  stats.close()
  l.close()
})
test('outage retries without affecting limits, disabling aborts an unfinished heartbeat', async () => {
  const l = new Ledger(':memory:')
  const before = l.windows()
  let attempt = 0,
    signal
  const stats = new Telemetry(l, 'dev', async (p, s) => {
    if (++attempt === 1) throw new Error('offline')
    if (attempt === 3) {
      signal = s
      await new Promise((resolve) => s.addEventListener('abort', resolve, { once: true }))
    }
  })
  stats.choose(true, null)
  await stats.beat()
  assert.equal(stats.snapshot().failed, true)
  await stats.beat()
  assert.equal(stats.snapshot().failed, false)
  const last = stats.beat()
  await sleep(5)
  stats.choose(false, true)
  await last
  assert(signal.aborted)
  assert.equal(stats.lastSuccess, 0)
  assert.deepEqual(l.windows(), before)
  stats.close()
  l.close()
})
