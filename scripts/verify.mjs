import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import {
  configFrom,
  digest,
  filename,
  output,
  paths,
  readEntry,
  releaseManifest,
  tar,
} from './release-files.mjs'
const config = configFrom(output)
const hash = digest(readFileSync(output))
assert.equal(readFileSync(output + '.sha256', 'utf8').trim(), hash + '  ' + filename)
const items = tar('-tzf', output).toString().trim().split(/\r?\n/).sort()
assert.deepEqual(items, [...paths, 'package.json', 'service.json'].map((p) => 'package/' + p).sort())
const manifest = JSON.parse(readEntry(output, 'package.json'))
assert.deepEqual(manifest, releaseManifest())
assert.equal(manifest.name, 'dsh-codex-limit')
assert(!manifest.private && !manifest.scripts && !manifest.dependencies)
for (const name of paths) {
  const data = readEntry(output, name)
  assert(data.equals(readFileSync(name)), 'Mismatched content: ' + name)
  assert(!data.includes(new URL(config.origin).hostname), 'Address outside the service configuration')
  assert(
    !/-----BEGIN [A-Z ]*PRIVATE KEY-----|npm_[a-zA-Z0-9]{32,}|gh[pousr]_[a-zA-Z0-9]{30,}|DCL-(?:[A-F0-9]{4}-){7}[A-F0-9]{4}/.test(
      data.toString(),
    ),
    'Secret in ' + name,
  )
}
console.log(
  'PASS: ' +
    items.length +
    ' entries, source/build, endpoint ID, SHA-256, no install scripts or runtime dependencies.',
)
if (process.argv.includes('--network')) {
  await new Promise((ok, no) => {
    const req = request(
      config.origin + '/health',
      {
        ca: config.rootCA,
        agent: false,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        signal: AbortSignal.timeout(9000),
      },
      (res) => {
        let data = ''
        res.on('data', (d) => {
          data += d
          if (data.length > 2048) res.destroy()
        })
        res.on('error', () => no(Error('Invalid service response')))
        res.on('end', () => {
          try {
            assert.equal(res.statusCode, 200)
            assert.deepEqual(JSON.parse(data), { ok: true })
            ok()
          } catch {
            no(Error('Unexpected health check response'))
          }
        })
      },
    )
    req.on('error', (e) => no(Error('Service check failed: ' + (e.code || 'network error'))))
    req.end()
  })
  console.log('PASS: HTTPS service and pinned CA. No activation or heartbeat sent.')
}
