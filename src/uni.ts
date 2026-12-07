import type { NatsConnection } from '@nats-io/nats-core'
import { createUniSocketAdapter, type UniGlobalLike } from './adapters/uni'
import { createWxRandomSource, type WxGlobalLike } from './adapters/wx'
import { connectWithAdapter } from './core/connect'
import { hasNativeGetRandomValues, prepareCryptoEntropy } from './core/runtime-crypto'
import type { UniNatsConnectionOptions } from './core/types'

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
export { createUniSocketAdapter, type UniGlobalLike, type UniSocketTask } from './adapters/uni'
export { connectWithAdapter } from './core/connect'
export { normalizeWsUrl } from './core/url'

/**
 * uni-app 跨端标准入口：底层采用 `uni.connectSocket`，兼容 H5、微信小程序及 App 端。
 * 若运行在缺少原生 `crypto.getRandomValues` 的微信小程序环境，将自动预热 `wx.getRandomValues` 安全熵池。
 */
export async function connect(
  opts: UniNatsConnectionOptions = {},
  customUni?: UniGlobalLike
): Promise<NatsConnection> {
  if (!hasNativeGetRandomValues()) {
    const wxObj = (globalThis as { wx?: WxGlobalLike }).wx
    if (wxObj && typeof wxObj.getRandomValues === 'function') {
      await prepareCryptoEntropy(createWxRandomSource(wxObj), {
        poolSize: opts.cryptoPoolSize,
      })
    }
  }

  const adapter = opts.adapter ?? createUniSocketAdapter(customUni)
  return connectWithAdapter(adapter, opts)
}
