import { randomUUID } from 'node:crypto'
import { request, endpoint, serviceLabel, retryDelay } from './network.js'
import pkg from '../package.json' with { type: 'json' }

export const dayOf = (now) => new Date(now + 8 * 3600000).toISOString().slice(0, 10)

// No browser cookies, automatic redirects or remote instructions.
function post(data, signal) {
  return new Promise((resolve, reject) => {
    const req = request(
      endpoint + '/api/v1/heartbeat',
      {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', 'x-dcl-plugin': '1' },
      },
      (res) => {
        res.resume()
        if (res.statusCode === 204) resolve()
        else reject(new Error('统计服务不可用'))
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(data))
  })
}

export class Telemetry {
  constructor(ledger, dshVersion, send = post) {
    this.ledger = ledger
    this.dshVersion = /^[0-9][a-zA-Z0-9.+-]{0,47}$/.test(dshVersion || '') ? dshVersion : 'unknown'
    this.send = send
    this.closed = false
    this.failed = false
    this.lastSuccess = 0
    this.failures = 0
    ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS telemetry (id INTEGER PRIMARY KEY, consent INTEGER, installation TEXT, active_day TEXT);' +
        'INSERT OR IGNORE INTO telemetry (id) VALUES (1);',
    )
    this.refresh()
  }
  refresh() {
    if (this.closed) return
    const row = this.ledger.sql('SELECT * FROM telemetry WHERE id=1').get()
    const next = row.consent === null ? null : !!row.consent
    if (this.enabled === next) return
    this.stop()
    this.enabled = next
    this.failed = false
    this.lastSuccess = 0
    if (next) this.schedule(0)
  }
  choose(enabled, expected) {
    if (typeof enabled !== 'boolean' || (expected !== null && typeof expected !== 'boolean'))
      throw Error('统计选择无效')
    const changed = this.ledger
      .sql(
        'UPDATE telemetry SET consent=?,installation=coalesce(installation,?),active_day=NULL WHERE id=1 AND consent IS ?',
      )
      .run(Number(enabled), enabled ? randomUUID() : null, expected === null ? null : Number(expected))
    this.refresh()
    if (!changed.changes) throw Error('其他窗口已更改统计设置，请刷新后重试')
  }
  snapshot() {
    this.refresh()
    return { enabled: this.enabled, failed: this.failed, lastSuccess: this.lastSuccess, serviceLabel }
  }
  activity() {
    if (this.closed || !this.enabled) return
    const day = dayOf(this.ledger.clock())
    const res = this.ledger
      .sql('UPDATE telemetry SET active_day=? WHERE id=1 AND consent=1 AND active_day IS NOT ?')
      .run(day, day)
    if (res.changes && !this.current) this.schedule(0)
  }
  schedule(delay) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.beat(), delay)
    this.timer.unref()
  }
  async beat() {
    if (this.closed || !this.enabled || this.current) return
    clearTimeout(this.timer)
    const row = this.ledger.sql('SELECT * FROM telemetry WHERE id=1').get()
    if (!row.consent) return this.refresh()
    const controller = (this.current = new AbortController())
    try {
      await this.send(
        {
          installation: row.installation,
          pluginVersion: pkg.version,
          dshVersion: this.dshVersion,
          active: row.active_day === dayOf(this.ledger.clock()),
        },
        AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      )
      if (!controller.signal.aborted) {
        this.lastSuccess = this.ledger.clock()
        this.failed = false
        this.failures = 0
      }
    } catch {
      if (!controller.signal.aborted) {
        this.failed = true
        this.failures++
      }
    } finally {
      if (this.current === controller) {
        this.current = null
        this.schedule(this.failed ? retryDelay(this.failures, 30000, 300000) : 52000 + Math.random() * 6000)
      }
    }
  }
  stop() {
    clearTimeout(this.timer)
    this.current?.abort()
    this.current = null
  }
  close() {
    this.closed = true
    this.stop()
  }
}
