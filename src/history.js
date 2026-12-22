/** Group only model usage already recorded by this plugin. Never persist prompts or event payloads. */
const HOUR = 3600000
const DAY = 24 * HOUR
const purposes = new Map([
  ['session-title', '聊天标题'],
  ['compaction', '上下文压缩'],
  ['auto-review', '自动授权审查'],
  ['timeline-report', '时间线摘要'],
])
const triggers = new Map([
  ['user', '用户消息'],
  ['retry', '重新尝试'],
  ['schedule', '已安排的跟进'],
  ['session-auto-resume', '继续执行的任务'],
  ['goal', '目标续跑'],
  ['agent-message', '智能体消息'],
  ['subagent-settled', '子智能体完成'],
  ['team-message', '团队消息'],
  ['im', '即时消息'],
  ['webhook', 'Webhook'],
  ['tool-jobs', '后台任务'],
  ['user-question-reply', '用户回答'],
])

export function turnSource(messages) {
  // user-approval is a policy-change notice that can precede the initiating message.
  for (const message of messages) {
    const source = message?.source
    if (!triggers.has(source?.kind)) continue
    return { kind: source.kind, remote: !!source.principal, rpc: !!source.rpcId }
  }
}

export function classify(purpose, source, origin, profile) {
  const aux = purposes.get(purpose)
  const sub = origin === 'subagent'
  const kind = source?.kind
  const feature =
    aux ??
    (purpose !== '对话'
      ? purpose
      : sub
        ? '子智能体'
        : kind === 'schedule'
          ? '自动化任务'
          : origin === 'side'
            ? '侧边会话'
            : '聊天')
  const initiated = aux ?? (sub ? '子智能体' : (triggers.get(kind) ?? '未知'))
  let surface = '未知'
  if (aux) surface = '后台服务'
  else if (sub) surface = '子智能体'
  else if (source?.remote) surface = '远程连接'
  else if (kind === 'im') surface = '即时通讯'
  else if (kind === 'webhook') surface = 'Webhook'
  else if (kind === 'schedule') surface = '自动化任务'
  else if (source?.rpc)
    surface = profile === 'desktop' ? '桌面端' : profile === 'web' ? '网页端' : 'DSH 对话界面'
  else if (profile === 'desktop') surface = '桌面端'
  else if (profile === 'web') surface = '网页端'
  return { feature, initiated, surface }
}

// Days are local calendar days, including today. The 24-hour shortcut keeps rolling hour intervals.
export function historyPeriod(days, page, now) {
  if (![1, 7, 30].includes(days) || !Number.isInteger(page) || page < 0 || page * days >= 90)
    throw Error('历史时间范围无效')
  const hourly = days === 1
  const count = hourly ? 24 : Math.min(days, 90 - page * days)
  const date = new Date(now)
  const at = (i) =>
    hourly
      ? now - (24 * (page + 1) - i) * HOUR
      : new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1 - page * days - count + i).getTime()
  const intervals = Array.from({ length: count }, (_, i) => ({ start: at(i), end: at(i + 1) }))
  return { days, page, intervals, since: at(0), until: at(count), older: (page + 1) * days < 90 }
}

const fields =
  'count(*) AS requests,sum(total) AS total,sum(hit) AS hit,sum(miss) AS miss,sum(output) AS output,sum(money) AS money,sum(unknown) AS unknown,sum(estimated) AS estimated'
