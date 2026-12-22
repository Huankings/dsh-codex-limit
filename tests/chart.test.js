import { test } from 'node:test'
import assert from 'node:assert/strict'
import { usageBuckets } from '../src/chart-data.js'
import { Ledger } from '../src/ledger.js'

test('empty columns cover each rolling period without gaps or overlaps', () => {
  const since = Date.UTC(2026, 11, 26, 8, 13)
  for (const days of [1, 7, 30]) {
    const buckets = usageBuckets({ since, trend: [] }, days)
    assert.equal(buckets.length, days === 1 ? 24 : days)
    assert.equal(buckets[0].start, since)
    assert.equal(buckets.at(-1).end, since + days * 86400000)
    for (const [i, b] of buckets.entries()) {
      assert.equal(b.requests + b.money + b.total + b.unknown, 0)
      if (i) assert.equal(buckets[i - 1].end, b.start)
    }
  }
})

test('last column includes the exact query boundary and totals match the ledger', (t) => {
  const now = Date.UTC(2026, 11, 21, 15)
  const ledger = new Ledger(':memory:', () => now)
  t.after(() => ledger.close())
  const insert = ledger.sql('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  for (const [i, hours] of [7 * 24, 24, 1, 0.5, 0].entries()) {
    insert.run('r' + i, now - hours * 3600000, 's', 'w', 'm', 'test', 80, 45, 30, 5, i ? 100 : 0, i ? 0 : 1, 0)
  }
  for (const days of [1, 7, 30]) {
    const data = ledger.stats(days)
    const buckets = usageBuckets(data, days)
    for (const k of ['money', 'requests', 'unknown', 'total']) {
      assert.equal(
        buckets.reduce((sum, b) => sum + b[k], 0),
        data.summary[k],
      )
    }
    assert.equal(buckets.at(-1).requests, days === 1 ? 3 : 4)
  }
})
