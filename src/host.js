import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { Ledger } from './ledger.js'
import { Telemetry } from './telemetry.js'
import { Managed, visibleInfo } from './managed.js'
import { scopeId, closePool, publicMessage } from './network.js'
import { LicenseClient } from './license.js'
import { classify, completeHistory, queryHistory, turnSource } from './history.js'
import { assistantRequest, measure, price, labels } from './rules.js'
export const name = 'dsh-codex-limit'
const exhausted = '额度已耗尽'
const route = '/dsh-codex-limit/api'
const aborted = (message) => ({
  type: 'finish',
  reason: { kind: 'aborted', failure: { code: 'ABORTED', message } },
})

/** DSH's adapter publishes exact usage at the end. Before that, reserve the prompt
 * and count cumulative output rather than rounding each small delta separately. */
function estimate(options, ctx) {
  const meter = ctx.get('tokenMeter')
  let input = Math.ceil(((options.system?.length || 0) + JSON.stringify(options.tools || []).length) / 4)
  for (const message of options.messages) {
    try {
      input += meter
        ? meter.estimateMessage(message)
        : Math.ceil(JSON.stringify(message.content).length / 4) + 4
    } catch {
      input += Math.ceil(JSON.stringify(message.content).length / 4) + 4
    }
  }
  return input
}
function workspace(ctx, session) {
  try {
    return (
      ctx
        .get('workspaceRegistry')
        ?.list()
        .find((w) => w.sessionIds.includes(session))?.title || ''
    )
  } catch {
    return ''
  }
}
function safeStop(fn) {
  try {
    fn()
  } catch (e) {
    console.warn('[dsh-codex-limit] 停止失败', e.message)
  }
}
export class Monitor {
  constructor(ctx, ledger) {
    this.ctx = ctx
    this.ledger = ledger
    this.stopped = false
    this.unloaded = false
    this.turns = new WeakMap()
    this.lifecycle = new AbortController()
    this.telemetry = new Telemetry(ledger, ctx.get('clientModules')?.graph?.()?.release?.version)
    this.license = null
    this.managed = new Managed(this)
  }
  stop() {
    const ctx = this.ctx,
      jobs = ctx.get('jobs')
    for (const req of this.ledger.live.values()) req.cancelled = true
    for (const req of this.managed.live.values()) req.cancelled = true
    for (const agent of ctx.agents.list()) {
      if (agent.status === 'running')
        safeStop(() => agent.cancel({ kind: 'hook', reason: exhausted }, { keepInbox: true }))
      if (jobs)
        safeStop(() => {
          for (const job of jobs.list(agent.id)) {
            if (job.status === 'running' && job.owner === agent.id)
              safeStop(() => jobs.kill(job.id, agent.id, exhausted))
          }
        })
    }
  }
  enforce(refresh = true) {
    const l = this.ledger
    if (refresh) l.refresh()
    const m = this.managed
    const limits = (m.locked ? (m.cloud?.windows ?? []) : l.windows()).filter((w) => w.blocked)
    const blocked = limits.length > 0 || !!m.cloud?.paused
    if (blocked && !this.stopped) {
      this.stopped = true
      l.notify(m.cloud?.paused ? '服务器已暂停授权' : exhausted)
      this.stop()
      l.logBlock(
        m.cloud?.paused
          ? '服务器已暂停授权'
          : limits.map((w) => labels[w.key] + (w.simulated ? '（模拟）' : '')).join('、') + '已耗尽',
      )
    }
    this.stopped = blocked
    return blocked
  }
  async step({ messages, agent, turn }, next) {
    const l = this.ledger
    l.refresh()
    if (messages.length === 1 && assistantRequest(messages[0])) {
      try {
        if (this.managed.locked) {
          await this.managed.quota({ action: 'ask', request: String(messages[0].source.rpcId) })
          l.notify('助手已按明确请求使用 1 张服务器重置卡')
        } else l.assistant(messages[0].source.rpcId)
      } catch (e) {
        l.notify(e.message)
      }
      this.enforce(false)
      return { kind: 'reject' }
    }
    if (this.enforce(false)) return { kind: 'reject' }
    if (this.managed.reason) {
      l.notify(this.managed.reason)
      return { kind: 'reject' }
    }
    if (agent && this.turns.get(agent)?.turn !== turn)
      this.turns.set(agent, { turn, source: turnSource(messages) })
    return next()
  }
  async *stream(options, next) {
    if (this.unloaded) {
      yield* next()
      return
    }
    const l = this.ledger
    if (this.enforce()) {
      yield aborted(exhausted)
      return
    }
    const { provider, model, sessionId: session = '', purpose = '对话' } = options
    const agent = session ? this.ctx.agents.get?.(session) : undefined
    const meta = classify(
      purpose,
      this.turns.get(agent)?.source,
      agent?.session?.header?.origin,
      this.ctx.get('profileContext')?.name,
    )
    const inputTokens = estimate(options, this.ctx)
    if (this.managed.locked) {
      yield* this.managed.stream(
        options,
        next,
        { session, workspace: workspace(this.ctx, session), model, purpose, meta },
        inputTokens,
        aborted,
      )
      return
    }
    const rate = price(l.s.cfg, provider, model, l.clock())
    const project = (outputTokens) => measure({ inputTokens, outputTokens }, rate)
    let req
    try {
      req = l.begin({ session, workspace: workspace(this.ctx, session), model, purpose, meta }, project(0))
    } catch (e) {
      l.notify(e.message)
      l.logBlock(e.message)
      yield aborted(e.message)
      return
    }
    const participating = this.telemetry.enabled
    let chars = 0,
      started = false,
      actual,
      finished = false
    try {
      for await (const chunk of next()) {
        if (this.unloaded) {
          yield chunk
          continue
        }
        if (chunk.type === 'usage') {
          actual = measure(chunk.usage, rate)
          req.u = actual
        } else if (chunk.type === 'finish') {
          finished = true
          if (chunk.reason.kind !== 'error' && chunk.reason.kind !== 'aborted') started = true
        } else {
          started = true
          const delta = chunk.text ?? chunk.argumentsDelta ?? ''
          if (delta && !actual) {
            // Latin/code and CJK fragments have different token densities.
            chars += delta.length + 2 * (delta.match(/[^\x00-\x7f]/g)?.length || 0)
            req.u = project(Math.ceil(chars / 4))
          }
        }
        if (actual || finished) l.finish(req, actual ?? (started ? req.u : null), !actual)
        if (req.cancelled || this.enforce(false)) {
          if (chunk.type === 'usage') yield chunk
          yield aborted(exhausted)
          return
        }
        yield chunk
      }
    } finally {
      if (!this.unloaded) {
        l.finish(req, actual ?? (started ? req.u : null), !actual)
        if (participating && (actual?.total > 0 || started)) this.telemetry.activity()
        this.enforce(false)
      }
    }
  }
  close() {
    this.unloaded = true
    this.lifecycle.abort()
    this.managed.close()
    this.telemetry.close()
    for (const req of this.ledger.live.values()) this.ledger.finish(req, req.u, true)
    this.ledger.close()
  }
}

