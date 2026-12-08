import { DataBuffer } from './databuffer'
import { ConnectionError } from './errors'
import { checkOptions } from './options'
import { decodeUtf8, encodeUtf8, toExactArrayBuffer, toUint8Array } from './runtime'
import type {
  ConnectionOptions,
  Deferred,
  Delay,
  DnsResolveFn,
  Server,
  ServerInfo,
  SocketAdapter,
  SocketCloseEvent,
  SocketErrorEvent,
  SocketMessageEvent,
  SocketTaskLike,
  UniNatsConnectionOptions,
  URLParseFn,
} from './types'
import { debugFrame, deferred } from './util'
import { SDK_LANG, SDK_VERSION } from './version'

export const CR_LF = '\r\n'
export const CR_LF_LEN = 2
export const CRLF = encodeUtf8(CR_LF)
export const CR = 13
export const LF = 10

const INFO_LINE_RE = /^INFO\s+([^\r\n]+)\r\n/i

export function protoLen(ba: Uint8Array): number {
  for (let i = 0; i + 1 < ba.length; i++) {
    if (ba[i] === CR && ba[i + 1] === LF) {
      return i + 2
    }
  }
  return -1
}

export function extractProtocolMessage(a: Uint8Array): string {
  const len = protoLen(a)
  if (len > 0) {
    return decodeUtf8(a.subarray(0, len))
  }
  return ''
}

