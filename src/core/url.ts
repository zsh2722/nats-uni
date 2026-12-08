import { InvalidArgumentError, NatsUniError } from './errors'
import { DEFAULT_PORT } from './util'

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
  listen: string
  encrypted: boolean
  username?: string
  password?: string
}

function safeDecode(v: string | undefined): string | undefined {
  if (v === undefined) return undefined
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

/**
 * 纯正则 RFC 3986 WebSocket URL 解析与规范化，完全不依赖全局 URL 构造器，
 * 天然免疫微信小程序沙箱遮蔽问题。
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

  const [, rawUser, rawPass, rawHost = '', rawPort = '', rest = ''] = authMatch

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
  const listen = `${hostname}:${port}`
  const href = `${protocol}//${listen}${pathname}${search}`

  return {
    protocol,
    hostname,
    port,
    pathname,
    search,
    href,
    listen,
    encrypted: isEncrypted,
    ...(rawUser !== undefined ? { username: safeDecode(rawUser) } : {}),
    ...(rawPass !== undefined ? { password: safeDecode(rawPass) } : {}),
  }
}

export function wsUrlParseFn(u: string, encrypted?: boolean, bareTls = true): string {
  return parseWsUrl(u, encrypted, bareTls).href
}

export function normalizeWsUrl(rawUrl: string, encrypted?: boolean, bareTls = true): string {
  return parseWsUrl(rawUrl, encrypted, bareTls).href
}

function isIPV4OrHostname(hp: string): boolean {
  if (hp.indexOf('[') !== -1 || hp.indexOf('::') !== -1) {
    return false
  }
  if (hp.indexOf('.') !== -1) {
    return true
  }
  return hp.split(':').length <= 2
}

function isIPV6(hp: string): boolean {
  return !isIPV4OrHostname(hp)
}

function filterIpv6MappedToIpv4(hp: string): string {
  const prefix = '::FFFF:'
  const idx = hp.toUpperCase().indexOf(prefix)
  if (idx !== -1 && hp.indexOf('.') !== -1) {
    let ip = hp.substring(idx + prefix.length)
    ip = ip.replace('[', '')
    return ip.replace(']', '')
  }
  return hp
}

/**
 * 纯字符串实现官方 hostPort(u)，对齐 @nats-io/nats-core 3.5.0（零标准 URL 构造器依赖）。
 */
export function hostPort(u: string): { listen: string; hostname: string; port: number } {
  let s = u.trim()
  const schemeMatch = SCHEME_RE.exec(s)
  if (schemeMatch) {
    s = s.slice(schemeMatch[0].length)
  }
  // 去掉 userinfo@ 以及路径/查询/锚点
  const sepIdx = s.search(/[/?#]/)
  if (sepIdx !== -1) {
    s = s.slice(0, sepIdx)
  }
  const atIdx = s.lastIndexOf('@')
  if (atIdx !== -1) {
    s = s.slice(atIdx + 1)
  }

  s = filterIpv6MappedToIpv4(s)
  if (isIPV6(s) && s.indexOf('[') === -1) {
    s = `[${s}]`
  }

  const ipv6 = isIPV6(s)
  const op = ipv6 ? s.match(/(]:)(\d+)/) : s.match(/(:)(\d+)/)
  const port = op && op.length === 3 && op[1] && op[2] ? parseInt(op[2], 10) : DEFAULT_PORT

  let hostPart = s
  if (op && op.index !== undefined) {
    hostPart = ipv6 ? s.slice(0, op.index + 1) : s.slice(0, op.index)
  }
  const lowerHost = hostPart.toLowerCase()
  const hostname =
    lowerHost.startsWith('[') && lowerHost.endsWith(']')
      ? lowerHost.slice(1, -1)
      : lowerHost
  const formattedHost = ipv6 && !lowerHost.startsWith('[') ? `[${hostname}]` : lowerHost
  const listen = `${formattedHost}:${port}`

  return { listen, hostname, port }
}

export function applyWssOnly(
  servers: string | string[],
  wssOnly: boolean | null | undefined,
  urlParseFn: (u: string, encrypted?: boolean) => string = wsUrlParseFn
): string[] {
  const list = Array.isArray(servers) ? servers : [servers]
  if (wssOnly !== true && wssOnly !== null) {
    return list
  }
  return list.map((s) => {
    const u = urlParseFn(s)
    if (!u.startsWith(wssOnly ? 'wss://' : 'ws://')) {
      throw InvalidArgumentError.format(
        'wssOnly',
        wssOnly ? `requires wss: "${s}" maps to "${u}"` : `is null, requires ws: "${s}" maps to "${u}"`
      )
    }
    return s
  })
}

export function validateWssOnly(
  servers: string | string[],
  wssOnly: boolean | null | undefined,
  bareTls = true
): void {
  if (wssOnly !== true && wssOnly !== null) {
    return
  }
  applyWssOnly(servers, wssOnly, (u, enc) => wsUrlParseFn(u, enc, bareTls))
}
