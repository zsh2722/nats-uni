import {
  multiAuthenticator,
  noAuthFn,
  tokenAuthenticator,
  usernamePasswordAuthenticator,
} from './authenticator'
import { ConnectionError, InvalidArgumentError } from './errors'
import type {
  Authenticator,
  ConnectionOptions,
  ServerInfo,
  UniNatsConnectionOptions,
} from './types'
import { parseWsUrl } from './url'
import { createInbox, DEFAULT_HOST, DEFAULT_PORT, extend } from './util'

export const DEFAULT_MAX_RECONNECT_ATTEMPTS = 10
export const DEFAULT_JITTER = 100
export const DEFAULT_JITTER_TLS = 1000
export const DEFAULT_PING_INTERVAL = 2 * 60 * 1000
export const DEFAULT_MAX_PING_OUT = 2
export const DEFAULT_RECONNECT_TIME_WAIT = 2 * 1000
export const DEFAULT_CONNECT_TIMEOUT = 20 * 1000

export function defaultOptions(): UniNatsConnectionOptions {
  return {
    maxPingOut: DEFAULT_MAX_PING_OUT,
    maxReconnectAttempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
    noRandomize: false,
    pedantic: false,
    pingInterval: DEFAULT_PING_INTERVAL,
    reconnect: true,
    reconnectJitter: DEFAULT_JITTER,
    reconnectJitterTLS: DEFAULT_JITTER_TLS,
    reconnectTimeWait: DEFAULT_RECONNECT_TIME_WAIT,
    timeout: DEFAULT_CONNECT_TIMEOUT,
    tls: undefined,
    verbose: false,
    waitOnFirstConnect: false,
    ignoreAuthErrorAbort: false,
  }
}

export function hasWsProtocol(opts?: Pick<ConnectionOptions, 'servers'>): boolean {
  if (opts) {
    let { servers } = opts
    if (typeof servers === 'string') {
      servers = [servers]
    }
    if (servers) {
      for (let i = 0; i < servers.length; i++) {
        const s = servers[i]!.toLowerCase()
        if (s.startsWith('ws://') || s.startsWith('wss://')) {
          return true
        }
      }
    }
  }
  return false
}

export function buildAuthenticator(opts: Pick<ConnectionOptions, 'authenticator' | 'token' | 'user' | 'pass'>): Authenticator {
  const buf: Authenticator[] = []
  if (typeof opts.authenticator === 'function') {
    buf.push(opts.authenticator)
  }
  if (Array.isArray(opts.authenticator)) {
    buf.push(...opts.authenticator)
  }
  if (opts.token) {
    buf.push(tokenAuthenticator(opts.token))
  }
  if (opts.user) {
    buf.push(usernamePasswordAuthenticator(opts.user, opts.pass))
  }
  return buf.length === 0 ? noAuthFn() : multiAuthenticator(buf)
}

function extractUrlCredentials(
  servers: string[],
  opts: UniNatsConnectionOptions,
  bareTls: boolean
): void {
  if (opts.authenticator || opts.token || opts.user) {
    return
  }
  for (const s of servers) {
    try {
      const parsed = parseWsUrl(s, undefined, bareTls)
      if (parsed.username !== undefined) {
        if (parsed.password !== undefined) {
          opts.user = parsed.username
          opts.pass = parsed.password
        } else {
          opts.token = parsed.username
        }
        return
      }
    } catch {
      // 无效 URL 留待后续标准校验处理
    }
  }
}

export interface ParsedUniOptions extends UniNatsConnectionOptions {
  servers: string[]
  authenticator: Authenticator
  timeout: number
  reconnectDelayHandler: () => number
  maxPingOut: number
  maxReconnectAttempts: number
  pingInterval: number
  reconnect: boolean
  reconnectJitter: number
  reconnectJitterTLS: number
  reconnectTimeWait: number
  noRandomize: boolean
  waitOnFirstConnect: boolean | ConnectionOptions['waitOnFirstConnect']
  ignoreAuthErrorAbort: boolean
}

export function parseOptions(
  opts?: UniNatsConnectionOptions,
  defaultPortNum = DEFAULT_PORT,
  hasResolveFn = false
): ParsedUniOptions {
  const dhp = `${DEFAULT_HOST}:${defaultPortNum}`
  const copy: UniNatsConnectionOptions = opts ? { ...opts } : { servers: [dhp] }
  let rawServers = copy.servers ?? []
  if (typeof rawServers === 'string') {
    rawServers = [rawServers]
  }
  if (rawServers.length > 0 && copy.port) {
    throw InvalidArgumentError.format(['servers', 'port'], 'are mutually exclusive')
  }
  if (rawServers.length === 0 && copy.port) {
    rawServers = [`${DEFAULT_HOST}:${copy.port}`]
  }
  if (rawServers.length === 0) {
    rawServers = [dhp]
  }
  copy.servers = rawServers

  const options = extend(defaultOptions(), copy) as ParsedUniOptions
  options.servers = rawServers

  extractUrlCredentials(rawServers, options, options.wssOnly !== null)

  if (options.timeout === undefined || options.timeout === 0) {
    options.timeout = DEFAULT_CONNECT_TIMEOUT
  }
  if (
    typeof options.timeout !== 'number' ||
    !Number.isFinite(options.timeout) ||
    options.timeout < 0
  ) {
    throw InvalidArgumentError.format('timeout', 'must be a positive number')
  }

  const rawAuth: unknown = options.authenticator
  if (rawAuth !== undefined) {
    const valid =
      typeof rawAuth === 'function' ||
      (Array.isArray(rawAuth) && rawAuth.every((a) => typeof a === 'function'))
    if (!valid) {
      throw new TypeError("'authenticator' must be a function")
    }
  }
  options.authenticator = buildAuthenticator(options)

  if (options.reconnectDelayHandler && typeof options.reconnectDelayHandler !== 'function') {
    throw new TypeError("'reconnectDelayHandler' must be a function")
  }

  if (!options.reconnectDelayHandler) {
    options.reconnectDelayHandler = () => {
      let extra = options.tls ? options.reconnectJitterTLS : options.reconnectJitter
      if (extra) {
        extra++
        extra = Math.floor(Math.random() * extra)
      }
      return options.reconnectTimeWait + extra
    }
  }

  if (options.inboxPrefix) {
    createInbox(options.inboxPrefix)
  }

  if (options.resolve === undefined) {
    options.resolve = hasResolveFn
  }
  if (options.resolve && !hasResolveFn) {
    throw InvalidArgumentError.format('resolve', 'is not supported in the current runtime')
  }

  return options
}

export function checkOptions(info: ServerInfo, options: ConnectionOptions): void {
  const { proto, tls_required: tlsRequired, tls_available: tlsAvailable } = info
  if ((proto === undefined || proto < 1) && options.noEcho) {
    throw new ConnectionError("server does not support 'noEcho'")
  }
  const tls = Boolean(tlsRequired || tlsAvailable)
  if (options.tls && !tls) {
    throw new ConnectionError("server does not support 'tls'")
  }
}

export function checkUnsupportedOption(prop: string, v: unknown): void {
  if (v) {
    throw InvalidArgumentError.format(prop, 'is not supported')
  }
}
