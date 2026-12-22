import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { serviceOrigin, serviceCA } from '../src/network.js'

export const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
export const filename = pkg.name + '-' + pkg.version + '.tgz'
export const output = 'releases/' + filename
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const tar = (...args) => execFileSync('tar', args, { windowsHide: true, maxBuffer: 2_000_000 })
export const readEntry = (archive, name) => tar('-xOzf', archive, 'package/' + name)
export const paths = [
  'README.md',
  'CHANGELOG.md',
  'icon.svg',
  'cordis.patch.yml',
  'LICENSE',
  'lib/client.js',
  'lib/host.js',
  ...readdirSync('src')
    .filter((n) => n.endsWith('.js'))
    .map((n) => 'src/' + n),
]
export function releaseManifest() {
  const { scripts, private: _dev, devDependencies, ...runtime } = pkg
  return runtime
}
export function configFrom(file) {
  const raw = file.endsWith('.tgz') ? readEntry(file, 'service.json') : readFileSync(file)
  const config = JSON.parse(raw)
  assert.deepEqual(
    Object.keys(config).sort(),
    ['origin', 'rootCA'],
    'Expected a public service origin and one public root certificate',
  )
  assert.equal(typeof config.origin, 'string')
  const origin = serviceOrigin(config.origin)
  assert(!origin.includes('@') && !origin.includes('127.0.0.1'))
  const rootCA = serviceCA(origin, config.rootCA)
  assert(rootCA, 'The production package requires the service root certificate')
  const id = digest(origin + '\n' + rootCA)
    .slice(0, 8)
    .toUpperCase()
  assert.equal(
    id,
    'C17485F1',
    'Unexpected service. Confirm migration and update tests before changing the service ID.',
  )
  return { origin, rootCA }
}
