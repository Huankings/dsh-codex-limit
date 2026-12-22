import test from 'node:test'
import assert from 'node:assert/strict'
import { groupReport, ManagedHistory } from '../src/managed-history.js'
import { historyPeriod } from '../src/history.js'
import { breakdown } from '../src/chart-data.js'

const now = new Date(2026, 11, 22, 17, 30).getTime()
const p = historyPeriod(7, 0, now)
const sample = (at, ref, five, week) => ({
  at,
  ref,
  five,
  week,
  fiveOutput: five / 4,
  weekOutput: week / 2,
  model: 'model-A',
  money: 84,
  total: 86000,
  requests: 9,
  limit: 800,
})
const find = (ref) => ({
  session: 'S' + ref,
  workspace: 'W',
  feature: '聊天',
  initiated: '用户消息',
  surface: '网页端',
})
test('percent axes, small segment, group share and totals above one cycle; no raw fields survive projection', () => {
  const data = groupReport(
    p,
    [
      sample(p.since - 1, 'bad', 2, 2),
      sample(p.since, '1', 110, 0.02),
      sample(p.intervals[2].start, '2', 20, 5),
      sample(p.until - 1, undefined, 30, 5),
      sample(p.until, 'bad', 2, 2),
    ],
    find,
  )
  assert.equal(data.summary.five, 160)
  assert.equal(data.summary.week, 10.02)
  assert.equal(data.summary.fiveOutput, 40)
  assert.equal(data.summary.weekOutput, 5.01)
  const series = breakdown(data, 'feature', 'five')
  assert.equal(series.buckets[0].five, 110)
  assert.equal(series.buckets[1].five, 0)
  assert.equal(series.buckets[2].five, 20)
  assert.equal(series.buckets[6].five, 30)
  assert.equal(series.legend[0].percent, '81.3%')
  assert.equal(series.legend[1].name, '其他设备')
  assert.equal(data.session.length, 3)
  assert(!/"(money|limit|requests|ref|total|hit|output|held|id|token|usage)":/.test(JSON.stringify(data)))
})
test('single period, output-only and unknown historical prices; missing local mapping is not another device', () => {
  const data = groupReport(
    p,
    [{ at: now, ref: 'gone', model: 'unknown', week: null, five: 1.5, fiveOutput: 1.5 }],
    () => null,
  )
  assert.equal(data.summary.partial.week, true)
  assert.equal(data.summary.five, 1.5)
  assert.equal(data.summary.fiveOutput, 1.5)
  assert.equal(data.session[0].name, '未分类')
  assert.equal(data.summary.week, 0)
  assert(!groupReport(p, [], find).summary.hasUsage)
})
function stub() {
  const o = {
    locked: true,
    m: {},
    l: { clock: () => now, sql: () => ({ get: find }) },
    cached: { user: 'u1', device: 1, management: { report: { revision: '1.1.1' } } },
  }
  o.cloud = o.cached.management
  o.history = new ManagedHistory(o)
  return o
}
test('cache merges simultaneous requests, paginates once, invalidates on revision and rejects paused/unsupported service', async () => {
  const o = stub()
  let calls = 0
  o.quota = async ({ cursor, revision }) => {
    calls++
    return {
      items: [sample(now - 500, '1', 10, 3)],
      cursor: cursor ? null : { at: now - 500, id: '1' },
      revision,
    }
  }
  const [r, s] = await Promise.all([o.history.read(7), o.history.read(7)])
  assert.equal(calls, 2)
  assert.equal(s, r)
  assert.equal(r.summary.week, 6)
  await o.history.read(7)
  assert.equal(calls, 2)
  o.cloud.report.revision = '1.1.2'
  await o.history.read(7)
  assert.equal(calls, 4)
  o.reason = 'offline'
  await assert.rejects(o.history.read(7), /未同步/)
  o.reason = ''
  o.cloud.report = undefined
  await assert.rejects(o.history.read(7), /服务器尚未/)
})
test('stale receipt response cannot cross a change of authorization', async () => {
  const o = stub()
  o.quota = async ({ revision }) => {
    o.cached.device = 3
    return { items: [], revision }
  }
  await assert.rejects(o.history.read(30), /状态已变化/)
})
