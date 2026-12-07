import { createUniSocketAdapter, getUniRuntime } from './adapters/uni'
import { createWebSocketAdapter, getWebSocketConstructor } from './adapters/web'
import { createWxRandomSource, createWxSocketAdapter, getWxRuntime } from './adapters/wx'
import { connectWithAdapter } from './core/connection'
import { NatsUniError } from './core/errors'
import { feedEntropy } from './core/nuid'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'

export * from './exports'
export { createWebSocketAdapter, getWebSocketConstructor, type WebSocketConstructor } from './adapters/web'
export { createUniSocketAdapter, getUniRuntime, type UniGlobalLike, type UniSocketTask } from './adapters/uni'
export { createWxRandomSource, createWxSocketAdapter, getWxRuntime, type WxGlobalLike, type WxSocketTask } from './adapters/wx'

/**
 * 统一跨平台标准连接入口：
 * 1. 显式传入 `opts.adapter` 时优先使用；
 * 2. 检测到 `uni.connectSocket` 时使用 uni-app 适配器；
 * 3. 检测到 `wx.connectSocket` 时使用微信小程序适配器；
 * 4. 检测到标准 `WebSocket` 时使用 W3C WebSocket 适配器；
 * 5. 均不可用时抛出 `NatsUniError('UNSUPPORTED_RUNTIME', ...)`。
 */
export async function connect(opts: UniNatsConnectionOptions = {}): Promise<NatsConnection> {
  if (opts.adapter) {
    return connectWithAdapter(opts.adapter, opts)
  }

  const uniRuntime = getUniRuntime()
  const wxRuntime = getWxRuntime()

  if (uniRuntime && typeof uniRuntime.connectSocket === 'function') {
    if (wxRuntime && typeof wxRuntime.getRandomValues === 'function') {
      try {
        const bytes = await createWxRandomSource(wxRuntime)(64)
        feedEntropy(bytes)
      } catch {
        // 不阻断基本连接建立
      }
    }
    return connectWithAdapter(createUniSocketAdapter(uniRuntime), opts)
  }

  if (wxRuntime && typeof wxRuntime.connectSocket === 'function') {
    if (typeof wxRuntime.getRandomValues === 'function') {
      try {
        const bytes = await createWxRandomSource(wxRuntime)(64)
        feedEntropy(bytes)
      } catch {
        // 不阻断基本连接建立
      }
    }
    return connectWithAdapter(createWxSocketAdapter(wxRuntime), opts)
  }

  if (getWebSocketConstructor()) {
    return connectWithAdapter(createWebSocketAdapter(), opts)
  }

  throw new NatsUniError(
    'UNSUPPORTED_RUNTIME',
    'No compatible WebSocket runtime detected (expected uni.connectSocket, wx.connectSocket, or global WebSocket).'
  )
}

export const wsconnect = connect
