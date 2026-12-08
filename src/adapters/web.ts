import { NatsUniError } from '../core/errors'
import { getGlobalObject } from '../core/runtime'
import type {
  SocketAdapter,
  SocketCloseEvent,
  SocketConnectOptions,
  SocketErrorEvent,
  SocketMessageEvent,
  SocketTaskLike,
} from '../core/types'

export type WebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocket

export function getWebSocketConstructor(
  customCtor?: WebSocketConstructor
): WebSocketConstructor | undefined {
  if (customCtor) return customCtor
  if (typeof WebSocket === 'function') return WebSocket
  return getGlobalObject().WebSocket as WebSocketConstructor | undefined
}

/**
 * 标准 W3C WebSocket 适配器（用于 H5 / Node 22+ / Deno / Bun）。
 */
export function createWebSocketAdapter(WebSocketCtor?: WebSocketConstructor): SocketAdapter {
  const Ctor = getWebSocketConstructor(WebSocketCtor)
  if (typeof Ctor !== 'function') {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      'Global WebSocket constructor is unavailable in this runtime.'
    )
  }

  return {
    name: 'web',
    connect(options: SocketConnectOptions): SocketTaskLike & { url?: string } {
      const ws =
        options.protocols && options.protocols.length > 0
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
        const errEvt = evt as { message?: string; error?: unknown }
        errorListener?.({ message: errEvt.message, error: errEvt.error ?? evt })
      }

      return {
        get url() {
          return ws.url
        },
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
