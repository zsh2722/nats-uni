import { wsconnect, type NatsConnection } from '@nats-io/nats-core'
import { createUniSocketAdapter, type UniGlobalLike } from './adapters/uni'
import { createWxRandomSource, createWxSocketAdapter, type WxGlobalLike } from './adapters/wx'
import { connectWithAdapter } from './core/connect'
import {
  assertStandardRuntime,
  hasNativeGetRandomValues,
  prepareCryptoEntropy,
} from './core/runtime-crypto'
import { NatsUniError, type UniNatsConnectionOptions } from './core/types'

export * from '@nats-io/nats-core'
export {
  NatsUniError,
  type NatsUniErrorCode,
  type RandomBytesSource,
  type SocketAdapter,
  type SocketCloseEvent,
  type SocketConnectOptions,
  type SocketErrorEvent,
  type SocketMessageEvent,
  type SocketOpenEvent,
  type SocketTaskLike,
  type UniNatsConnectionOptions,
} from './core/types'
export { connectWithAdapter } from './core/connect'
export { normalizeWsUrl } from './core/url'
export { assertStandardRuntime, hasNativeGetRandomValues, prepareCryptoEntropy } from './core/runtime-crypto'
export { SocketAdapterTransport } from './core/transport'
export { createWebSocketAdapter, type WebSocketConstructor } from './adapters/web'
export { createUniSocketAdapter, type UniGlobalLike, type UniSocketTask } from './adapters/uni'
export { createWxRandomSource, createWxSocketAdapter, type WxGlobalLike, type WxSocketTask } from './adapters/wx'

/**
 * 统一跨平台连接入口：
 * 1. 若显式传入 `opts.adapter`，优先使用自定义适配器；
 * 2. 检测到 `uni.connectSocket` 时走 uni-app 适配器；
 * 3. 检测到 `wx.connectSocket` 时走微信小程序适配器并预热 `wx.getRandomValues`；
 * 4. 检测到标准 `WebSocket` 时直通 @nats-io/nats-core 原生 `wsconnect`；
 * 5. 均不可用时显式抛出 `NatsUniError('UNSUPPORTED_RUNTIME', ...)`。
 */
export async function connect(opts: UniNatsConnectionOptions = {}): Promise<NatsConnection> {
  assertStandardRuntime()

  if (opts.adapter) {
    return connectWithAdapter(opts.adapter, opts)
  }

  const globalObj = globalThis as {
    uni?: UniGlobalLike
    wx?: WxGlobalLike
    WebSocket?: unknown
  }

  if (globalObj.uni && typeof globalObj.uni.connectSocket === 'function') {
    if (!hasNativeGetRandomValues() && globalObj.wx && typeof globalObj.wx.getRandomValues === 'function') {
      await prepareCryptoEntropy(createWxRandomSource(globalObj.wx), {
        poolSize: opts.cryptoPoolSize,
      })
    }
    return connectWithAdapter(createUniSocketAdapter(globalObj.uni), opts)
  }

  if (globalObj.wx && typeof globalObj.wx.connectSocket === 'function') {
    if (!hasNativeGetRandomValues()) {
      await prepareCryptoEntropy(createWxRandomSource(globalObj.wx), {
        poolSize: opts.cryptoPoolSize,
      })
    }
    return connectWithAdapter(createWxSocketAdapter(globalObj.wx), opts)
  }

  if (typeof globalObj.WebSocket === 'function') {
    const {
      adapter: _adapter,
      socketHeaders: _socketHeaders,
      socketProtocols: _socketProtocols,
      socketTimeout: _socketTimeout,
      cryptoPoolSize: _cryptoPoolSize,
      ...webOpts
    } = opts
    return wsconnect(webOpts)
  }

  throw new NatsUniError(
    'UNSUPPORTED_RUNTIME',
    'No compatible WebSocket runtime detected (expected uni.connectSocket, wx.connectSocket, or global WebSocket).'
  )
}