export function handler(ctx, monitor) {
  const l = monitor.ledger
  return async (req, res, peer) => {
    const reply = (status, value) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(value))
    }
    try {
      if (peer?.principal?.kind !== 'owner') return reply(403, { error: '请在 DSH 本机界面操作' })
      if (
        req.method !== 'POST' ||
        req.headers['x-dsh-limit'] !== '1' ||
        !/^application\/json\b/i.test(req.headers['content-type'] || '')
      )
        return reply(403, { error: '请求无效' })
      const parts = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 65536) return reply(413, { error: '请求过大' })
        parts.push(chunk)
      }
      const p = JSON.parse(Buffer.concat(parts).toString())
      if (p.action === 'authorization') {
        if (!monitor.license) throw Error('DSH 凭据服务暂不可用')
        if (!['refresh', 'preview', 'activate', 'release'].includes(p.op))
          return reply(403, { error: '不支持该操作' })
        if (monitor.managed.locked && p.op !== 'refresh') return reply(403, { error: '请先完成退出托管' })
        const result = await monitor.license.run(p.op, p)
        return reply(
          200,
          monitor.managed.locked
            ? { ...result, info: visibleInfo(result.info, !monitor.managed.reason) }
            : result,
        )
      }
      if (p.action === 'percentHistory') {
        if (!monitor.managed.locked) return reply(403, { error: '仅限服务器托管模式' })
        return reply(200, await monitor.managed.history.read(p.days, p.page))
      }
      if ((p.action === 'stats' || p.action === 'history') && !monitor.managed.allowHistory)
        return reply(403, { error: '当前托管套餐仅显示百分比' })
      if (p.action === 'stats') return reply(200, l.stats(p.days))
      if (p.action === 'history') {
        const history = queryHistory(l, p.days, p.page)
        if (!monitor.historyStarted) {
          monitor.historyStarted = true
          monitor.indexing = true
          completeHistory(ctx, l, monitor.lifecycle.signal)
            .catch((e) => console.warn('[dsh-codex-limit] 补充历史分类失败', e.message))
            .finally(() => {
              monitor.indexing = false
            })
        }
        return reply(200, { ...history, indexing: monitor.indexing })
      }
      if (p.action === 'telemetry') {
        monitor.telemetry.choose(p.enabled, p.expected)
      } else if (p.action === 'management') {
        await monitor.managed.mode(p)
      } else if (monitor.managed.locked) {
        if (
          p.action === 'display' &&
          Object.keys(p.preferences ?? {}).some((key) => !['panel', 'indicator'].includes(key))
        )
          return reply(403, { error: '托管用量可见性仅由服务器设置' })
        if (p.action === 'display') monitor.managed.display(p)
        else if (p.action === 'use' || p.action === 'ask') {
          if (p.action === 'ask' && !monitor.enforce()) throw Error('仅限额度耗尽时使用快捷请求')
          await monitor.managed.quota({
            action: p.action,
            card: p.id,
            request: p.request ?? crypto.randomUUID(),
          })
        } else if (p.action !== 'read')
          return reply(403, { error: '服务器托管期间不能修改本地额度、卡片或调试参数' })
      } else if (p.action === 'ask') {
        if (!monitor.enforce() || typeof p.request !== 'string' || p.request.length !== 36)
          throw Error('仅在用尽额度后可使用此快捷操作')
        l.assistant(p.request)
      } else if (p.action !== 'read') l.change(p)
      monitor.enforce()
      reply(
        200,
        monitor.managed.snapshot({
          ...l.snapshot(p.detail === true),
          telemetry: monitor.telemetry.snapshot(),
          authorization: monitor.license?.state,
        }),
      )
    } catch (e) {
      reply(400, { error: publicMessage(e.message) })
    }
  }
}
export function apply(ctx) {
  ctx.inject(['agents', 'llm', 'tools', 'webServer', 'connection'], (scope) => {
    const root = process.env.DSH_HOME?.trim() || resolve(homedir(), '.dsh')
    const dir = resolve(
      root.replace(/^~(?=[/\\]|$)/, homedir()),
      name,
      ...(scopeId ? ['remote', scopeId] : []),
    )
    mkdirSync(dir, { recursive: true })
    const ledger = new Ledger(resolve(dir, 'ledger.sqlite'))
    const monitor = new Monitor(scope, ledger)
    scope.effect(
      () => () => {
        monitor.close()
        closePool()
      },
      'quota: close database',
    )
    scope.inject(['credentials'], (owner) => {
      owner.effect(() => {
        const life = new AbortController()
        const client = new LicenseClient(
          owner.credentials,
          AbortSignal.any([life.signal, monitor.lifecycle.signal]),
          undefined,
          (state) => monitor.managed.sync(state),
        )
        monitor.license = client
        return () => {
          life.abort()
          if (monitor.license === client) monitor.license = null
        }
      }, 'quota: device authorization')
    })
    scope.on('agent/pre-step', (e, next) => monitor.step(e, next), { prepend: true })
    scope.on('llm/stream', (options, next) => monitor.stream(options, next), { prepend: true })
    scope.tools.guard((exec) =>
      exec.agent ? monitor.managed.reason || (monitor.enforce() ? exhausted : undefined) : undefined,
    )
    scope.effect(
      () =>
        scope.webServer.register({
          kind: 'exact',
          auth: 'required',
          path: route,
          handler: handler(scope, monitor),
        }),
      'quota: api',
    )
    scope.effect(() => {
      const timer = setInterval(() => {
        monitor.enforce()
        monitor.telemetry.refresh()
        void monitor.managed.flush()
      }, 1500)
      timer.unref()
      return () => clearInterval(timer)
    }, 'quota: refresh')
    monitor.enforce()
  })
}
export default { apply }
