/** Fill gaps on the same rolling hourly/daily scale used by Ledger.stats.
 * A request timestamped exactly at the query time belongs to the last visible column. */
export function usageBuckets({ since, trend }, days) {
  const count = days === 1 ? 24 : days
  const step = days === 1 ? 3600000 : 86400000
  const buckets = Array.from({ length: count }, (_, i) => ({
    start: since + i * step,
    end: since + (i + 1) * step,
    requests: 0,
    total: 0,
    money: 0,
    unknown: 0,
  }))
  for (const row of trend) {
    const bucket = buckets[Math.min(row.name, count - 1)]
    for (const field of ['requests', 'total', 'money', 'unknown']) bucket[field] += row[field] ?? 0
  }
  return buckets
}

export const dimensions = {
  feature: '按功能',
  model: '按模型',
  surface: '按界面',
  initiated: '按轮次发起方式',
}
const palette = ['#43bafa', '#ffb236', '#27ca91', '#e690c9', '#af90ff', '#31c8cf', '#fb8063', '#7796fd']
const blank = () => ({ money: 0, total: 0, requests: 0, unknown: 0 })
function accumulate(to, row) {
  for (const field of ['money', 'total', 'requests', 'unknown']) to[field] += row[field] || 0
  for (const key of ['five', 'week']) if (row[key] != null) to[key] = (to[key] ?? 0) + row[key]
}
export function share(value, total) {
  if (!value || !total) return '0%'
  const pct = (100 * value) / total
  if (pct < 0.1) return '<0.1%'
  if (pct > 99.9 && value < total) return '>99.9%'
  return Number(pct.toFixed(1)) + '%'
}
/** One color per category across the whole period, with daily stacks on the same absolute scale. */
export function breakdown(stats, dimension, field) {
  const groups = new Map()
  const buckets = stats.intervals.map((interval) => ({
    ...interval,
    ...blank(),
    [field]: 0,
    parts: new Map(),
  }))
  for (const row of stats.data) {
    const name = row[dimension] || '未知'
    const bucket = buckets[row.slot]
    if (!groups.has(name)) groups.set(name, { ...blank(), name })
    if (!bucket.parts.has(name)) bucket.parts.set(name, blank())
    accumulate(groups.get(name), row)
    accumulate(bucket.parts.get(name), row)
    accumulate(bucket, row)
  }
  const legend = [...groups.values()].sort(
    (a, b) => b[field] - a[field] || b.total - a.total || a.name.localeCompare(b.name, 'zh-CN'),
  )
  for (const [i, item] of legend.entries()) {
    item.color = palette[i] ?? 'hsl(' + ((i * 137.508) % 360) + ' 67% 65%)'
    item.percent = stats.summary[field] ? share(item[field], stats.summary[field]) : '—'
  }
  for (const b of buckets) {
    b.segments = legend.flatMap(({ name, color }) => {
      const row = b.parts.get(name)
      return row?.[field] ? [{ ...row, name, color }] : []
    })
  }
  return { buckets, legend }
}
