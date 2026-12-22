import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Ledger } from '../src/ledger.js'
import { Monitor } from '../src/host.js'
import { share, breakdown, dimensions } from '../src/chart-data.js'
import { historyPeriod, queryHistory, classify, turnSource, completeHistory } from '../src/history.js'

const now = new Date(2026, 11, 21, 17, 15).getTime()
function fixture(t) {
  const l = new Ledger(':memory:', () => now)
  t.after(() => l.close())
  return l
}
test('history dates include today, move in complete pages and stop at the retention limit', () => {
  const cur = historyPeriod(7, 0, now)
  assert.equal(cur.since, new Date(2026, 11, 15).getTime())
  assert.equal(cur.until, new Date(2026, 11, 22).getTime())
  assert.equal(historyPeriod(7, 1, now).until, cur.since)
  assert.equal(historyPeriod(30, 0, now).since, new Date(2026, 10, 22).getTime())
  assert.equal(historyPeriod(30, 2, now).older, false)
  assert.equal(historyPeriod(7, 12, now).intervals.length, 6)
  for (const page of [-1, 0.5, 13, Infinity]) assert.throws(() => historyPeriod(7, page, now))
  assert.throws(() => historyPeriod(14, 0, now))
})
test('the midnight boundary belongs to one period only, and all metrics agree in each grouping', (t) => {
  const l = fixture(t)
  const at = historyPeriod(7, 0, now).since
  const insert = l.sql('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  for (const [index, stamp] of [at - 1, at, at + 1, now].entries()) {
    const id = 'r' + index
    insert.run(
      id,
      stamp,
      's' + index,
      'demo',
      'm' + (index % 2),
      '对话',
      100 + index,
      100,
      0,
      index,
      index * 100,
      0,
      0,
    )
    l.sql('INSERT INTO usage_meta VALUES(?,?,?,?)').run(id, 'f' + index, 't' + index, 'i' + index)
  }
  assert.equal(queryHistory(l, 7, 1).summary.requests, 1)
  const stats = queryHistory(l, 7, 0)
  assert.equal(stats.summary.requests, 3)
  for (const dim of Object.keys(dimensions))
    for (const field of ['money', 'total']) {
      const { legend, buckets } = breakdown(stats, dim, field)
      assert.equal(buckets[0].requests, 2)
      assert.equal(buckets[1].requests, 0)
      assert.equal(buckets.at(-1).requests, 1)
      assert.equal(
        legend.reduce((a, b) => a + b[field], 0),
        stats.summary[field],
      )
      assert(legend[0][field] >= legend[1][field])
      for (const b of buckets)
        assert.equal(
          b.segments.reduce((a, c) => a + c[field], 0),
          b[field],
        )
    }
  assert.equal(share(1, 5000), '<0.1%')
  assert.equal(share(0, 0), '0%')
  assert.equal(share(55, 100), '55%')
  assert.equal(share(729, 1000), '72.9%')
})
test('use declared metadata for auxiliary tasks, scheduled prompts, remote and child sessions', () => {
  assert.equal(classify('session-title').feature, '聊天标题')
  assert.equal(classify('compaction').feature, '上下文压缩')
  assert.equal(classify('对话', { kind: 'schedule' }).initiated, '已安排的跟进')
  assert.equal(classify('对话', { kind: 'user' }, 'subagent').feature, '子智能体')
  assert.equal(classify('对话', { kind: 'user', remote: true }).surface, '远程连接')
  assert.equal(classify('对话').initiated, '未知')
  assert.equal(turnSource([{ source: { kind: 'runtime-context' } }]), undefined)
})
test('an agent keeps its original trigger until a new turn starts', async (t) => {
  const l = fixture(t)
  const agent = { session: { header: {} } }
  const ctx = {
    agents: { get: () => agent },
    get: (k) => (k === 'profileContext' ? { name: 'desktop' } : undefined),
  }
  const m = new Monitor(ctx, l)
  for (const [turn, kind] of [
    [1, 'user'],
    [1, 'agent-message'],
    [2, 'schedule'],
  ]) {
    await m.step({ agent, turn, messages: [{ source: { kind } }] }, () => true)
    await Array.fromAsync(
      m.stream({ model: 'deepseek-flash', provider: 'test', sessionId: 's', messages: [] }, async function* () {
        yield { type: 'usage', usage: { inputTokens: 123, outputTokens: 100 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }),
    )
  }
  const stats = queryHistory(l, 7, 0)
  assert.equal(stats.data.find((x) => x.initiated === '用户消息').requests, 2)
  assert.equal(stats.data.find((x) => x.feature === '自动化任务').requests, 1)
})
test('policy change notices never replace the real turn initiator', () => {
  const notice = { source: { kind: 'user-approval' } }
  assert.equal(turnSource([notice]), undefined)
  assert.equal(turnSource([notice, { source: { kind: 'user', rpcId: 'x' } }]).kind, 'user')
  assert.equal(turnSource([notice, { source: { kind: 'schedule' } }]).kind, 'schedule')
})
test('legacy enrichment reads only matching turns, skips inherited messages and keeps totals intact', async (t) => {
  const l = fixture(t)
  const insert = l.sql('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  for (const [i, ms] of [-100, -80, -55, -35].entries())
    insert.run('r' + i, now + ms, 's', 'w', 'm', '对话', 1, 1, 0, 0, 20, 0, 0)
  l.sql("INSERT INTO usage_meta VALUES('r3','聊天','用户审批','未知')").run()
  const events = [
    { type: 'turn/start', time: now - 101 },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    { type: 'turn/end', time: now - 99 },
    { type: 'turn/start', time: now - 90 },
    { type: 'user/message', data: { source: { kind: 'schedule' } } },
    { type: 'step/start', data: { step: 2 } },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    { type: 'turn/end', time: now - 60 },
    { type: 'turn/start', time: now - 40 },
    { type: 'user/message', data: { source: { kind: 'user-approval' } } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'x' } } },
    { type: 'turn/end', time: now - 10 },
  ]
  let closed = false
  const reader = {
    header: {},
    inheritedEventCount: 3,
    read: async (offset) => ({ events: events.slice(offset, offset + 3) }),
    close: async () => {
      closed = true
    },
  }
  const ctx = {
    get: () => ({
      open: async (id, mode) => {
        assert.equal(mode, 'read')
        return reader
      },
    }),
  }
  const before = queryHistory(l, 7, 0).summary
  await completeHistory(ctx, l, new AbortController().signal)
  assert(closed)
  const after = queryHistory(l, 7, 0)
  assert.deepEqual(after.summary, before)
  assert.equal(after.data.find((x) => x.initiated === '未知').requests, 2)
  assert.equal(after.data.find((x) => x.initiated === '用户消息').requests, 1)
  assert.equal(after.data.find((x) => x.initiated === '已安排的跟进').requests, 1)
})
