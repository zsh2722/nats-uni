import type { ConnectionOptions, NatsConnection } from '@nats-io/nats-core'
import {
  errors,
  InvalidArgumentError,
  NatsConnectionImpl,
  setTransportFactory,
} from '@nats-io/nats-core/internal'
import { assertStandardRuntime } from './runtime-crypto'
import { SocketAdapterTransport } from './transport'
import type { SocketAdapter, UniNatsConnectionOptions } from './types'
import { normalizeWsUrl } from './url'

function stripUniOptions(opts: UniNatsConnectionOptions): ConnectionOptions {
  const {
    adapter: _adapter,
    socketHeaders: _socketHeaders,
    socketProtocols: _socketProtocols,
    socketTimeout: _socketTimeout,
    cryptoPoolSize: _cryptoPoolSize,
    wssOnly: _wssOnly,
    ...rest
  } = opts
  // 保持扩展参数挂载给 SocketAdapterTransport 读取（ProtocolHandler 会直接透传 options 对象）
  return {
    ...rest,
    ...(opts.socketHeaders !== undefined ? { socketHeaders: opts.socketHeaders } : {}),
    ...(opts.socketProtocols !== undefined ? { socketProtocols: opts.socketProtocols } : {}),
    ...(opts.socketTimeout !== undefined ? { socketTimeout: opts.socketTimeout } : {}),
    ...(opts.wssOnly !== undefined ? { wssOnly: opts.wssOnly } : {}),
  } as ConnectionOptions
}

function validateWssOnly(
  servers: string | string[],
  wssOnly: boolean | null | undefined,
  urlParseFn: (u: string, encrypted?: boolean) => string
): void {
  if (wssOnly !== true && wssOnly !== null) {
    return
  }
  const list = Array.isArray(servers) ? servers : [servers]
  for (const s of list) {
    const normalized = urlParseFn(s)
    const isWss = normalized.startsWith('wss://')
    if (wssOnly === true && !isWss) {
      throw new errors.ConnectionError(`'wssOnly' requires wss: "${s}" resolved to "${normalized}"`)
    }
    if (wssOnly === null && isWss) {
      throw new errors.ConnectionError(`'wssOnly' requires ws: "${s}" resolved to "${normalized}"`)
    }
  }
}

/**
 * 使用指定 SocketAdapter 建立标准 NATS 连接，返回官方原生 NatsConnection。
 */
export async function connectWithAdapter(
  adapter: SocketAdapter,
  opts: UniNatsConnectionOptions = {}
): Promise<NatsConnection> {
  assertStandardRuntime()

  if (opts.tls) {
    throw InvalidArgumentError.format('tls', 'is not configurable on WebSocket connections')
  }

  const w = opts.wssOnly
  if (w !== undefined && w !== null && typeof w !== 'boolean') {
    throw InvalidArgumentError.format('wssOnly', 'must be true, false or null')
  }

  const wsDefault = w === null
  const urlParseFn = wsDefault
    ? (u: string, encrypted?: boolean) => normalizeWsUrl(u, encrypted, false)
    : normalizeWsUrl

  if (opts.servers) {
    validateWssOnly(opts.servers, w, urlParseFn)
  }

  setTransportFactory({
    defaultPort: wsDefault ? 80 : 443,
    urlParseFn,
    factory: () => new SocketAdapterTransport(adapter),
  })

  return NatsConnectionImpl.connect(stripUniOptions(opts))
}