export function queryHistory(ledger, days, page) {
  const now = ledger.clock()
  const period = historyPeriod(days, page, now)
  const { since, until, intervals } = period
  const end = Math.min(until + (days === 1 && page === 0 ? 1 : 0), now + 1)
  const where = ' FROM usage WHERE at>=? AND at<?'
  // Return candidates for both rankings so a large cached-input session cannot crowd out a costly one.
  const group = (col) =>
    ledger
      .sql(
        'WITH grouped AS (SELECT ' +
          col +
          ' AS name,' +
          fields +
          where +
          ' GROUP BY 1) ' +
          'SELECT * FROM (SELECT * FROM grouped ORDER BY total DESC,name LIMIT 100) UNION ' +
          'SELECT * FROM (SELECT * FROM grouped ORDER BY money DESC,name LIMIT 100)',
      )
      .all(since, end)
  const split =
    'CASE ' +
    intervals
      .slice(0, -1)
      .map((x, i) => 'WHEN at<' + x.end + ' THEN ' + i)
      .join(' ') +
    ' ELSE ' +
    (intervals.length - 1) +
    ' END'
  const data = ledger
    .sql(
      'SELECT ' +
        split +
        ' AS slot,model,purpose,feature,initiated,surface,' +
        fields +
        ' FROM usage LEFT JOIN usage_meta ON usage.id=usage_meta.request WHERE at>=? AND at<? GROUP BY 1,2,3,4,5,6 ORDER BY 1',
    )
    .all(since, end)
  for (const r of data) if (!r.feature) Object.assign(r, classify(r.purpose))
  return {
    ...period,
    summary: ledger.sql('SELECT ' + fields + where).get(since, end),
    data,
    model: group('model'),
    session: group('session'),
    workspace: group('workspace'),
  }
}

export function saveMeta(ledger, id, meta) {
  ledger
    .sql('INSERT OR IGNORE INTO usage_meta(request,feature,initiated,surface) VALUES(?,?,?,?)')
    .run(id, meta.feature, meta.initiated, meta.surface)
}

// Restore the initiator only when a dated model request falls inside a recorded turn.
// Ignore inherited turns, later steering, message text and tool arguments.
export async function historicalTurns(reader, signal) {
  const turns = []
  let turn
  for (let offset = reader.inheritedEventCount || 0; ; ) {
    const { events } = await reader.read(offset, 256, { signal })
    if (!events.length) break
    for (const event of events) {
      if (event.type === 'turn/start') {
        turn = { start: event.time, end: Infinity }
        turns.push(turn)
      } else if (event.type === 'turn/end' && turn) {
        turn.end = event.time
        turn = undefined
      } else if (turn && event.type === 'step/start' && event.data.step > 1) {
        turn.later = true
      } else if (turn && !turn.later && !turn.source && event.type === 'user/message') {
        turn.source = turnSource([event.data])
      }
    }
    offset += events.length
  }
  return turns.filter((t) => Number.isFinite(t.end))
}

export async function completeHistory(ctx, ledger, signal) {
  const storage = ctx.get('sessionPersistence')
  if (!storage) return
  // Also recompute classifications made from policy notices in the first 1.1 build.
  const missing = "(request IS NULL OR initiated='用户审批')"
  const sessions = ledger
    .sql(
      'SELECT DISTINCT session FROM usage LEFT JOIN usage_meta ON request=id WHERE ' +
        missing +
        " AND session<>'' AND purpose='对话' AND at>=?",
    )
    .all(ledger.clock() - 90 * DAY)
  for (const { session } of sessions) {
    if (signal.aborted) return
    let reader, turns, origin
    try {
      reader = await storage.open(session, 'read')
      origin = reader.header.origin
      turns = await historicalTurns(reader, signal)
    } catch {
      // Archived or unavailable sessions keep their recorded purpose, with unknown initiator.
      continue
    } finally {
      if (reader) await reader.close()
    }
    if (signal.aborted) return
    const pending = ledger
      .sql(
        'SELECT id,at,purpose,initiated FROM usage LEFT JOIN usage_meta ON request=id WHERE ' +
          missing +
          ' AND session=? ORDER BY at',
      )
      .all(session)
    let i = 0
    ledger.db.exec('BEGIN IMMEDIATE')
    try {
      const save = ledger.sql(
        "INSERT INTO usage_meta(request,feature,initiated,surface) VALUES(?,?,?,?) ON CONFLICT(request) DO UPDATE SET feature=excluded.feature,initiated=excluded.initiated,surface=excluded.surface WHERE usage_meta.initiated='用户审批'",
      )
      for (const req of pending) {
        while (i < turns.length && turns[i].end < req.at) i++
        const source = turns[i]?.start <= req.at ? turns[i].source : undefined
        if (source || origin || purposes.has(req.purpose) || req.initiated === '用户审批') {
          const meta = classify(req.purpose, source, origin)
          save.run(req.id, meta.feature, meta.initiated, meta.surface)
        }
      }
      ledger.db.exec('COMMIT')
    } catch (e) {
      ledger.db.exec('ROLLBACK')
      throw e
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}
