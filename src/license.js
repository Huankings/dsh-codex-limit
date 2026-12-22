import { randomBytes, randomUUID } from 'node:crypto'
import { request, endpoint, scopeId, publicMessage, retryDelay } from './network.js'

const address = 'dsh-codex-limit/license-v1' + (scopeId ? '-' + scopeId : '')
export function exchange(op, body, token, signal) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(Error('无法连接授权服务，请检查网络与服务状态'))
    const req = request(
      endpoint + '/api/v1/license/' + op,
      {
        method: 'POST',
        signal: AbortSignal.any([signal, AbortSignal.timeout(scopeId ? 5500 : 3000)]),
        headers: {
          'content-type': 'application/json',
          'x-dcl-plugin': '1',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
      },
      (res) => {
        if (res.statusCode === 429 || res.statusCode === 503) {
          res.resume()
          const error = Error('额度服务繁忙，请稍后重试')
          error.status = res.statusCode
          error.retryMs = Math.min(120, Math.max(1, Number(res.headers['retry-after']) || 5)) * 1000
          reject(error)
          return
        }
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (part) => {
          data += part
          if (data.length > 524288) res.destroy()
        })
        res.on('error', failed)
        res.on('end', () => {
          try {
            const result = JSON.parse(data)
            if (res.statusCode !== 200) {
              const error = Error(
                typeof result.error === 'string' ? publicMessage(result.error).slice(0, 120) : '授权请求失败',
              )
              error.status = res.statusCode
              reject(error)
            } else resolve(result)
          } catch {
            failed()
          }
        })
      },
    )
    req.on('error', failed)
    req.end(JSON.stringify(body))
  })
}

