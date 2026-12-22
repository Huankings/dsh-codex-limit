import { readFileSync } from 'node:fs'
import { createHash, X509Certificate } from 'node:crypto'
import { request as http } from 'node:http'
import { Agent, request as https } from 'node:https'

export function serviceOrigin(origin, port = 47821) {
  if (origin === null) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('本机端口无效')
    return 'http://127.0.0.1:' + port
  }
  if (typeof origin !== 'string' || !URL.canParse(origin)) throw Error('服务地址配置无效')
  const url = new URL(origin)
  if (
    url.protocol !== 'https:' ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('远程服务需使用固定的 HTTPS 地址')
  return url.origin
}
// A private deployment carries exactly one public CA, scoped to this endpoint.
// Never add it to the system, global agent or process-wide certificate store.
export function serviceCA(origin, pem) {
  if (pem === undefined) return
  if (
    !origin ||
    typeof pem !== 'string' ||
    pem.length > 8192 ||
    !/^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(pem)
  )
    throw Error('服务证书格式无效')
  const cert = new X509Certificate(pem)
  if (!cert.ca || !cert.verify(cert.publicKey)) throw Error('服务根证书无效')
  return cert.toString()
}
const { origin, rootCA } = JSON.parse(readFileSync(new URL('../service.json', import.meta.url), 'utf8'))
export const endpoint = serviceOrigin(origin, Number(process.env.DCL_LOCAL_PORT || 47821))
const ca = serviceCA(origin, rootCA)
// A package for another origin must never forward an old grant, backlog or analytics consent.
export const scopeId =
  origin === null
    ? ''
    : createHash('sha256')
        .update(ca ? endpoint + '\n' + ca : endpoint)
        .digest('hex')
        .slice(0, 24)
export const serviceLabel = scopeId ? '远程额度服务 · ' + scopeId.slice(0, 8).toUpperCase() : '本机额度服务'
const host = new URL(endpoint).hostname
export function publicMessage(msg) {
  return String(msg ?? '请求失败')
    .replace(/https?:\/\/[^\s，。；）]+/gi, '额度服务')
    .replaceAll(new RegExp(host.replace(/[.*+?^$()|[\]\\]/g, '\\$&') + '(?::[0-9]+)?', 'gi'), '额度服务')
}
// Only this service's HTTPS requests share connections. SSE takes one slot.
const pool =
  origin === null
    ? null
    : new Agent({
        keepAlive: true,
        maxSockets: 6,
        maxFreeSockets: 2,
        maxCachedSessions: 4,
        timeout: 65000,
        ...(ca ? { ca } : {}),
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
      })
export function closePool() {
  pool?.destroy()
}
export function retryDelay(attempt, base = 3000, cap = 120000) {
  const delay = Math.min(cap, base * 2 ** Math.min(10, Math.max(0, attempt - 1)))
  return Math.round(delay * (0.8 + Math.random() * 0.2))
}
export function request(url, options, cb) {
  if (new URL(url).origin !== endpoint) throw Error('服务地址不匹配')
  return origin === null
    ? http(url, options, cb)
    : https(
        url,
        {
          ...options,
          agent: pool,
          ...(ca ? { ca } : {}),
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
        },
        cb,
      )
}
