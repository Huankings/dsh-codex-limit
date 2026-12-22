import { randomUUID } from 'node:crypto'
import { check, measure } from './rules.js'
import { retryDelay } from './network.js'
import { ManagedHistory } from './managed-history.js'

const visibility = ['detailed', 'hoverDetails', 'compactHoverMoney', 'compactHoverTokens']
export function visibleInfo(info, connected) {
  if (!info) return info
  const q = info.management
  const flags = Object.fromEntries(visibility.map((k) => [k, connected && q?.policy?.[k] === true]))
  const policy = (p) => {
    if (!p) return p
    const { prices, holidays, ...safe } = p
    for (const key of ['five', 'week'])
      if (safe[key] && !flags.detailed && !flags.hoverDetails) {
        const { limit, ...rule } = safe[key]
        safe[key] = rule
      }
    return { ...safe, ...flags }
  }
  const result = { ...info }
  for (const name of ['plan', 'effective'])
    if (info[name]) result[name] = { ...info[name], policy: policy(info[name].policy) }
  if (q) {
    const { totals, calls, ...rest } = q
    const windows = q.windows.map((w) => {
      const canReset = w.canReset ?? w.used + w.held > 0
      if (flags.detailed) return { ...w, canReset }
      const { on, key, mode, scope, end, blocked } = w
      const percent = w.percent > 0 ? Math.max(0.5, Math.floor(w.percent)) : 0
      return {
        on,
        key,
        mode,
        scope,
        end,
        blocked,
        percent,
        canReset,
        ...(flags.hoverDetails ? { used: w.used, held: w.held, limit: w.limit } : {}),
      }
    })
    result.management = {
      ...rest,
      policy: policy(q.policy),
      windows,
      ...(flags.detailed ? { totals, calls } : {}),
    }
  }
  return result
}

