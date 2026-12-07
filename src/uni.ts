import { createUniSocketAdapter, type UniGlobalLike } from './adapters/uni'
import { createWxRandomSource, getWxRuntime } from './adapters/wx'
import { connectWithAdapter } from './core/connection'
import { feedEntropy } from './core/nuid'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'

export * from './exports'
export { createUniSocketAdapter, getUniRuntime, type UniGlobalLike, type UniSocketTask } from './adapters/uni'

/**
 * uni-app 跨端标准入口：底层采用 `uni.connectSocket`，兼容 H5、微信小程序与 App 端。
 * 若运行在微信小程序端且存在 `wx.getRandomValues`，将自动异步预取安全随机字节喂入 NUID 熵池。
 */
export async function connect(
  opts: UniNatsConnectionOptions = {},
  customUni?: UniGlobalLike
): Promise<NatsConnection> {
  const wxRuntime = getWxRuntime()
  if (wxRuntime && typeof wxRuntime.getRandomValues === 'function') {
    try {
      const bytes = await createWxRandomSource(wxRuntime)(64)
      feedEntropy(bytes)
    } catch {
      // 熵池喂入失败不阻断基本 Pub/Sub 建连
    }
  }

  const adapter = opts.adapter ?? createUniSocketAdapter(customUni)
  return connectWithAdapter(adapter, opts)
}
