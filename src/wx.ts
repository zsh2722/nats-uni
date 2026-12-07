import type { NatsConnection } from '@nats-io/nats-core'
import {
  createWxRandomSource,
  createWxSocketAdapter,
  type WxGlobalLike,
} from './adapters/wx'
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
export {
  createWxRandomSource,
  createWxSocketAdapter,
  getWxRuntime,
  type WxGlobalLike,
  type WxSocketTask,
} from './adapters/wx'
export { connectWithAdapter } from './core/connect'
export { normalizeWsUrl } from './core/url'

/**
 * 显式预热微信小程序标准 Web Crypto 安全熵池（基于 `wx.getRandomValues`）。
 */
export async function prepareWxCrypto(
  options?: { poolSize?: number; refillThreshold?: number },
  customWx?: WxGlobalLike
): Promise<void> {
  if (hasNativeGetRandomValues()) {
    return
  }
  await prepareCryptoEntropy(createWxRandomSource(customWx), options)
}

/**
 * 微信小程序标准入口：自动准备 `wx.getRandomValues` 安全熵池并通过 `wx.connectSocket` 建连。
 */
export async function connect(
  opts: UniNatsConnectionOptions = {},
  customWx?: WxGlobalLike
): Promise<NatsConnection> {
  await prepareWxCrypto({ poolSize: opts.cryptoPoolSize }, customWx)
  const adapter = opts.adapter ?? createWxSocketAdapter(customWx)
  return connectWithAdapter(adapter, opts)
}
