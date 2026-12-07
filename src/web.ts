import { createWebSocketAdapter, type WebSocketConstructor } from './adapters/web'
import { connectWithAdapter } from './core/connection'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'

export * from './exports'
export { createWebSocketAdapter, getWebSocketConstructor, type WebSocketConstructor } from './adapters/web'

/**
 * H5 / Web / Node 22+ 标准连接入口。
 */
export function connect(
  opts: UniNatsConnectionOptions = {},
  customWebSocket?: WebSocketConstructor
): Promise<NatsConnection> {
  const adapter = opts.adapter ?? createWebSocketAdapter(customWebSocket)
  return connectWithAdapter(adapter, opts)
}

export const wsconnect = connect