// The cache is only a fail-closed marker and last known view. It never grants a request.
export class Managed {
  constructor(monitor) {
    this.m = monitor
    this.l = monitor.ledger
    this.history = new ManagedHistory(this)
    this.live = new Map()
    this.retryCount = 0
    this.retryAt = 0
    this.opening = new Set()
    this.l.db.exec(
      'CREATE TABLE IF NOT EXISTS managed_view(id INTEGER PRIMARY KEY,body TEXT); CREATE TABLE IF NOT EXISTS settlements(id TEXT PRIMARY KEY,device INTEGER,body TEXT)',
    )
    const row = this.l.sql('SELECT body FROM managed_view WHERE id=1').get()
    this.cached = row ? JSON.parse(row.body) : null
    this.ready = false
    this.emergency = this.cached?.leaving
  }
  get locked() {
    return !!this.cached && !this.emergency
  }
  get cloud() {
    return this.cached?.management
  }
  get allowHistory() {
    return !this.locked
  }
  get reason() {
    if (!this.locked) return ''
    if (this.cloud?.paused) return '服务器已暂停授权'
    if (!this.ready || !this.m.license || this.m.license.state.failed) return '托管服务连接中断'
    if (!this.cloud) return '等待服务器确认'
    return ''
  }
  persist(info) {
    if (this.cached?.device !== info?.device || this.cached?.user !== info?.user || !info?.management?.report)
      this.history.clear()
    this.cached = info
    if (info) this.l.sql('INSERT OR REPLACE INTO managed_view VALUES(1,?)').run(JSON.stringify(info))
    else this.l.sql('DELETE FROM managed_view WHERE id=1').run()
  }
  sync(state) {
    if (this.m.unloaded) return
    this.lastSync = Date.now()
    const info = state.info,
      old = this.cached
    if (this.emergency && info?.management && old?.device === info.device) {
      if (!this.retrying) {
        this.retrying = true
        this.m.license
          ?.run('quota', { action: 'emergency', confirm: true })
          .catch(() => {})
          .finally(() => {
            this.retrying = false
          })
      }
      return
    }
    this.emergency = false
    this.ready = true
    if (info?.management || old) this.persist(info?.management ? info : null)
    if (old?.management && !info?.management) {
      for (const req of this.live.values()) req.cancelled = true
      this.l.notify('托管已结束，已恢复本地配置')
    }
    const event = info?.events?.[0]
    if (event && event.id !== this.eventId) {
      if (this.eventId !== undefined || event.kind === 'notice') this.l.notify(event.text)
      this.eventId = event.id
    }
    this.m.enforce(false)
  }
  async quota(data) {
    check(this.m.license, '授权模块尚未就绪')
    return this.m.license.run('quota', data)
  }
  async mode(p) {
    check(['join', 'leave', 'stay', 'emergency'].includes(p.operation))
    if (p.operation === 'join') {
      check(!this.locked && !this.emergency, '请先同步当前托管状态')
      check(!this.live.size && !this.l.live.size, '请等待正在进行的请求结束')
      const info = this.m.license?.state.info
      check(info?.effective && p.confirm === true && p.device === info.device, '请先验证套餐并确认托管')
      this.ready = false
      this.persist({ ...info, joining: true })
      try {
        await this.quota({ action: 'join', confirm: true, plan: p.plan, version: p.version })
      } catch (e) {
        if (e.status >= 400 && e.status < 500) this.persist(null)
        throw e
      }
    } else {
      check(this.locked, '未开启托管')
      if (p.operation === 'emergency') {
        check(p.confirm === true && p.phrase === '紧急退出', '请确认紧急退出')
        try {
          await this.quota({ action: 'emergency', confirm: true })
        } catch (e) {
          if (e.status || !this.cached) throw e
          this.persist({ device: this.cached.device, leaving: true })
          this.emergency = true
          for (const req of this.live.values()) req.cancelled = true
        }
      } else await this.quota({ action: p.operation })
    }
  }
  snapshot(data) {
    if (this.emergency) return { ...data, emergency: true }
    if (!this.locked) return data
    const info = visibleInfo(this.cached, !this.reason)
    const q = info?.management
    const windows =
      q?.windows ??
      data.windows.map(({ key, mode }) => ({
        key,
        mode,
        canReset: false,
        on: false,
        percent: 0,
        blocked: true,
      }))
    const cards = q?.cards ?? []
    const cfg = {
      ...data.cfg,
      plan: q?.name ?? '托管',
      enabled: true,
      assistant: q?.policy.assistant ?? false,
      warnings: q?.policy.warnings ?? false,
      threshold: q?.policy.threshold ?? 20,
    }
    for (const k of ['five', 'week']) cfg[k] = q?.policy[k] ?? { on: false }
    delete cfg.prices
    delete cfg.holidays
    for (const key of visibility) cfg[key] = q?.policy?.[key] === true
    return {
      ...data,
      managed: true,
      cfg,
      windows,
      cards,
      count: cards.length,
      active: this.live.size,
      reason: this.reason,
      authorization: { ...data.authorization, info, failed: !!this.reason && !q?.paused },
      blocked: !!this.reason || windows.some((w) => w.blocked),
      history: (this.cached.events ?? []).filter((h) =>
        ['grant', 'reset', 'revoke', 'natural', 'use'].includes(h.kind),
      ),
      latest: [],
      blocks: [],
    }
  }
  display(p) {
    const cfg = { ...this.l.s.cfg }
    const allowed = ['indicator', 'panel']
    check(
      p.preferences && Object.keys(p.preferences).every((k) => allowed.includes(k)),
      '托管用量可见性仅由服务器设置',
    )
    for (const k of allowed) {
      if (Object.hasOwn(p.preferences ?? {}, k)) {
        check(typeof p.preferences[k] === 'boolean')
        cfg[k] = p.preferences[k]
      }
    }
    this.l.change({ action: 'save', cfg, revision: p.revision })
  }
  async flush() {
    if (this.flushing || this.m.unloaded || !this.m.license?.state.info || Date.now() < this.retryAt) return
    this.flushing = true
    try {
      const device = this.m.license.state.info.device
      for (const row of this.l.sql('SELECT * FROM settlements WHERE device=? LIMIT 32').all(device)) {
        if (this.live.has(row.id) || this.opening.has(row.id)) continue
        try {
          await this.quota(JSON.parse(row.body))
          if (this.m.unloaded) return
          this.l.sql('DELETE FROM settlements WHERE id=?').run(row.id)
          this.retryCount = 0
          this.retryAt = 0
        } catch (e) {
          this.retryAt = Date.now() + Math.max(e.retryMs || 0, retryDelay(++this.retryCount, 5000))
          return
        }
      }
    } finally {
      this.flushing = false
    }
  }
  record(req, usage, estimated) {
    const body = {
      action: 'settle',
      id: req.id,
      usage: usage ? { hit: usage.hit, miss: usage.miss, output: usage.output, total: usage.total } : null,
      estimated,
    }
    this.l
      .sql('INSERT OR REPLACE INTO settlements VALUES(?,?,?)')
      .run(req.id, req.device, JSON.stringify(body))
    req.saved = Date.now()
    return body
  }
  finishLocal(req) {
    const u = req.actual ?? (req.started ? req.u : null)
    const data = this.record(req, u, !req.actual)
    if (u) {
      // Use the local analysis history without charging the local windows.
      this.l.live.set(req.id, req)
      this.l.finish(req, u, !req.actual)
      if (req.participating) this.m.telemetry.activity()
    }
    return data
  }
  close() {
    this.history.clear()
    for (const req of this.live.values()) this.finishLocal(req)
    this.live.clear()
  }
  async *stream(options, next, meta, input, abort) {
    const id = randomUUID()
    const req = {
      ...meta,
      at: Date.now(),
      id,
      device: this.cached?.device,
      participating: this.m.telemetry.enabled,
      gen: { five: -1, week: -1 },
    }
    let lease
    try {
      check(!this.reason, this.reason)
      // If the reserve response is lost, replay a cancellation, not a debit.
      this.opening.add(id)
      this.record(req, null, true)
      lease = await this.quota({
        action: 'reserve',
        id,
        provider: options.provider,
        model: options.model,
        input,
      })
      check(lease?.allow, '未取得服务器预留额度')
    } catch (e) {
      if (!this.m.unloaded && e.status >= 400 && e.status < 500)
        this.l.sql('DELETE FROM settlements WHERE id=?').run(id)
      if (!this.m.unloaded) this.l.notify(e.message)
      yield abort(e.message)
      return
    } finally {
      this.opening.delete(id)
    }
    if (this.m.unloaded) {
      yield abort('额度服务已关闭')
      return
    }
    const project = (n) => measure({ inputTokens: input, outputTokens: n }, lease.rates)
    let chars = 0,
      renewed = Date.now(),
      output = 0
    req.u = project(0)
    this.live.set(id, req)
    try {
      for await (const chunk of next()) {
        if (this.m.unloaded) {
          yield chunk
          continue
        }
        if (chunk.type === 'usage') {
          req.actual = measure(chunk.usage, lease.rates)
          this.record(req, req.actual, false)
        }
        if (req.cancelled || this.cloud?.paused || !this.locked) {
          yield abort('托管状态已变化')
          return
        }
        const delta = chunk.text ?? chunk.argumentsDelta ?? ''
        if (delta && !req.actual) {
          chars += delta.length + 2 * (delta.match(/[^\x00-\x7f]/g)?.length || 0)
          output = Math.ceil(chars / 4)
        }
        if (
          !req.actual &&
          chunk.type !== 'finish' &&
          (output > lease.allow || Date.now() - renewed > 30000)
        ) {
          try {
            const more = await this.quota({ action: 'extend', id, output })
            check(more?.allow >= output, '预留额度不足')
            lease = more
            renewed = Date.now()
          } catch (e) {
            if (this.m.unloaded) return
            if (output > lease.allow || e.status) {
              req.u = project(Math.min(output, lease.allow))
              req.started ||= !!delta
              this.l.notify(e.message)
              yield abort(e.message)
              return
            }
            renewed = Date.now()
          }
        }
        if (this.m.unloaded) return
        if (
          !req.started &&
          (delta || (chunk.type === 'finish' && !['error', 'aborted'].includes(chunk.reason?.kind)))
        ) {
          req.started = true
          req.saved = 0
        }
        if (!req.actual && req.started) {
          req.u = project(output)
          if (Date.now() - req.saved >= 1000) this.record(req, req.u, true)
        }
        yield chunk
      }
    } finally {
      if (!this.m.unloaded) {
        const data = this.finishLocal(req)
        try {
          await this.quota(data)
          if (!this.m.unloaded) this.l.sql('DELETE FROM settlements WHERE id=?').run(id)
        } catch {
          if (!this.m.unloaded) this.l.notify('结算待同步，联网后自动重试')
        } finally {
          this.live.delete(id)
        }
      }
    }
  }
}
