import { ensureStandardUrl } from './runtime-url'
import { NatsUniError } from './types'

const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//

/**
 * 规范化 NATS WebSocket 服务端地址，对齐 @nats-io/nats-core 的 wsUrlParseFn 行为。
 * 若环境未提供全局 `URL`，自动注入标准 WHATWG `MiniAppURL` 后进行解析。
 */
export function normalizeWsUrl(rawUrl: string, encrypted?: boolean, bareTls = true): string {
  ensureStandardUrl()

  if (typeof URL !== 'function') {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      'Global URL constructor is unavailable in this runtime. Please upgrade your Mini Program base library (>= 3.0.0).'
    )
  }

  let input = rawUrl.trim()
  if (!input) {
    throw new NatsUniError('INVALID_URL', 'NATS server URL must be a non-empty string.')
  }

  const schemeMatch = SCHEME_RE.exec(input)
  if (typeof encrypted === 'boolean') {
    const stripped = schemeMatch ? input.slice(schemeMatch[0].length) : input
    input = `${encrypted ? 'wss' : 'ws'}://${stripped}`
  } else if (!schemeMatch) {
    input = `${bareTls ? 'https' : 'http'}://${input}`
  }

  let parsed: URL
  try {
    parsed = new URL(input)
  } catch (err) {
    throw new NatsUniError('INVALID_URL', `Invalid NATS WebSocket URL: "${rawUrl}"`, { cause: err })
  }

  const srcProto = parsed.protocol.toLowerCase()
  let isEncrypted = encrypted
  if (srcProto === 'ws:') {
    isEncrypted = false
  } else if (srcProto === 'wss:') {
    isEncrypted = true
  }

  if (srcProto !== 'https:' && srcProto !== 'http:') {
    const secure =
      srcProto === 'wss:' ||
      srcProto === 'tls:' ||
      (srcProto !== 'ws:' && srcProto !== 'nats:' && isEncrypted === true)
    const afterScheme = SCHEME_RE.exec(input)
    const rest = afterScheme ? input.slice(afterScheme[0].length) : input
    try {
      parsed = new URL(`${secure ? 'https' : 'http'}://${rest}`)
    } catch (err) {
      throw new NatsUniError('INVALID_URL', `Invalid NATS WebSocket URL: "${rawUrl}"`, { cause: err })
    }
  }

  if (!parsed.hostname) {
    throw new NatsUniError('INVALID_URL', `Invalid NATS WebSocket URL (missing host): "${rawUrl}"`)
  }

  let protocol: 'ws:' | 'wss:'
  let port: string
  switch (srcProto) {
    case 'http:':
    case 'ws:':
    case 'nats:':
      protocol = 'ws:'
      port = parsed.port || '80'
      break
    case 'https:':
    case 'wss:':
    case 'tls:':
      protocol = 'wss:'
      port = parsed.port || '443'
      break
    default:
      protocol = isEncrypted === true ? 'wss:' : 'ws:'
      port = parsed.port || (isEncrypted === true ? '443' : '80')
      break
  }

  const host = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[')
    ? `[${parsed.hostname}]`
    : parsed.hostname
  const path = parsed.pathname || '/'
  const search = parsed.search || ''

  return `${protocol}//${host}:${port}${path}${search}`
}
