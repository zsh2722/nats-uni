import { ConnectionError, NatsUniError } from './errors'

const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//
const AUTHORITY_RE =
  /^(?:([^:@/?#]+)(?::([^@/?#]*))?@)?(\[[^\]]+\]|[^:/?#[\]]+)(?::(\d*))?([/?#].*)?$/

export interface ParsedWsUrl {
  protocol: 'ws:' | 'wss:'
  hostname: string
  port: string
  pathname: string
  search: string
  href: string
  encrypted: boolean
}

/**
 * 纯正则 RFC 3986 WebSocket URL 解析与规范化，完全不依赖全局 `URL` 构造器，
 * 天然免疫微信小程序沙箱 `URL` 遮蔽问题。
 */
export function parseWsUrl(rawUrl: string, encrypted?: boolean, bareTls = true): ParsedWsUrl {
  let input = String(rawUrl ?? '').trim()
  if (!input) {
    throw new NatsUniError('INVALID_URL', 'NATS server URL must be a non-empty string.')
  }

  let srcProto = ''
  const schemeMatch = SCHEME_RE.exec(input)
  if (schemeMatch) {
    srcProto = `${schemeMatch[1]!.toLowerCase()}:`
    input = input.slice(schemeMatch[0].length)
  } else {
    srcProto = bareTls ? 'wss:' : 'ws:'
  }

  let isEncrypted: boolean
  if (typeof encrypted === 'boolean') {
    isEncrypted = encrypted
  } else if (srcProto === 'ws:' || srcProto === 'http:' || srcProto === 'nats:') {
    isEncrypted = false
  } else if (srcProto === 'wss:' || srcProto === 'https:' || srcProto === 'tls:') {
    isEncrypted = true
  } else {
    isEncrypted = bareTls
  }

  const authMatch = AUTHORITY_RE.exec(input)
  if (!authMatch) {
    throw new NatsUniError('INVALID_URL', `Invalid NATS WebSocket URL: "${rawUrl}"`)
  }

  const [, , , rawHost = '', rawPort = '', rest = ''] = authMatch

  if (!rawHost) {
    throw new NatsUniError('INVALID_URL', `Invalid NATS WebSocket URL (missing host): "${rawUrl}"`)
  }
  if (rawHost.startsWith('[') && (!rawHost.endsWith(']') || rawHost.length <= 2)) {
    throw new NatsUniError('INVALID_URL', `Invalid IPv6 host in URL: "${rawUrl}"`)
  }

  let port = rawPort
  if (port !== '') {
    const portNum = Number(port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new NatsUniError('INVALID_URL', `Invalid port "${port}" in URL: "${rawUrl}"`)
    }
    port = String(portNum)
  } else {
    port = isEncrypted ? '443' : '80'
  }

  // 提取 pathname 与 search（忽略 hash 片段）
  const hashIdx = rest.indexOf('#')
  const withoutHash = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest
  const queryIdx = withoutHash.indexOf('?')
  let pathname = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash
  const search = queryIdx >= 0 ? withoutHash.slice(queryIdx) : ''
  if (!pathname) {
    pathname = '/'
  } else if (!pathname.startsWith('/')) {
    pathname = `/${pathname}`
  }

  const protocol: 'ws:' | 'wss:' = isEncrypted ? 'wss:' : 'ws:'
  const hostname = rawHost.toLowerCase()
  const href = `${protocol}//${hostname}:${port}${pathname}${search}`

  return {
    protocol,
    hostname,
    port,
    pathname,
    search,
    href,
    encrypted: isEncrypted,
  }
}

export function normalizeWsUrl(rawUrl: string, encrypted?: boolean, bareTls = true): string {
  return parseWsUrl(rawUrl, encrypted, bareTls).href
}

export function validateWssOnly(
  servers: string | string[],
  wssOnly: boolean | null | undefined,
  bareTls = true
): void {
  if (wssOnly !== true && wssOnly !== null) {
    return
  }
  const list = Array.isArray(servers) ? servers : [servers]
  for (const s of list) {
    const parsed = parseWsUrl(s, undefined, bareTls)
    if (wssOnly === true && !parsed.encrypted) {
      throw new ConnectionError(`'wssOnly' requires wss: "${s}" resolved to "${parsed.href}"`)
    }
    if (wssOnly === null && parsed.encrypted) {
      throw new ConnectionError(`'wssOnly' requires ws: "${s}" resolved to "${parsed.href}"`)
    }
  }
}
