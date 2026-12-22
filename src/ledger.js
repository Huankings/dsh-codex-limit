import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { saveMeta } from './history.js'
import {
  defaults,
  config,
  keys,
  labels,
  hours,
  check,
  view,
  emptyWindow,
  measure,
  add,
  amount,
  cap,
} from './rules.js'
const DAY = 86400000
const targets = (t) => (t === 'all' ? keys : keys.filter((k) => k === t))
const initial = () => ({
  cfg: structuredClone(defaults),
  revision: 0,
  five: emptyWindow(),
  week: emptyWindow(),
})
const validCard = (c, now) => !c.expiry || c.expiry > now

/** One synchronous write transaction per admission, settlement or management operation.
 * Distinct generation IDs keep late requests out of a refreshed window. */
export class Ledger {
  constructor(path, clock = Date.now) {
    this.clock = clock
    this.db = new DatabaseSync(path)
    this.db.exec(
      'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;' +
        'CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, body TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY, target TEXT, at INTEGER, expiry INTEGER);' +
        'CREATE TABLE IF NOT EXISTS history(at INTEGER, text TEXT);' +
        'CREATE TABLE IF NOT EXISTS blocks(at INTEGER, reason TEXT);' +
        'CREATE TABLE IF NOT EXISTS usage(id TEXT PRIMARY KEY, at INTEGER, session TEXT, workspace TEXT, model TEXT, purpose TEXT, total INTEGER, miss INTEGER, hit INTEGER, output INTEGER, money INTEGER, unknown INTEGER, estimated INTEGER);' +
        'CREATE INDEX IF NOT EXISTS usage_time ON usage(at);' +
        'CREATE TABLE IF NOT EXISTS usage_meta(request TEXT PRIMARY KEY REFERENCES usage(id) ON DELETE CASCADE, feature TEXT, initiated TEXT, surface TEXT);' +
        'CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY, at INTEGER);',
    )
    this.sql('INSERT OR IGNORE INTO state VALUES(1,?)').run(JSON.stringify(initial()))
    this.live = new Map()
    this.event = null
    this.sql('DELETE FROM usage WHERE at<?').run(this.clock() - 90 * DAY)
    this.sql('DELETE FROM history WHERE at<?').run(this.clock() - 365 * DAY)
    this.sql('DELETE FROM blocks WHERE at<?').run(this.clock() - 30 * DAY)
    this.sql('DELETE FROM cards WHERE expiry>0 AND expiry<=?').run(this.clock())
    this.refresh()
  }
  sql(q) {
    return this.db.prepare(q)
  }
  notify(text) {
    this.event = { id: randomUUID(), text }
  }
  history(text) {
    this.sql('INSERT INTO history VALUES(?,?)').run(this.clock(), text)
  }
  logBlock(reason) {
    this.sql('INSERT INTO blocks VALUES(?,?)').run(this.clock(), reason)
  }
  refresh() {
    this.s = JSON.parse(this.sql('SELECT body FROM state WHERE id=1').get().body)
    if (keys.some((k) => this.expired(k))) this.write(() => {})
  }
  expired(k) {
    const t = this.s[k].start
    return t && this.clock() >= t + hours[k] * 3600000
  }
  write(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.s = JSON.parse(this.sql('SELECT body FROM state WHERE id=1').get().body)
      for (const k of keys)
        if (this.expired(k)) {
          this.s[k] = emptyWindow(this.s[k].id + 1)
          this.history(labels[k] + '自然重置')
        }
      const result = fn()
      this.sql('UPDATE state SET body=? WHERE id=1').run(JSON.stringify(this.s))
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      this.s = JSON.parse(this.sql('SELECT body FROM state WHERE id=1').get().body)
      throw e
    }
  }
  windows() {
    return keys.map((k) => {
      const w = this.s[k],
        live = emptyWindow().sum
      for (const req of this.live.values()) if (req.gen[k] === w.id) add(live, req.u)
      return view(this.s.cfg, k, w, live)
    })
  }
  cards() {
    return this.sql('SELECT * FROM cards WHERE expiry=0 OR expiry>? ORDER BY expiry=0,expiry,at,rowid').all(
      this.clock(),
    )
  }
  snapshot(detail = false) {
    this.refresh()
    const cards = this.cards(),
      windows = this.windows()
    const data = {
      cfg: this.s.cfg,
      revision: this.s.revision,
      windows,
      blocked: windows.some((x) => x.blocked),
      event: this.event,
      count: cards.length,
      active: this.live.size,
    }
    if (detail) {
      data.cards = cards
      data.history = this.sql('SELECT * FROM history WHERE at>=? ORDER BY rowid DESC LIMIT 500').all(
        this.clock() - 30 * DAY,
      )
      data.latest = this.sql('SELECT * FROM usage ORDER BY rowid DESC LIMIT 12').all()
      data.blocks = this.sql('SELECT * FROM blocks ORDER BY rowid DESC LIMIT 12').all()
    }
    return data
  }
  stats(days) {
    check([1, 7, 30].includes(days))
    const since = this.clock() - days * DAY
    const fields =
      'count(*) AS requests,sum(total) AS total,sum(hit) AS hit,sum(miss) AS miss,sum(output) AS output,sum(money) AS money,sum(unknown) AS unknown,sum(estimated) AS estimated'
    const group = (col, order = 'total DESC') =>
      this.sql(
        'SELECT ' +
          col +
          ' AS name,' +
          fields +
          ' FROM usage WHERE at>=? GROUP BY 1 ORDER BY ' +
          order +
          ' LIMIT 100',
      ).all(since)
    return {
      since,
      summary: this.sql('SELECT ' + fields + ' FROM usage WHERE at>=?').get(since),
      trend: group('CAST((at-' + since + ')/' + (days === 1 ? 3600000 : DAY) + ' AS INTEGER)', '1'),
      model: group('model'),
      session: group('session'),
      workspace: group('workspace'),
    }
  }
  // In-flight estimates live only for the lifetime of the corresponding request.
  begin(meta, u) {
    const req = this.write(() => {
      const c = this.s.cfg
      for (const w of this.windows()) {
        const rule = c[w.key]
        if (c.enabled && rule.on) {
          check(!w.blocked, '额度已耗尽')
          check(!u.unknown || rule.mode !== 'money', '未配置 ' + meta.model + ' 的价格，请在额度设置中补充')
          check(
            amount(rule, u) <= w.remaining,
            '预计本次输入超过' + labels[w.key] + '的剩余额度，请缩短输入或重置',
          )
        }
      }
      const gen = {}
      for (const k of keys) {
        this.s[k].start ||= this.clock()
        gen[k] = this.s[k].id
      }
      return { id: randomUUID(), at: this.clock(), ...meta, gen, u }
    })
    this.live.set(req.id, req)
    return req
  }
  finish(req, u, estimated = false) {
    if (!this.live.has(req.id)) return
    this.write(() => {
      if (!u) {
        for (const k of keys) {
          const w = this.s[k]
          if (
            w.id === req.gen[k] &&
            !w.simulated &&
            !w.sum.total &&
            ![...this.live.values()].some((other) => other !== req && other.gen[k] === w.id)
          )
            w.start = 0
        }
        return
      }
      const commit = this.sql('INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        req.id,
        req.at,
        req.session,
        req.workspace,
        req.model,
        req.purpose,
        u.total,
        u.miss,
        u.hit,
        u.output,
        u.money,
        u.unknown,
        +estimated,
      )
      if (commit.changes) {
        if (req.meta) saveMeta(this, req.id, req.meta)
        for (const k of keys) if (req.gen[k] === this.s[k].id) add(this.s[k].sum, u)
      }
    })
    this.live.delete(req.id)
  }
  reset(target, why, onlyUsed = false) {
    const changes = []
    for (const w of this.windows()) {
      if (!targets(target).includes(w.key) || (onlyUsed && (!w.on || w.used + w.held === 0))) continue
      const k = w.key
      this.s[k] = emptyWindow(this.s[k].id + 1)
      changes.push(labels[k] + ' ' + Math.floor(w.percent) + '% → 100%')
    }
    check(changes.length > 0, '没有可恢复的额度')
    this.history(why + ' · ' + changes.join('，'))
  }
  consume(id, assistant) {
    const card = this.sql('SELECT * FROM cards WHERE id=?').get(id)
    check(card && validCard(card, this.clock()), '重置卡已使用或过期')
    this.reset(card.target, assistant ? '助手已使用重置卡' : '已使用重置卡', true)
    this.sql('DELETE FROM cards WHERE id=?').run(id)
  }
  assistant(rpcId) {
    this.write(() => {
      check(this.s.cfg.assistant, '尚未允许助手使用用量重置次数')
      check(this.s.cfg.enabled, '额度限制未开启')
      const low = this.windows().filter((w) => w.on && w.percent <= 10)
      check(low.length > 0, '仅在剩余额度不超过 10% 时可委托助手重置')
      const card =
        this.cards().find((x) => low.every((w) => targets(x.target).includes(w.key))) ||
        this.cards().find((x) => low.some((w) => targets(x.target).includes(w.key)))
      check(card, '没有适用的重置卡')
      check(
        this.sql('INSERT OR IGNORE INTO commands VALUES(?,?)').run(String(rpcId), this.clock()).changes,
        '该请求已处理',
      )
      this.consume(card.id, true)
    })
    this.notify('助手已按你的明确请求使用 1 张重置卡')
  }
  change(p) {
    this.write(() => {
      const { action, target } = p
      if (['grant', 'reset', 'simulate', 'timer'].includes(action)) check(targets(target).length)
      switch (action) {
        case 'save': {
          check(this.s.revision === p.revision, '设置已在其他窗口更改，请重新打开设置')
          const cfg = config(p.cfg)
          for (const k of keys)
            if (JSON.stringify(cfg[k]) !== JSON.stringify(this.s.cfg[k])) this.s[k].simulated = null
          this.s.cfg = cfg
          this.s.revision++
          break
        }
        case 'grant': {
          check(Number.isInteger(p.count) && p.count >= 1 && p.count <= 100, '每次可发放 1 到 100 张')
          check(this.cards().length + p.count <= 1000, '可用卡片最多 1000 张')
          check(
            p.expiry === 0 || (Number.isSafeInteger(p.expiry) && p.expiry > this.clock()),
            '有效期应晚于当前时间',
          )
          const insert = this.sql('INSERT INTO cards VALUES(?,?,?,?)')
          for (let i = 0; i < p.count; i++) insert.run(randomUUID(), target, this.clock(), p.expiry)
          this.history('已获得重置卡 · ' + labels[target] + ' × ' + p.count)
          break
        }
        case 'revoke': {
          check(this.sql('DELETE FROM cards WHERE id=?').run(p.id).changes, '找不到这张卡')
          this.history('已撤销 1 张未使用的重置卡')
          break
        }
        case 'use':
          this.consume(p.id, false)
          break
        case 'reset':
          this.reset(target, '调试重置')
          break
        case 'timer':
          check(Number.isSafeInteger(p.end) && p.end > this.clock(), '重置时间无效')
          for (const k of targets(target)) {
            check(p.end <= this.clock() + hours[k] * 3600000, '超出本周期长度')
            this.s[k].start = p.end - hours[k] * 3600000
          }
          this.history('调试 · 修改' + labels[target] + '重置时间')
          break
        case 'simulate':
          for (const k of targets(target)) {
            const rule = this.s.cfg[k]
            const fraction = p.used != null ? p.used / cap(rule) : 1 - p.percent / 100
            check(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1, '模拟数值应在限额范围内')
            this.s[k].simulated = { fraction, base: amount(rule, this.s[k].sum) }
            this.s[k].start ||= this.clock()
          }
          break
        case 'clear':
          for (const k of keys) this.s[k].simulated = null
          break
        default:
          throw new Error('未知操作')
      }
    })
  }
  close() {
    this.db.close()
  }
}
