import { wsconnect, type ConnectionOptions, type NatsConnection, type WsConnectionOptions } from '@nats-io/nats-core'
import { assertStandardRuntime } from './core/runtime-crypto'

export * from '@nats-io/nats-core'
export { NatsUniError, type NatsUniErrorCode } from './core/types'
export { createWebSocketAdapter, type WebSocketConstructor } from './adapters/web'

/**
 * H5 / Web 端标准入口：直通 @nats-io/nats-core 原生 `wsconnect`，零额外传输层开销。
 */
export async function connect(
  opts: ConnectionOptions | WsConnectionOptions = {}
): Promise<NatsConnection> {
  assertStandardRuntime()
  return wsconnect(opts)
}