// The permanent binding is independent of optional telemetry. Only the DSH
// credential service holds the device proof. Tickets and access tokens stay in memory.
// Keep the fallback poll close to time-driven changes, even with a healthy push stream.
export function refreshDelay(info, listening) {
  const q = info?.management
  let delay = listening ? 150000 : 30000
  if (!info) return delay
  for (const at of [
    info.expires,
    q?.exitAt,
    ...(q?.windows ?? []).map((w) => w.end),
    ...(q?.cards ?? []).map((c) => c.expiry),
  ]) {
    if (at > info.now) delay = Math.min(delay, at - info.now + 300)
  }
  return delay
}
export class LicenseClient {
  constructor(credentials, signal, send = exchange, changed = () => {}) {
    this.changed = changed
    this.credentials = credentials
    this.signal = signal
    this.send = send
    this.state = { info: null, failed: false, synced: 0, removed: false }
    this.queue = Promise.resolve()
    this.failures = 0
    this.linkFailures = 0
    if (credentials) {
      this.background()
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(this.timer)
          this.preview = null
          this.token = null
          this.disconnect()
        },
        { once: true },
      )
    }
  }
  schedule(delay) {
    if (this.signal.aborted) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.background(), delay)
    this.timer.unref()
  }
  background() {
    if (this.signal.aborted) return
    if (this.refreshing) {
      this.followUp = true
      return
    }
    this.refreshing = true
    this.run('refresh')
      .catch(() => {})
      .finally(() => {
        this.refreshing = false
        if (this.followUp && !this.failures) this.schedule(200)
        this.followUp = false
      })
  }
  run(op, params = {}) {
    const task = this.queue.then(async () => {
      this.signal.throwIfAborted()
      if (!this.credentials) throw Error('DSH 凭据服务暂不可用')
      if (op === 'preview') {
        if (this.state.info) throw Error('请先解除本机原有授权')
        this.preview = null
        const result = await this.send('preview', { key: params.key }, null, this.signal)
        const id = randomUUID()
        this.preview = { ticket: result.ticket, id, until: Date.now() + 300000 }
        return { id, info: result.info }
      }
      if (op === 'activate') {
        if (!this.preview || params.id !== this.preview.id || Date.now() >= this.preview.until)
          throw Error('请重新验证密钥')
        const proof = randomBytes(32).toString('base64url')
        // Save before submission, so a lost activation reply can be recovered.
        await this.credentials.modifyRecord(address, async (current) => {
          if (current && !current.payload?.unbound) throw Error('本机已有授权记录，请先同步')
          return { kind: 'grant', payload: { proof } }
        })
        this.token = null
        try {
          const response = await this.send(
            'activate',
            { ticket: this.preview.ticket, proof },
            null,
            this.signal,
          )
          this.preview = null
          this.verified = proof
          this.accept(response.info)
          if (this.send === exchange) this.schedule(300)
        } catch (e) {
          if (e.status >= 400 && e.status < 500) await this.clear(proof)
          else this.state.failed = true
          throw e
        }
      } else if (op === 'refresh' || op === 'release' || op === 'quota') {
        try {
          const result = await this.sync(op, params)
          if (!this.state.info) this.schedule(30000)
          if (op === 'quota') return result
        } catch (e) {
          if (!e.status || e.status >= 500 || e.status === 429 || op === 'refresh') {
            this.state.failed = true
            this.schedule(Math.max(e.retryMs || 0, retryDelay(++this.failures, 5000)))
          }
          throw e
        }
      } else throw Error('未知授权操作')
      return this.state
    })
    this.queue = task.then(
      () => {},
      () => {},
    )
    return task
  }
  listen() {
    if (this.send !== exchange || this.events || this.signal.aborted || !this.token || this.reconnect) return
    const ended = () => {
      if (this.events !== stream) return
      this.events = null
      this.listening = false
      if (!this.signal.aborted && this.token) {
        const delay = Math.max(this.retryAfter || 0, retryDelay(++this.linkFailures))
        this.retryAfter = 0
        if (!this.failures) this.schedule(Math.min(30000, delay + 200))
        this.reconnect = setTimeout(() => {
          this.reconnect = null
          if (!this.state.failed) this.listen()
        }, delay)
        this.reconnect.unref()
      }
    }
    const stream = (this.events = request(
      endpoint + '/api/v1/changes',
      { signal: this.signal, headers: { 'x-dcl-plugin': '1', authorization: 'Bearer ' + this.token.value } },
      (res) => {
        res.on('error', ended)
        res.on('end', ended)
        if (this.events !== stream || this.signal.aborted) {
          res.destroy()
          return
        }
        if (res.statusCode !== 200) {
          if (res.statusCode === 401) this.token = null
          if (res.statusCode === 429)
            this.retryAfter = Math.min(120, Number(res.headers['retry-after']) || 10) * 1000
          res.resume()
          if (!this.token) this.schedule(retryDelay(++this.linkFailures))
          return
        }
        this.listening = true
        if (!this.state.failed)
          this.schedule(
            this.linkFailures
              ? 150
              : Math.max(0, refreshDelay(this.state.info, true) - (Date.now() - this.acceptedAt)),
          )
        res.setEncoding('utf8')
        let buffer = ''
        res.on('data', (part) => {
          if (this.events !== stream) return
          if (part.includes(': ping') || part.includes('data: sync')) this.linkFailures = 0
          buffer = (buffer + part).slice(-1024)
          if (!buffer.includes('data: sync\n\n')) return
          buffer = ''
          if (!this.debounce)
            this.debounce = setTimeout(() => {
              this.debounce = null
              this.background()
            }, 160)
        })
      },
    ))
    stream.setTimeout(75000, () => stream.destroy())
    stream.on('error', ended)
    stream.on('close', ended)
    stream.end()
  }
  accept(info) {
    if (!info?.user || !info.device || !info.plan?.policy) throw Error('授权信息无效')
    this.state = { info, failed: false, synced: info.now, removed: false }
    this.acceptedAt = Date.now()
    this.failures = 0
    this.schedule(refreshDelay(info, this.listening))
    if (!this.signal.aborted) this.changed(this.state)
  }
  async clear(proof) {
    // Compare and clear inside the credential provider's cross-process lock.
    await this.credentials.modifyRecord(address, async (current) =>
      current?.payload?.proof === proof ? { kind: 'grant', payload: { unbound: true } } : undefined,
    )
    this.token = null
    this.verified = null
    this.disconnect()
  }
  disconnect() {
    const stream = this.events
    this.events = null
    this.listening = false
    clearTimeout(this.debounce)
    clearTimeout(this.reconnect)
    this.reconnect = null
    this.debounce = null
    stream?.destroy()
  }
  async sync(op, params) {
    const record = await this.credentials.readRecord(address)
    const proof = record?.payload?.proof
    if (!proof) {
      this.disconnect()
      this.token = null
      if (op === 'quota') throw Error('找不到设备授权，请同步后重试')
      if (this.state.info) {
        this.state = { info: null, failed: false, synced: Date.now(), removed: true }
        this.changed(this.state)
      }
      return
    }
    if (
      op === 'release' &&
      (!this.state.info || params.device !== this.state.info.device || this.verified !== proof)
    )
      throw Error('设备已变化，请重新同步')
    const removed = async () => {
      await this.clear(proof)
      this.state = { info: null, failed: false, synced: Date.now(), removed: true }
      if (!this.signal.aborted) this.changed(this.state)
      if (op === 'quota') throw Error('授权已解除，请重新确认当前模式')
    }
    const renew = async () => {
      const r = await this.send('session', { proof }, null, this.signal)
      if (r.unbound) return false
      if (!r.token) throw Error('设备验证失败')
      this.disconnect()
      this.token = { value: r.token, proof, until: Date.now() + 295000 }
      return true
    }
    if ((this.token?.proof !== proof || Date.now() >= this.token.until) && !(await renew())) return removed()
    const fetchState = () =>
      this.send(
        op === 'release' ? 'release' : op === 'quota' ? 'quota' : 'status',
        op === 'quota' ? params : {},
        this.token.value,
        this.signal,
      )
    let response
    try {
      response = await fetchState()
    } catch (e) {
      if (e.status !== 401) throw e
      if (!(await renew())) return removed()
      response = await fetchState()
    }
    if (response.unbound) return removed()
    this.verified = proof
    this.accept(response.info)
    this.listen()
    return response.result
  }
}
