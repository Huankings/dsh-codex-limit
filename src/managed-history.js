import { historyPeriod, classify } from './history.js'
import { check } from './rules.js'

const keys = ['five', 'week']
const empty = () => ({ five: 0, week: 0 })
const add = (to, row) => {
  for (const key of keys) to[key] += row[key] ?? 0
}

// Join only receipts belonging to this license. Never send local session names,
// workspace paths or feature metadata to the remote budget API.
export function groupReport(period, items, lookup) {
  const { intervals } = period
  const summary = { ...empty(), fiveOutput: 0, weekOutput: 0, partial: {}, hasUsage: false }
  const groups = new Map(),
    rankings = { session: new Map(), model: new Map(), workspace: new Map() }
  let slot = 0
  for (const row of items) {
    if (row.at < period.since || row.at >= period.until + (period.days === 1 && period.page === 0 ? 1 : 0))
      continue
    while (slot + 1 < intervals.length && row.at >= intervals[slot].end) slot++
    const local = row.ref ? lookup(row.ref) : null
    const other = row.ref ? '未分类' : '其他设备'
    const tags = local?.feature ? local : local ? classify(local.purpose) : null
    const feature = tags?.feature || other,
      initiated = tags?.initiated || other,
      surface = tags?.surface || other
    const model = row.model || '未知模型'
    const id = JSON.stringify([slot, model, feature, initiated, surface])
    if (!groups.has(id)) groups.set(id, { slot, model, feature, initiated, surface, ...empty() })
    summary.hasUsage = true
    for (const key of keys) {
      if (row[key] === null) summary.partial[key] = true
      if (row[key] != null) {
        check(
          Number.isFinite(row[key]) &&
            row[key] >= 0 &&
            Number.isFinite(row[key + 'Output']) &&
            row[key + 'Output'] >= 0 &&
            row[key + 'Output'] <= row[key],
          '无效的百分比记录',
        )
        summary[key + 'Output'] += row[key + 'Output']
      }
    }
    add(summary, row)
    add(groups.get(id), row)
    for (const [kind, name] of [
      ['session', local?.session || other],
      ['model', model],
      ['workspace', local?.workspace || other],
    ]) {
      const ranking = rankings[kind]
      if (!ranking.has(name)) ranking.set(name, { name, ...empty() })
      add(ranking.get(name), row)
    }
  }
  const out = { ...period, summary, data: [...groups.values()] }
  for (const [kind, ranking] of Object.entries(rankings)) {
    const candidates = [...ranking.values()]
    out[kind] = [
      ...new Set(
        keys.flatMap((key) =>
          candidates
            .slice()
            .sort((a, b) => b[key] - a[key])
            .slice(0, 100),
        ),
      ),
    ]
  }
  return out
}

export class ManagedHistory {
  constructor(owner) {
    this.owner = owner
    this.cache = new Map()
  }
  clear() {
    this.cache.clear()
  }
  async read(days, page = 0) {
    const o = this.owner
    check(o.locked && !o.reason, '托管未同步，请稍后重试')
    const { user, device, management } = o.cached
    const version = management?.report?.revision
    check(version, '当前服务器尚未启用百分比历史')
    const period = historyPeriod(
      days,
      page,
      o.lastSync ? o.cached.now + Math.max(0, Date.now() - o.lastSync) : o.l.clock(),
    )
    // Cache the rolling range to the minute and share one in-flight read across windows.
    const key = [user, device, version, days, page, Math.floor(period.since / 60000)].join(':')
    if (!this.cache.has(key)) {
      if (this.cache.size >= 6) this.cache.delete(this.cache.keys().next().value)
      const task = this.load(period, version)
      this.cache.set(key, task)
      task.catch(() => {
        if (this.cache.get(key) === task) this.cache.delete(key)
      })
    }
    const result = await this.cache.get(key)
    check(
      !o.m.unloaded &&
        o.locked &&
        !o.reason &&
        o.cached?.device === device &&
        o.cached?.user === user &&
        o.cloud?.report?.revision === version,
      '托管状态已变化，请刷新',
    )
    return result
  }
  async load(period, revision) {
    const o = this.owner,
      rows = []
    let cursor
    do {
      const part = await o.quota({
        action: 'percentHistory',
        from: period.since,
        until: period.until + (period.days === 1 && period.page === 0 ? 1 : 0),
        revision,
        cursor,
      })
      check(
        !o.m.unloaded && o.locked && !o.reason && part?.revision === revision && Array.isArray(part.items),
        '用量已更新，请刷新',
      )
      rows.push(...part.items)
      if (part.cursor)
        check(
          part.items.length > 0 &&
            (!cursor ||
              part.cursor.at > cursor.at ||
              (part.cursor.at === cursor.at && part.cursor.id > cursor.id)),
          '无效的历史分页',
        )
      cursor = part.cursor
    } while (cursor)
    const stmt = o.l.sql(
      'SELECT session,workspace,purpose,feature,initiated,surface FROM usage LEFT JOIN usage_meta ON usage_meta.request=usage.id WHERE usage.id=?',
    )
    return groupReport(period, rows, (id) => stmt.get(id))
  }
}
