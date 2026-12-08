import { createUniSocketAdapter, type UniGlobalLike } from './adapters/uni'
import { createWxRandomSource, getWxRuntime } from './adapters/wx'
import { feedEntropy, hasEnoughEntropy } from './core/nuid'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'
import { connectWithAdapter } from './core/ws_connect'

export * from './exports'
export { createUniSocketAdapter, getUniRuntime, type UniGlobalLike, type UniSocketTask } from './adapters/uni'

/**
 * uni-app 跨端标准入口：底层采用 uni.connectSocket，兼容 H5、微信小程序与 App 端。
 */
export async function connect(
  opts: UniNatsConnectionOptions = {},
  customUni?: UniGlobalLike
): Promise<NatsConnection> {
  const wxRuntime = getWxRuntime()
  if (wxRuntime && typeof wxRuntime.getRandomValues === 'function' && !hasEnoughEntropy(64)) {
    try {
      const bytes = await createWxRandomSource(wxRuntime)(64)
      feedEntropy(bytes)
    } catch {
      // 熵池预热失败不阻断基本 Pub/Sub 建连
    }
  }

  const adapter = opts.adapter ?? createUniSocketAdapter(customUni)
  return connectWithAdapter(adapter, opts)
}

export const wsconnect = connect
