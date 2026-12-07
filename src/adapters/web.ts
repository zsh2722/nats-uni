import {
  NatsUniError,
  type SocketAdapter,
  type SocketCloseEvent,
  type SocketConnectOptions,
  type SocketErrorEvent,
  type SocketMessageEvent,
  type SocketTaskLike,
} from '../core/types'

export type WebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocket

/**
 * 创建基于标准 W3C WebSocket 的适配器（主要用于统一接口或扩展测试）。
 * 注：在 `nats-uni/web` 入口中默认直通 `@nats-io/nats-core` 原生 `wsconnect`，零额外开销。
 */
export function createWebSocketAdapter(
  WebSocketCtor?: WebSocketConstructor
): SocketAdapter {
  const Ctor =
    WebSocketCtor ??
    (typeof WebSocket === 'function'
      ? WebSocket
      : (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket)
  if (typeof Ctor !== 'function') {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      'Global WebSocket constructor is unavailable in this runtime.'
    )
  }

  return {
    name: 'web',
    connect(options: SocketConnectOptions): SocketTaskLike {
      const ws = options.protocols && options.protocols.length > 0
        ? new Ctor(options.url, options.protocols)
        : new Ctor(options.url)
      ws.binaryType = 'arraybuffer'

      let openListener: ((event: Record<string, never>) => void) | null = null
      let messageListener: ((event: SocketMessageEvent) => void) | null = null
      let closeListener: ((event: SocketCloseEvent) => void) | null = null
      let errorListener: ((event: SocketErrorEvent) => void) | null = null

      ws.onopen = () => {
        openListener?.({})
      }
      ws.onmessage = (evt: MessageEvent) => {
        messageListener?.({ data: evt.data as ArrayBuffer | Uint8Array | string })
      }
      ws.onclose = (evt: CloseEvent) => {
        closeListener?.({
          code: evt.code,
          reason: evt.reason,
          wasClean: evt.wasClean,
        })
      }
      ws.onerror = (evt: Event) => {
        const message = (evt as { message?: string }).message
        errorListener?.({ message, error: evt })
      }

      return {
        send(data: ArrayBuffer) {
          ws.send(data)
        },
        close(code?: number, reason?: string) {
          if (code !== undefined) {
            ws.close(code, reason)
          } else {
            ws.close()
          }
        },
        onOpen(listener) {
          openListener = listener
        },
        onMessage(listener) {
          messageListener = listener
        },
        onClose(listener) {
          closeListener = listener
        },
        onError(listener) {
          errorListener = listener
        },
      }
    },
  }
}
