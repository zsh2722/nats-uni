import { StandardURL } from './runtime-shims'
import { NatsUniError } from './types'

const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//

/**
 * 规范化 NATS WebSocket 服务端地址，对齐 @nats-io/nats-core 的 wsUrlParseFn 行为。
 * 统一使用标准 URL 提供层（H5 走原生 URL，小程序走编译期注入的 MiniAppURL），不修改全局对象。
 */
export function normalizeWsUrl(rawUrl: string, encrypted?: boolean, bareTls = true): string {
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
    parsed = new StandardURL(input)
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
      parsed = new StandardURL(`${secure ? 'https' : 'http'}://${rest}`)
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
