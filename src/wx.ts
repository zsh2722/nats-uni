import {
  createWxRandomSource,
  createWxSocketAdapter,
  getWxRuntime,
  type WxGlobalLike,
} from './adapters/wx'
import { feedEntropy, hasEnoughEntropy } from './core/nuid'
import type { NatsConnection, UniNatsConnectionOptions } from './core/types'
import { connectWithAdapter } from './core/ws_connect'

export * from './exports'
export {
  createWxRandomSource,
  createWxSocketAdapter,
  getWxRuntime,
  type WxGlobalLike,
  type WxSocketTask,
} from './adapters/wx'

/**
 * 显式使用 wx.getRandomValues 预热 NUID 安全熵池。
 */
export async function prepareWxCrypto(length = 64, customWx?: WxGlobalLike): Promise<void> {
  const bytes = await createWxRandomSource(customWx)(length)
  feedEntropy(bytes)
}

/**
 * 原生微信小程序 / Taro 标准连接入口。
 */
export async function connect(
  opts: UniNatsConnectionOptions = {},
  customWx?: WxGlobalLike
): Promise<NatsConnection> {
  const wxRuntime = getWxRuntime(customWx)
  if (wxRuntime && typeof wxRuntime.getRandomValues === 'function' && !hasEnoughEntropy(64)) {
    try {
      await prepareWxCrypto(64, wxRuntime)
    } catch {
      // 熵池预热失败不阻断基本连接建立
    }
  }

  const adapter = opts.adapter ?? createWxSocketAdapter(wxRuntime)
  return connectWithAdapter(adapter, opts)
}

export const wsconnect = connect
