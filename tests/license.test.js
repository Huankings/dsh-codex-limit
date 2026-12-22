import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LicenseClient, refreshDelay } from '../src/license.js'
import { retryDelay, publicMessage } from '../src/network.js'
test('healthy push saves polling, time-driven changes still refresh on time and retries back off', () => {
  assert.equal(refreshDelay({ now: 2000 }, true), 150000)
  assert.equal(refreshDelay({ now: 2000 }, false), 30000)
  assert.equal(refreshDelay({ now: 2000, expires: 5000 }, true), 3300)
  assert.equal(
    refreshDelay({ now: 2000, management: { windows: [{ end: 8000 }], cards: [{ expiry: 4000 }] } }, true),
    2300,
  )
  assert.equal(refreshDelay({ now: 3000, management: { exitAt: 3100 } }, true), 400)
  assert(retryDelay(1) < retryDelay(2))
  assert(retryDelay(90) <= 120000)
  assert(
    !/https:|127\.0\.0\.1|example/i.test(
      publicMessage('无法连接 https://example.org:123/abc，127.0.0.1:555'),
    ),
  )
})
function setup(t, send) {
  let entry
  const ctl = new AbortController()
  t.after(() => ctl.abort())
  const credentials = {
    async readRecord() {
      return entry
    },
    async modifyRecord(k, update) {
      assert.equal(k, 'dsh-codex-limit/license-v1')
      entry = (await update(entry)) ?? entry
      return entry
    },
  }
  return { client: new LicenseClient(credentials, ctl.signal, send), credentials }
}
const info = { user: 'U000001', device: 2, status: 'active', now: 123456, plan: { policy: {} } }
test('preview never gives the client a ticket, binding recovers after a lost reply and renews an expired session', async (t) => {
  const calls = []
  let proof,
    once = true
  const { client, credentials } = setup(t, async (op, data) => {
    calls.push(op)
    if (op === 'preview') return { ticket: 'opaque-ticket', info }
    if (op === 'activate') {
      proof = data.proof
      throw Error('network lost')
    }
    if (op === 'session') {
      assert.equal(data.proof, proof)
      return { token: 'session-token' }
    }
    if (op === 'status' && once) {
      once = false
      throw Object.assign(Error('session expired'), { status: 401 })
    }
    return { info }
  })
  const preview = await client.run('preview', { key: 'preview-key' })
  assert(!JSON.stringify(preview).includes('opaque-ticket'))
  assert.equal(await credentials.readRecord(), undefined)
  await assert.rejects(client.run('activate', { id: 'stale' }))
  await assert.rejects(client.run('activate', preview), /lost/)
  const state = await client.run('refresh')
  assert.equal(state.info.user, info.user)
  assert(!JSON.stringify(state).includes(proof))
  assert(!JSON.stringify(state).includes('session-token'))
  assert.deepEqual(calls, ['preview', 'activate', 'session', 'status', 'session', 'status'])
})
test('release validates device and clears proof, old confirmation cannot silently bind again', async (t) => {
  const { client, credentials } = setup(t, async (op) => {
    if (op === 'preview') return { ticket: 'preview', info }
    if (op === 'activate') return { info }
    if (op === 'session') return { token: 'short' }
    if (op === 'release') return { unbound: true }
    throw Error('unexpected request')
  })
  const preview = await client.run('preview', { key: 'test' })
  await client.run('activate', preview)
  await assert.rejects(client.run('release', { device: 89 }))
  assert.equal(client.state.info.device, 2)
  await client.run('release', { device: 2 })
  assert.equal(client.state.info, null)
  assert.deepEqual((await credentials.readRecord()).payload, { unbound: true })
  await assert.rejects(client.run('activate', preview))
})
test('rejected activation leaves no secret, an unavailable server cannot change local scope', async (t) => {
  const { client, credentials } = setup(t, async (op) => {
    if (op === 'preview') return { ticket: 'one-time', info }
    throw Object.assign(Error('occupied'), { status: 409 })
  })
  const preview = await client.run('preview', { key: 'test' })
  await assert.rejects(client.run('activate', preview), /occupied/)
  assert.equal(client.state.info, null)
  assert.equal((await credentials.readRecord()).payload.proof, undefined)
})
