import { createUniSocketAdapter, getUniRuntime, type UniGlobalLike } from './adapters/uni'
import { createWebSocketAdapter, getWebSocketConstructor } from './adapters/web'
import { createWxRandomSource, createWxSocketAdapter, getWxRuntime, type WxGlobalLike } from './adapters/wx'
import { NatsUniError } from './core/errors'
import { feedEntropy, hasEnoughEntropy } from './core/nuid'
import { getGlobalObject } from './core/runtime'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'
import { connectWithAdapter, wsFactoryPlaceholderAdapter } from './core/ws_connect'

export * from './exports'
export { createWebSocketAdapter, getWebSocketConstructor, type WebSocketConstructor } from './adapters/web'
export { createUniSocketAdapter, getUniRuntime, type UniGlobalLike, type UniSocketTask } from './adapters/uni'
export { createWxRandomSource, createWxSocketAdapter, getWxRuntime, type WxGlobalLike, type WxSocketTask } from './adapters/wx'

function isPureBrowserH5(
  uniRuntime: UniGlobalLike | undefined,
  wxRuntime: WxGlobalLike | undefined
): boolean {
  if (wxRuntime && typeof wxRuntime.connectSocket === 'function') return false
  const g = getGlobalObject()
  if (g.plus !== undefined) return false
  return Boolean(
    typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      getWebSocketConstructor() &&
      uniRuntime !== undefined
  )
}

/**
 * 统一跨平台标准连接入口：
 * 1. 显式传入 opts.adapter 时优先使用；
 * 2. 纯浏览器 H5（无 wx/plus）即使存在 uni 也优先使用原生 WebSocket 适配器，确保 binaryType=arraybuffer 可控；
 * 3. 检测到 uni.connectSocket 时使用 uni-app 适配器；
 * 4. 检测到 wx.connectSocket 时使用微信小程序适配器；
 * 5. 检测到标准 WebSocket 时使用 W3C WebSocket 适配器；
 * 6. 均不可用时抛出 NatsUniError('UNSUPPORTED_RUNTIME', ...)。
 */
export async function connect(opts: UniNatsConnectionOptions = {}): Promise<NatsConnection> {
  if (opts.adapter) {
    return connectWithAdapter(opts.adapter, opts)
  }

  const uniRuntime = getUniRuntime()
  const wxRuntime = getWxRuntime()

  if (isPureBrowserH5(uniRuntime, wxRuntime)) {
    return connectWithAdapter(createWebSocketAdapter(), opts)
  }

  if (uniRuntime && typeof uniRuntime.connectSocket === 'function') {
    if (wxRuntime && typeof wxRuntime.getRandomValues === 'function' && !hasEnoughEntropy(64)) {
      try {
        const bytes = await createWxRandomSource(wxRuntime)(64)
        feedEntropy(bytes)
      } catch {
        // 熵池预热失败不阻断基本连接建立
      }
    }
    return connectWithAdapter(createUniSocketAdapter(uniRuntime), opts)
  }

  if (wxRuntime && typeof wxRuntime.connectSocket === 'function') {
    if (typeof wxRuntime.getRandomValues === 'function' && !hasEnoughEntropy(64)) {
      try {
        const bytes = await createWxRandomSource(wxRuntime)(64)
        feedEntropy(bytes)
      } catch {
        // 熵池预热失败不阻断基本连接建立
      }
    }
    return connectWithAdapter(createWxSocketAdapter(wxRuntime), opts)
  }

  if (getWebSocketConstructor()) {
    return connectWithAdapter(createWebSocketAdapter(), opts)
  }

  if (opts.wsFactory) {
    return connectWithAdapter(wsFactoryPlaceholderAdapter, opts)
  }

  throw new NatsUniError(
    'UNSUPPORTED_RUNTIME',
    'No compatible WebSocket runtime detected (expected uni.connectSocket, wx.connectSocket, or global WebSocket).'
  )
}

export const wsconnect = connect