export interface Transport extends AsyncIterable<Uint8Array> {
  readonly isClosed: boolean
  readonly lang: string
  readonly version: string
  readonly closeError?: Error
  stale?: boolean
  readonly tlsUpgraded?: boolean
  connect(server: Server, opts: ConnectionOptions): Promise<void>
  [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array>
  isEncrypted(): boolean
  send(frame: Uint8Array): void
  close(err?: Error): Promise<void>
  disconnect(): void
  closed(): Promise<void | Error>
  discard(): void
}

export interface TransportFactory {
  factory?: () => Transport
  defaultPort?: number
  urlParseFn?: URLParseFn
  dnsResolveFn?: DnsResolveFn
}

function wrapW3cWebSocket(socket: WebSocket): SocketTaskLike & { url?: string } {
  socket.binaryType = 'arraybuffer'
  let openListener: ((event: Record<string, never>) => void) | null = null
  let messageListener: ((event: SocketMessageEvent) => void) | null = null
  let closeListener: ((event: SocketCloseEvent) => void) | null = null
  let errorListener: ((event: SocketErrorEvent) => void) | null = null

  socket.onopen = () => openListener?.({})
  socket.onmessage = (evt: MessageEvent) => {
    messageListener?.({ data: evt.data as ArrayBuffer | Uint8Array | string })
  }
  socket.onclose = (evt: CloseEvent) => {
    closeListener?.({ code: evt.code, reason: evt.reason, wasClean: evt.wasClean })
  }
  socket.onerror = (evt: Event) => {
    const errEvt = evt as { message?: string; error?: unknown }
    errorListener?.({ message: errEvt.message, error: errEvt.error ?? evt })
  }

  return {
    get url() {
      return socket.url
    },
    send(data: ArrayBuffer) {
      socket.send(data)
    },
    close(code?: number, reason?: string) {
      if (code !== undefined) {
        socket.close(code, reason)
      } else {
        socket.close()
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
}

/**
 * 标准 Transport 实现，底层委托给平台无关 SocketAdapter，1:1 对齐 @nats-io/nats-core 3.5.0 WsTransport。
 */
export class SocketAdapterTransport implements Transport {
  readonly version = SDK_VERSION
  readonly lang = SDK_LANG
  closeError: Error | undefined
  stale: boolean | undefined
  readonly tlsUpgraded = false

  private readonly adapter: SocketAdapter
  private task: (SocketTaskLike & { url?: string }) | null = null
  private options: UniNatsConnectionOptions = {}
  private serverUrl = ''
  private connected = false
  private done = false
  private socketClosed = false
  private closeIssued = false
  private peeked = false
  private drainWait: Delay | undefined
  private yields: Uint8Array[] = []
  private signal: Deferred<void> = deferred<void>()
  private readonly closedNotification: Deferred<void | Error> = deferred<void | Error>()

  constructor(adapter: SocketAdapter) {
    this.adapter = adapter
  }

  get isClosed(): boolean {
    return this.done
  }

  private get encrypted(): boolean {
    const u = (this.task?.url || this.serverUrl).toLowerCase()
    return u.startsWith('wss://') || u.startsWith('https://')
  }

  isEncrypted(): boolean {
    return this.connected && this.encrypted
  }

  async connect(server: Server, options: UniNatsConnectionOptions): Promise<void> {
    this.options = options
    this.serverUrl = server.src
    const ok = deferred<void>()

    let task: SocketTaskLike & { url?: string }
    try {
      if (options.wsFactory) {
        const res = await options.wsFactory(server.src, options)
        task = wrapW3cWebSocket(res.socket)
      } else {
        task = this.adapter.connect({
          url: server.src,
          protocols: options.socketProtocols,
          headers: options.socketHeaders,
          timeout: options.socketTimeout,
        })
      }
    } catch (err) {
      const wrapped = err instanceof Error ? err : new ConnectionError(String(err))
      this.done = true
      this.closeError = wrapped
      this.closedNotification.resolve(wrapped)
      throw wrapped
    }

    this.task = task

    const { wssOnly } = options
    if (
      (wssOnly === true && !this.encrypted) ||
      (wssOnly === null && this.encrypted)
    ) {
      const err = new ConnectionError(
        `'wssOnly' requires ${wssOnly ? 'wss' : 'ws'}: the socket's url is "${task.url || server.src}"`
      )
      this.done = true
      this.closeError = err
      this.issueTaskClose()
      this.cleanup()
      throw err
    }

    task.onOpen(() => {
      if (this.done) {
        void this._closed(new Error('aborted'))
      }
    })

    task.onMessage((evt) => {
      if (this.done) return

      let bytes: Uint8Array
      try {
        bytes = toUint8Array(evt.data)
      } catch (err) {
        const error = err instanceof Error ? err : new ConnectionError(String(err))
        if (!this.connected) {
          ok.reject(error)
        }
        void this._closed(error)
        this.cleanup()
        return
      }

      this.yields.push(bytes)
      if (this.peeked) {
        debugFrame(this.options, '>', bytes)
        this.signal.resolve()
        return
      }

      const t = DataBuffer.concat(...this.yields)
      const pm = extractProtocolMessage(t)
      if (pm !== '') {
        const m = INFO_LINE_RE.exec(pm)
        if (!m) {
          const err = new Error('unexpected response from server')
          debugFrame(this.options, '>', t, err)
          ok.reject(err)
          return
        }
        try {
          const info = JSON.parse(m[1]!) as ServerInfo
          checkOptions(info, this.options)
          debugFrame(this.options, '>', t)
          this.peeked = true
          this.connected = true
          this.signal.resolve()
          ok.resolve()
        } catch (err) {
          ok.reject(err)
          return
        }
      }
    })

    task.onClose((evt) => {
      // 底层连接已经关闭，标记 closeIssued 避免后续冗余调用 task.close()
      this.closeIssued = true
      let reason: Error | undefined
      if ((evt.wasClean === false && evt.reason) || (evt.code !== undefined && evt.code !== 1000 && evt.code !== 1005)) {
        reason = new ConnectionError(evt.reason || `WebSocket closed (${evt.code})`)
      } else if (!this.connected && !this.done) {
        reason = new ConnectionError(evt.reason || 'connection closed')
      }
      if (!this.connected) {
        ok.reject(reason || new ConnectionError('connection closed'))
      }
      void this._closed(reason)
      this.cleanup()
    })

    task.onError((evt) => {
      if (this.done) return
      const detail = evt.message || evt.errMsg || 'WebSocket error'
      const err = evt.error instanceof Error ? evt.error : new ConnectionError(detail)
      if (!this.connected) {
        ok.reject(err)
      } else {
        void this._closed(err)
      }
      this.cleanup()
    })

    return ok
  }

  private issueTaskClose(): void {
    if (this.closeIssued || this.socketClosed || !this.task) return
    this.closeIssued = true
    try {
      this.task.close(1000)
    } catch {
      // 忽略底层 socket 已关闭时的异常
    }
  }

  private cleanup(): void {
    this.drainWait?.cancel()
    if (!this.socketClosed) {
      this.socketClosed = true
      this.signal.resolve()
      this.closedNotification.resolve(this.closeError)
    }
  }

  disconnect(): void {
    void this._closed(undefined, true)
  }

  private async _closed(err?: Error, _internal = true): Promise<void | Error> {
    if (this.done) {
      this.issueTaskClose()
      if (this.stale) {
        this.cleanup()
      }
      return this.closedNotification
    }
    this.closeError = err
    this.done = true
    this.signal.resolve()
    this.issueTaskClose()
    if (this.stale) {
      this.cleanup()
    }
    return this.closedNotification
  }

  send(frame: Uint8Array): void {
    if (this.done || !this.task) return
    try {
      const ab = toExactArrayBuffer(frame)
      const res = this.task.send(ab)
      debugFrame(this.options, '<', frame)
      if (res && typeof (res as Promise<void>).then === 'function') {
        void (res as Promise<void>).catch((err) => {
          const error = err instanceof Error ? err : new ConnectionError(String(err))
          debugFrame(this.options, '<', frame, error)
          if (!this.done) {
            void this._closed(error, false)
            this.cleanup()
          }
        })
      }
    } catch (err) {
      const error = err instanceof Error ? err : new ConnectionError(String(err))
      debugFrame(this.options, '<', frame, error)
      if (!this.done) {
        void this._closed(error, false)
        this.cleanup()
      }
    }
  }

  close(err?: Error): Promise<void> {
    return this._closed(err, false).then(() => {})
  }

  closed(): Promise<void | Error> {
    return this.closedNotification
  }

  discard(): void {
    this.stale = true
    this.done = true
    this.signal.resolve()
    this.issueTaskClose()
    this.cleanup()
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array> {
    return this.iterate()
  }

  private async *iterate(): AsyncIterableIterator<Uint8Array> {
    while (true) {
      if (this.yields.length === 0) {
        if (this.done) {
          return
        }
        await this.signal
      }
      if (this.yields.length === 0 && this.done) {
        return
      }
      const yields = this.yields
      this.yields = []
      for (let i = 0; i < yields.length; i++) {
        if (this.done && i > 0) {
          return
        }
        yield yields[i]!
      }
      if (this.done) {
        return
      }
      if (this.yields.length === 0) {
        this.signal = deferred<void>()
      }
    }
  }
}

export function createTransportFactory(
  adapter: SocketAdapter,
  options: UniNatsConnectionOptions = {}
): TransportFactory {
  const bareTls = options.wssOnly !== null
  return {
    defaultPort: bareTls ? 443 : 80,
    factory: () => new SocketAdapterTransport(adapter),
  }
}
