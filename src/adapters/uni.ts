import {
  NatsUniError,
  type SocketAdapter,
  type SocketCloseEvent,
  type SocketConnectOptions,
  type SocketErrorEvent,
  type SocketMessageEvent,
  type SocketTaskLike,
} from '../core/types'

export interface UniSocketTask {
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

export interface UniGlobalLike {
  connectSocket(options: {
    url: string
    header?: Record<string, string>
    protocols?: string[]
    timeout?: number
    complete?: () => void
  }): UniSocketTask
}

declare const uni: UniGlobalLike | undefined

/**
 * 读取 uni-app 运行时全局对象：优先读取自定义注入实例，其次读取词法全局 `uni`，最后回退 `globalThis.uni`。
 */
export function getUniRuntime(customUni?: UniGlobalLike): UniGlobalLike | undefined {
  if (customUni) {
    return customUni
  }
  if (typeof uni !== 'undefined' && uni) {
    return uni
  }
  return (globalThis as { uni?: UniGlobalLike }).uni
}

function resolveUniGlobal(customUni?: UniGlobalLike): UniGlobalLike {
  const target = getUniRuntime(customUni)
  if (!target || typeof target.connectSocket !== 'function') {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      'uni.connectSocket is unavailable. Are you running inside a uni-app runtime?'
    )
  }
  return target
}

/**
 * 创建 uni-app 跨端 Socket 适配器（兼容 App / 小程序 / H5 的 `uni.connectSocket`）。
 * 传入 `complete: () => {}` 以确保 uni-app 始终同步返回 `SocketTask` 实例。
 */
export function createUniSocketAdapter(customUni?: UniGlobalLike): SocketAdapter {
  const uniRuntime = resolveUniGlobal(customUni)

  return {
    name: 'uni',
    connect(options: SocketConnectOptions): SocketTaskLike {
      const task = uniRuntime.connectSocket({
        url: options.url,
        ...(options.headers ? { header: options.headers } : {}),
        ...(options.protocols ? { protocols: options.protocols } : {}),
        ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
        // uni-app 中只有传入了回调函数（如 complete），connectSocket 才会返回 SocketTask 而非 Promise
        complete: () => {},
      })

      if (!task || typeof task.onOpen !== 'function') {
        throw new NatsUniError(
          'SOCKET_CONNECT_FAILED',
          'uni.connectSocket did not return a valid SocketTask.'
        )
      }

      return {
        send(data: ArrayBuffer) {
          return new Promise<void>((resolve, reject) => {
            task.send({
              data,
              success: () => resolve(),
              fail: (err) => reject(err instanceof Error ? err : new Error(String((err as { errMsg?: string })?.errMsg || err))),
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
