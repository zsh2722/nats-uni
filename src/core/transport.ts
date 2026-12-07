import type { ConnectionOptions, Server } from '@nats-io/nats-core'
import {
  checkOptions,
  DataBuffer,
  debugFrame,
  deferred,
  errors,
  extractProtocolMessage,
  INFO,
  type Deferred,
  type ServerInfo,
  type Transport,
} from '@nats-io/nats-core/internal'
import {
  NatsUniError,
  type SocketAdapter,
  type SocketCloseEvent,
  type SocketErrorEvent,
  type SocketMessageEvent,
  type SocketTaskLike,
  type UniNatsConnectionOptions,
} from './types'
import { SDK_LANG, SDK_VERSION } from './version'

function toExactArrayBuffer(frame: Uint8Array): ArrayBuffer {
  if (
    frame.buffer instanceof ArrayBuffer &&
    frame.byteOffset === 0 &&
    frame.byteLength === frame.buffer.byteLength
  ) {
    return frame.buffer
  }
  const copy = new Uint8Array(frame.byteLength)
  copy.set(frame)
  return copy.buffer
}

function toIncomingBytes(data: SocketMessageEvent['data']): Uint8Array {
  if (data instanceof Uint8Array) {
    return data
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  if (typeof data === 'string') {
    return new TextEncoder().encode(data)
  }
  throw new NatsUniError(
    'SOCKET_CONNECT_FAILED',
    `Unsupported WebSocket message payload type: ${typeof data}`
  )
}

function formatSocketError(event: SocketErrorEvent, fallback = 'WebSocket error'): Error {
  if (event.error instanceof Error) {
    return event.error
  }
  const detail = event.message || event.errMsg || fallback
  return new errors.ConnectionError(detail)
}

/**
 * 基于标准 SocketAdapter 实现 @nats-io/nats-core 的 Transport 契约。
 * 对齐官方 WsTransport 生命周期，并修复部分已知边界问题：
 * 1. 发送 Uint8Array 时严格按 byteOffset/byteLength 切片，杜绝发送脏缓冲区；
 * 2. 正确跟踪 connected 状态，保证已建连后触发 SocketError 能准确驱动断线通知。
 */
export class SocketAdapterTransport implements Transport {
  readonly version = SDK_VERSION
  readonly lang = SDK_LANG
  closeError?: Error
  stale?: boolean

  private readonly adapter: SocketAdapter
  private socket: SocketTaskLike | null = null
  private serverUrl = ''
  private options!: UniNatsConnectionOptions
  private connected = false
  private done = false
  private closeIssued = false
  private socketClosed = false
  private peeked = false
  private yields: Uint8Array[] = []
  private signal: Deferred<void> = deferred()
  private readonly closedNotification: Deferred<void | Error> = deferred()

  constructor(adapter: SocketAdapter) {
    this.adapter = adapter
  }

  get isClosed(): boolean {
    return this.done
  }

  get encrypted(): boolean {
    const u = this.serverUrl.toLowerCase()
    return u.startsWith('wss://') || u.startsWith('https://')
  }

  isEncrypted(): boolean {
    return this.connected && this.encrypted
  }

  async connect(server: Server, options: ConnectionOptions): Promise<void> {
    const uniOpts = options as UniNatsConnectionOptions
    this.options = uniOpts
    this.serverUrl = server.src

    const { wssOnly } = uniOpts
    if ((wssOnly === true && !this.encrypted) || (wssOnly === null && this.encrypted)) {
      const err = new errors.ConnectionError(
        `'wssOnly' requires ${wssOnly ? 'wss' : 'ws'}: the socket's url is "${this.serverUrl}"`
      )
      this.done = true
      this.closeError = err
      this._cleanup()
      throw err
    }

    const ok = deferred<void>()
    let settled = false
    const resolveConnect = () => {
      if (!settled) {
        settled = true
        ok.resolve()
      }
    }
    const rejectConnect = (err: Error) => {
      if (!settled) {
        settled = true
        ok.reject(err)
      }
    }

    let task: SocketTaskLike
    try {
      task = this.adapter.connect({
        url: this.serverUrl,
        protocols: uniOpts.socketProtocols,
        headers: uniOpts.socketHeaders,
        timeout: uniOpts.socketTimeout,
      })
    } catch (err) {
      const wrapped = err instanceof Error ? err : new errors.ConnectionError(String(err))
      this.done = true
      this.closeError = wrapped
      this._cleanup()
      throw wrapped
    }

    this.socket = task

    task.onOpen(() => {
      if (this.done) {
        this._closed(new Error('aborted'))
      }
    })

    task.onMessage((me) => {
      if (this.done) {
        return
      }
      let frame: Uint8Array
      try {
        frame = toIncomingBytes(me.data)
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        if (!this.connected) {
          rejectConnect(error)
        }
        void this._closed(error)
        return
      }

      this.yields.push(frame)
      if (this.peeked) {
        this.signal.resolve()
        return
      }

      const buffered = DataBuffer.concat(...this.yields)
      const pm = extractProtocolMessage(buffered)
      if (pm !== '') {
        const match = INFO.exec(pm)
        if (!match || !match[1]) {
          const err = new Error('unexpected response from server')
          debugFrame(this.options, '>', buffered, err)
          rejectConnect(err)
          void this._closed(err)
          return
        }
        try {
          const info = JSON.parse(match[1]) as ServerInfo
          checkOptions(info, this.options)
          this.peeked = true
          this.connected = true
          this.signal.resolve()
          resolveConnect()
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err))
          rejectConnect(error)
          void this._closed(error)
        }
      }
    })

    task.onClose((evt: SocketCloseEvent) => {
      let reason: Error | undefined
      if (evt.wasClean === false && evt.reason) {
        reason = new Error(evt.reason)
      } else if (!this.connected && !this.closeError && evt.code && evt.code !== 1000) {
        reason = new errors.ConnectionError(evt.reason || `WebSocket closed (${evt.code})`)
      }
      if (!this.connected) {
        rejectConnect(reason || new errors.ConnectionError('connection closed before INFO handshake'))
      }
      if (reason && !this.closeError) {
        this.closeError = reason
      }
      this.done = true
      this._cleanup()
    })

    task.onError((evt: SocketErrorEvent) => {
      if (this.done) {
        return
      }
      const err = formatSocketError(evt)
      if (!this.connected) {
        rejectConnect(err)
      } else {
        this._closed(err)
      }
      this._cleanup()
    })

    return ok
  }

  private _issueSocketClose(code?: number): void {
    if (this.closeIssued || this.socketClosed || !this.socket) {
      return
    }
    this.closeIssued = true
    try {
      this.socket.close(code)
    } catch {
      // 忽略底层 socket 已经关闭的异常
    }
  }

  private _cleanup(): void {
    if (!this.socketClosed) {
      this.socketClosed = true
      this.signal.resolve()
      this.closedNotification.resolve(this.closeError)
    }
  }

  disconnect(): void {
    void this._closed(undefined)
  }

  private _closed(err?: Error): Promise<void | Error> {
    if (this.done) {
      if (this.stale || this.socketClosed) {
        this._cleanup()
      }
      return this.closedNotification
    }

    if (err && !this.closeError) {
      this.closeError = err
    }
    this.done = true
    this.signal.resolve()
    this._issueSocketClose(1000)

    if (this.stale || this.socketClosed) {
      this._cleanup()
    }

    return this.closedNotification
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array> {
    return this.iterate()
  }

  async *iterate(): AsyncIterableIterator<Uint8Array> {
    while (true) {
      if (this.done && this.yields.length === 0) {
        return
      }
      if (this.yields.length === 0) {
        await this.signal
      }
      if (this.yields.length === 0) {
        if (this.done) {
          return
        }
        this.signal = deferred()
        continue
      }

      const batch = this.yields
      this.yields = []
      for (let i = 0; i < batch.length; i++) {
        const frame = batch[i]!
        debugFrame(this.options, '>', frame)
        yield frame
      }

      if (this.done && this.yields.length === 0) {
        return
      }
      if (this.yields.length === 0) {
        batch.length = 0
        this.yields = batch
        this.signal = deferred()
      }
    }
  }

  send(frame: Uint8Array): void {
    if (this.done || !this.socket) {
      return
    }
    try {
      const payload = toExactArrayBuffer(frame)
      const result = this.socket.send(payload)
      debugFrame(this.options, '<', frame)
      if (result && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>).catch((err) => {
          debugFrame(this.options, '<', frame, err)
        })
      }
    } catch (err) {
      debugFrame(this.options, '<', frame, err)
    }
  }

  close(err?: Error): Promise<void> {
    return this._closed(err).then(() => undefined)
  }

  closed(): Promise<void | Error> {
    return this.closedNotification
  }

  discard(): void {
    this._issueSocketClose()
    this._cleanup()
  }
}
