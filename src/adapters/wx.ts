import { toUint8Array } from '../core/binary'
import { NatsUniError } from '../core/errors'
import type {
  RandomBytesSource,
  SocketAdapter,
  SocketCloseEvent,
  SocketConnectOptions,
  SocketErrorEvent,
  SocketMessageEvent,
  SocketTaskLike,
} from '../core/types'

export interface WxSocketTask {
  send(options: {
    data: string | ArrayBuffer
    success?: () => void
    fail?: (err: unknown) => void
  }): void
  close(options?: {
    code?: number
    reason?: string
    success?: () => void
    fail?: (err: unknown) => void
  }): void
  onOpen(callback: (res: { header?: Record<string, string> }) => void): void
  onMessage(callback: (res: { data: string | ArrayBuffer }) => void): void
  onClose(callback: (res: { code?: number; reason?: string }) => void): void
  onError(callback: (res: { errMsg?: string }) => void): void
}

export interface WxGlobalLike {
  connectSocket(options: {
    url: string
    header?: Record<string, string>
    protocols?: string[]
    timeout?: number
  }): WxSocketTask
  getRandomValues?(options: {
    length: number
    success?: (res: { randomValues: ArrayBuffer | Uint8Array }) => void
    fail?: (err: unknown) => void
  }): Promise<{ randomValues: ArrayBuffer | Uint8Array }> | void
}

declare const wx: WxGlobalLike | undefined

/**
 * 读取微信小程序运行时全局对象：优先读取自定义注入，其次读取词法全局 `wx`，最后回退 `globalThis.wx`。
 */
export function getWxRuntime(customWx?: WxGlobalLike): WxGlobalLike | undefined {
  if (customWx) return customWx
  if (typeof wx !== 'undefined' && wx) return wx
  return (globalThis as { wx?: WxGlobalLike }).wx
}

export function resolveWxGlobal(customWx?: WxGlobalLike): WxGlobalLike {
  const target = getWxRuntime(customWx)
  if (!target || typeof target.connectSocket !== 'function') {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      'wx.connectSocket is unavailable. Are you running inside a WeChat Mini Program runtime?'
    )
  }
  return target
}

/**
 * 基于微信小程序 `wx.getRandomValues` 构建跨 Realm 安全的 RandomBytesSource。
 * 使用 Object.prototype.toString / ArrayBuffer.isView 检测跨上下文二进制，绝不使用 instanceof ArrayBuffer。
 */
export function createWxRandomSource(customWx?: WxGlobalLike): RandomBytesSource {
  const wxRuntime = getWxRuntime(customWx)
  const getRandomValues = wxRuntime?.getRandomValues
  if (typeof getRandomValues !== 'function') {
    throw new NatsUniError(
      'CRYPTO_UNAVAILABLE',
      'wx.getRandomValues is unavailable. Please upgrade WeChat Mini Program base library (>= 2.15.0).'
    )
  }

  return (length: number) =>
    new Promise<Uint8Array>((resolve, reject) => {
      let settled = false
      const settleOk = (raw: unknown) => {
        if (settled) return
        try {
          const bytes = toUint8Array(raw)
          settled = true
          resolve(bytes)
        } catch (err) {
          settled = true
          reject(
            new NatsUniError('CRYPTO_UNAVAILABLE', 'wx.getRandomValues returned invalid randomValues.', {
              cause: err,
            })
          )
        }
      }
      const settleFail = (err: unknown) => {
        if (settled) return
        settled = true
        const detail = (err as { errMsg?: string })?.errMsg || String(err)
        reject(new NatsUniError('CRYPTO_UNAVAILABLE', `wx.getRandomValues failed: ${detail}`, { cause: err }))
      }

      try {
        const maybePromise = getRandomValues.call(wxRuntime, {
          length,
          success: (res) => settleOk(res?.randomValues),
          fail: settleFail,
        })
        if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
          void (maybePromise as Promise<{ randomValues?: unknown }>).then(
            (res) => {
              if (res && res.randomValues !== undefined) {
                settleOk(res.randomValues)
              }
            },
            settleFail
          )
        }
      } catch (err) {
        settleFail(err)
      }
    })
}

/**
 * 创建原生微信小程序 `wx.connectSocket` 适配器。
 */
export function createWxSocketAdapter(customWx?: WxGlobalLike): SocketAdapter {
  const wxRuntime = resolveWxGlobal(customWx)

  return {
    name: 'wx',
    connect(options: SocketConnectOptions): SocketTaskLike {
      const task = wxRuntime.connectSocket({
        url: options.url,
        ...(options.headers ? { header: options.headers } : {}),
        ...(options.protocols ? { protocols: options.protocols } : {}),
        ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
      })

      if (!task || typeof task.onOpen !== 'function') {
        throw new NatsUniError(
          'SOCKET_CONNECT_FAILED',
          'wx.connectSocket did not return a valid SocketTask.'
        )
      }

      return {
        send(data: ArrayBuffer) {
          return new Promise<void>((resolve, reject) => {
            task.send({
              data,
              success: () => resolve(),
              fail: (err) =>
                reject(
                  err instanceof Error
                    ? err
                    : new Error(String((err as { errMsg?: string })?.errMsg || err))
                ),
            })
          })
        },
        close(code?: number, reason?: string) {
          task.close({
            ...(code !== undefined ? { code } : {}),
            ...(reason !== undefined ? { reason } : {}),
          })
        },
        onOpen(listener) {
          task.onOpen((res) => listener({ header: res?.header }))
        },
        onMessage(listener: (event: SocketMessageEvent) => void) {
          task.onMessage((res) => listener({ data: res.data }))
        },
        onClose(listener: (event: SocketCloseEvent) => void) {
          task.onClose((res) => listener({ code: res?.code, reason: res?.reason }))
        },
        onError(listener: (event: SocketErrorEvent) => void) {
          task.onError((res) => listener({ errMsg: res?.errMsg, error: res }))
        },
      }
    },
  }
}
