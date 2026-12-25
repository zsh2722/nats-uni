import { createWebSocketAdapter, getWebSocketConstructor, type WebSocketConstructor } from './adapters/web'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'
import { connectWithAdapter, wsFactoryPlaceholderAdapter } from './core/ws_connect'

export * from './exports'
export { createWebSocketAdapter, getWebSocketConstructor, type WebSocketConstructor } from './adapters/web'

/**
 * H5 / Web / Node 22+ 标准连接入口。
 */
export function connect(
  opts: UniNatsConnectionOptions = {},
  customWebSocket?: WebSocketConstructor
): Promise<NatsConnection> {
  const adapter =
    opts.adapter ??
    (opts.wsFactory && !customWebSocket && !getWebSocketConstructor()
      ? wsFactoryPlaceholderAdapter
      : createWebSocketAdapter(customWebSocket))
  return connectWithAdapter(adapter, opts)
}

export const wsconnect = connect
