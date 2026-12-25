import { InvalidArgumentError, NatsUniError } from './errors'
import { NatsConnectionImpl } from './nats'
import { SocketAdapterTransport, type TransportFactory } from './transport'
import type { NatsConnection, SocketAdapter, UniNatsConnectionOptions } from './types'
import { applyWssOnly, wsUrlParseFn } from './url'

/**
 * 占位适配器：仅在无全局 WebSocket/uni/wx 运行时但显式传入 opts.wsFactory 时使用，
 * 以便对齐官方 @nats-io/nats-core WsConnectionOptions.wsFactory 建连路径。
 */
export const wsFactoryPlaceholderAdapter: SocketAdapter = {
  name: 'wsFactory',
  connect() {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      'No compatible WebSocket adapter available; wsFactory is required.'
    )
  },
}

/**
 * 基于标准 SocketAdapter 建立 WebSocket NATS 连接：
 * 严格按 @nats-io/nats-core 3.5.0 wsconnect 语义校验 tls / wssOnly，并注入独立 TransportFactory。
 */
export function connectWithAdapter(
  adapter: SocketAdapter,
  opts: UniNatsConnectionOptions = {}
): Promise<NatsConnection> {
  if (opts.tls) {
    return Promise.reject(
      InvalidArgumentError.format('tls', 'is not configurable on w3c websocket connections')
    )
  }

  const w = opts.wssOnly
  if (w !== undefined && w !== null && typeof w !== 'boolean') {
    return Promise.reject(
      InvalidArgumentError.format('wssOnly', 'must be true, false or null')
    )
  }

  const wsOnly = w === null
  const urlParseFn = wsOnly
    ? (u: string, encrypted?: boolean) => wsUrlParseFn(u, encrypted, false)
    : wsUrlParseFn

  if (opts.servers) {
    try {
      applyWssOnly(opts.servers, opts.wssOnly, urlParseFn)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  const transportFactory: TransportFactory = {
    defaultPort: wsOnly ? 80 : 443,
    urlParseFn,
    factory: () => new SocketAdapterTransport(adapter),
  }

  return NatsConnectionImpl.connect(opts, transportFactory)
}
