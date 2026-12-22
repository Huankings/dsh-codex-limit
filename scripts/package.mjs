import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  rmSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { filename, output, paths, releaseManifest, configFrom, digest } from './release-files.mjs'
const dev = process.argv.includes('--dev')
const verify = process.argv.includes('--compare')
const source =
  process.env.DCL_SERVICE_FILE || (existsSync('.local/service.json') ? '.local/service.json' : output)
if (!dev && !existsSync(source))
  throw Error('Set DCL_SERVICE_FILE to the previous verified .tgz or to a local service.json')
const config = dev ? { origin: null } : configFrom(source)
const dest = dev ? 'dist/' + filename : output
mkdirSync(dev ? 'dist' : 'releases', { recursive: true })
mkdirSync('.local', { recursive: true })
const stage = mkdtempSync(resolve('.local', 'pack-'))
try {
  for (const d of ['lib', 'src']) mkdirSync(join(stage, d))
  for (const p of paths) copyFileSync(p, join(stage, p))
  writeFileSync(join(stage, 'package.json'), JSON.stringify(releaseManifest(), null, 2) + '\n')
  writeFileSync(join(stage, 'service.json'), JSON.stringify(config) + '\n')
  assert(process.env.npm_execpath, 'Run via npm run package')
  execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts', '--json'], {
    cwd: stage,
    windowsHide: true,
  })
  const bytes = readFileSync(join(stage, filename))
  if (verify)
    assert.equal(
      digest(bytes),
      digest(readFileSync(dest)),
      'Rebuilt archive does not match the checked-in release',
    )
  else {
    if (!dev && existsSync(dest) && digest(bytes) !== digest(readFileSync(dest)))
      throw Error('Refusing to overwrite this release. Increment the package version first.')
    writeFileSync(dest, bytes)
    if (!dev) writeFileSync(dest + '.sha256', digest(bytes) + '  ' + filename + '\n')
  }
  console.log(dev ? 'DEV LOOPBACK' : verify ? 'MATCH' : 'HTTPS C17485F1', dest, digest(bytes))
} finally {
  if (stage.startsWith(resolve('.local') + (process.platform === 'win32' ? '\\' : '/') + 'pack-'))
    rmSync(stage, { recursive: true, force: true })
}
