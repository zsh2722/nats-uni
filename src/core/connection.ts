import { concatBytes, decodeUtf8, Empty, encodeUtf8, toExactArrayBuffer, toUint8Array } from './binary'
import {
  AuthorizationError,
  ClosedConnectionError,
  ConnectionError,
  DrainingConnectionError,
  InvalidArgumentError,
  InvalidOperationError,
  InvalidSubjectError,
  NoRespondersError,
  PermissionViolationError,
  ProtocolError,
  TimeoutError,
} from './errors'
import { decodeHeaders, encodeHeaders } from './headers'
import { nuid } from './nuid'
import { NatsParser } from './parser'
import { AsyncQueue } from './queue'
import type {
  Msg,
  MsgCallback,
  MsgHdrs,
  NatsConnection,
  Payload,
  PublishOptions,
  RequestOptions,
  ServerInfo,
  SocketAdapter,
  SocketCloseEvent,
  SocketErrorEvent,
  SocketTaskLike,
  Stats,
  Status,
  Subscription,
  SubscriptionOptions,
  UniNatsConnectionOptions,
} from './types'
import { parseWsUrl, validateWssOnly } from './url'
import { SDK_LANG, SDK_VERSION } from './version'

const CR_LF = '\r\n'
const WHITESPACE_RE = /[ \n\r\t]/
const DEFAULT_CONNECT_TIMEOUT = 20000
const DEFAULT_PING_INTERVAL = 120000
const DEFAULT_MAX_PING_OUT = 2
const DEFAULT_RECONNECT_TIME_WAIT = 2000
const DEFAULT_RECONNECT_JITTER = 100
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 10

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function validateSubject(subject: string, allowWildcards: boolean): void {
  if (!subject || WHITESPACE_RE.test(subject)) {
    throw new InvalidSubjectError(subject)
  }
  if (!allowWildcards && (subject.includes('*') || subject.includes('>'))) {
    throw new InvalidSubjectError(subject)
  }
}

function mapServerError(rawMessage: string): Error {
  const lower = rawMessage.toLowerCase()
  if (lower.includes('authorization violation')) {
    return new AuthorizationError(rawMessage)
  }
  if (lower.includes('permissions violation')) {
    return new PermissionViolationError(rawMessage)
  }
  return new ProtocolError(rawMessage)
}

class MsgImpl implements Msg {
  readonly subject: string
  readonly sid: number
  readonly reply?: string
  readonly data: Uint8Array
  readonly headers?: MsgHdrs
  private readonly conn: NatsConnectionImpl

  constructor(
    conn: NatsConnectionImpl,
    subject: string,
    sid: number,
    data: Uint8Array,
    reply?: string,
    headers?: MsgHdrs
  ) {
    this.conn = conn
    this.subject = subject
    this.sid = sid
    this.data = data
    this.reply = reply
    this.headers = headers
  }

  respond(data: Payload = Empty, opts?: PublishOptions): boolean {
    if (!this.reply) {
      return false
    }
    this.conn.publish(this.reply, data, opts)
    return true
  }

  string(): string {
    return decodeUtf8(this.data)
  }

  json<T = unknown>(): T {
    return JSON.parse(this.string()) as T
  }
}

class SubscriptionImpl implements Subscription {
  private readonly conn: NatsConnectionImpl
  private readonly subject: string
  readonly sid: number
  readonly queueName?: string
  max?: number
  private readonly callback?: MsgCallback<Msg>
  private readonly queue: AsyncQueue<Msg> | null
  private readonly closedDeferred = createDeferred<void | Error>()
  private received = 0
  private processed = 0
  private closedFlag = false
  private drainingFlag = false
  private timeoutTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    conn: NatsConnectionImpl,
    sid: number,
    subject: string,
    opts: SubscriptionOptions
  ) {
    this.conn = conn
    this.sid = sid
    this.subject = subject
    this.queueName = opts.queue
    this.max = opts.max
    this.callback = opts.callback
    this.queue = typeof opts.callback === 'function' ? null : new AsyncQueue<Msg>()

    if (typeof opts.timeout === 'number' && opts.timeout > 0) {
      this.timeoutTimer = setTimeout(() => {
        if (!this.closedFlag && this.received === 0) {
          const err = new TimeoutError(`subscription '${this.subject}' timed out`)
          this.deliverErrorAndClose(err)
          this.conn._removeSubscription(this.sid, false)
        }
      }, opts.timeout)
    }
  }

  get closed(): Promise<void | Error> {
    return this.closedDeferred.promise
  }

  isDraining(): boolean {
    return this.drainingFlag
  }

  isClosed(): boolean {
    return this.closedFlag
  }

  getSubject(): string {
    return this.subject
  }

  getMax(): number | undefined {
    return this.max
  }

  getReceived(): number {
    return this.received
  }

  getProcessed(): number {
    return this.processed
  }

  getPending(): number {
    return this.queue ? this.queue.pending : 0
  }

  getID(): number {
    return this.sid
  }

  getRemaining(): number | undefined {
    if (this.max === undefined) return undefined
    const left = this.max - this.received
    return left > 0 ? left : 0
  }

  private clearTimer(): void {
    if (this.timeoutTimer !== undefined) {
      clearTimeout(this.timeoutTimer)
      this.timeoutTimer = undefined
    }
  }

  _deliver(msg: Msg): void {
    if (this.closedFlag) return
    this.clearTimer()
    this.received += 1

    if (this.callback) {
      try {
        const res = this.callback(null, msg)
        if (res && typeof (res as Promise<void>).then === 'function') {
          void (res as Promise<void>).then(
            () => {
              this.processed += 1
            },
            () => {
              this.processed += 1
            }
          )
        } else {
          this.processed += 1
        }
      } catch {
        this.processed += 1
      }
    } else if (this.queue) {
      this.queue.push(msg)
    }

    if (this.max !== undefined && this.received >= this.max) {
      this._closeInternal()
      this.conn._removeSubscription(this.sid, false)
    }
  }

  private deliverErrorAndClose(err: Error): void {
    if (this.closedFlag) return
    if (this.callback) {
      try {
        void this.callback(err, undefined as unknown as Msg)
      } catch {
        // ignore callback errors
      }
    }
    this._closeInternal(err)
  }

  _closeInternal(err?: Error): void {
    if (this.closedFlag) return
    this.closedFlag = true
    this.clearTimer()
    this.queue?.close(err)
    this.closedDeferred.resolve(err)
  }

  unsubscribe(max?: number): void {
    if (this.closedFlag) return
    if (typeof max === 'number' && max > 0) {
      this.max = this.received + max
      this.conn._sendUnsub(this.sid, max)
      return
    }
    this.conn._removeSubscription(this.sid, true)
    this._closeInternal()
  }

  async drain(): Promise<void> {
    if (this.conn.isClosed()) {
      throw new ClosedConnectionError()
    }
    if (this.closedFlag) {
      throw new InvalidOperationError('subscription is already closed')
    }
    this.drainingFlag = true
    this.clearTimer()
    this.conn._sendUnsub(this.sid)
    try {
      await this.conn.flush()
    } finally {
      this.conn._removeSubscription(this.sid, false)
      this._closeInternal()
    }
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<Msg> {
    if (!this.queue) {
      throw new InvalidOperationError('cannot iterate over a callback subscription')
    }
    const baseIterator = this.queue
    return {
      next: async () => {
        const res = await baseIterator.next()
        if (!res.done) {
          this.processed += 1
        }
        return res
      },
      return: async () => {
        this.unsubscribe()
        return { value: undefined as unknown as Msg, done: true }
      },
      [Symbol.asyncIterator]() {
        return this
      },
    }
  }
}

interface PendingPong {
  deferred: Deferred<void>
  sentAt: number
}

interface PendingMuxRequest {
  subject: string
  deferred: Deferred<Msg>
  timer: ReturnType<typeof setTimeout>
}

interface SocketSession {
  task: SocketTaskLike
  serverUrl: string
  parser: NatsParser
  closeIssued: boolean
  socketClosed: boolean
  handshakeSettled: boolean
  connectTimer: ReturnType<typeof setTimeout> | undefined
}

/**
 * 标准零依赖 NATS Core 客户端实现，遵循 NATS 线协议与官方 NatsConnection API。
 */
export class NatsConnectionImpl implements NatsConnection {
  info?: ServerInfo

  private readonly adapter: SocketAdapter
  private readonly options: UniNatsConnectionOptions
  private readonly serverPool: string[]
  private serverIndex = 0
  private currentServer = ''

  private session: SocketSession | null = null
  private closedFlag = false
  private drainingFlag = false
  private connectedFlag = false
  private reconnectAttempts = 0
  private lastRtt = 0

  private nextSid = 1
  private readonly subscriptions = new Map<number, SubscriptionImpl>()
  private readonly statusQueue = new AsyncQueue<Status>()
  private readonly closedDeferred = createDeferred<void | Error>()
  private pendingPongs: PendingPong[] = []
  private pendingPingsOut = 0
  private pingTimer: ReturnType<typeof setInterval> | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private drainPromise: Promise<void> | null = null
  private closePromise: Promise<void> | null = null

  private muxPrefix = ''
  private muxSub: SubscriptionImpl | null = null
  private readonly muxRequests = new Map<string, PendingMuxRequest>()

  private readonly statsCounters: Stats = {
    inBytes: 0,
    outBytes: 0,
    inMsgs: 0,
    outMsgs: 0,
  }

  private constructor(adapter: SocketAdapter, options: UniNatsConnectionOptions, servers: string[]) {
    this.adapter = adapter
    this.options = options
    this.serverPool = servers
  }

  static async connect(
    adapter: SocketAdapter,
    options: UniNatsConnectionOptions = {}
  ): Promise<NatsConnection> {
    if ((options as { tls?: unknown }).tls) {
      throw new InvalidArgumentError("'tls' is not configurable on WebSocket connections")
    }

    const w = options.wssOnly
    if (w !== undefined && w !== null && typeof w !== 'boolean') {
      throw new InvalidArgumentError("'wssOnly' must be true, false or null")
    }

    const bareTls = w !== null
    const rawServers = options.servers
      ? Array.isArray(options.servers)
        ? options.servers
        : [options.servers]
      : [bareTls ? 'wss://127.0.0.1:443' : 'ws://127.0.0.1:80']

    if (rawServers.length === 0) {
      throw new InvalidArgumentError('servers must not be empty')
    }

    validateWssOnly(rawServers, w, bareTls)
    const normalizedServers = rawServers.map((s) => parseWsUrl(s, undefined, bareTls).href)

    const conn = new NatsConnectionImpl(adapter, options, normalizedServers)
    await conn.establishInitialConnection()
    return conn
  }

  private async establishInitialConnection(): Promise<void> {
    const maxAttempts = this.options.waitOnFirstConnect ? -1 : 1
    let attempts = 0
    let lastErr: Error | undefined

    while (!this.closedFlag && (maxAttempts === -1 || attempts < maxAttempts)) {
      const targetUrl = this.pickNextServer()
      attempts += 1
      try {
        await this.dial(targetUrl)
        return
      } catch (err) {
        lastErr = err instanceof Error ? err : new ConnectionError(String(err))
        if (err instanceof AuthorizationError || err instanceof PermissionViolationError) {
          break
        }
        if (maxAttempts !== -1 && attempts >= maxAttempts) {
          break
        }
        await this.delayWithJitter(this.getReconnectWait())
      }
    }

    const finalErr = lastErr || new ConnectionError('unable to connect to any NATS server')
    this.finalizeClose(finalErr)
    throw finalErr
  }

  private pickNextServer(): string {
    const url = this.serverPool[this.serverIndex % this.serverPool.length]!
    this.serverIndex = (this.serverIndex + 1) % this.serverPool.length
    return url
  }

  private getReconnectWait(): number {
    const wait = this.options.reconnectTimeWait ?? DEFAULT_RECONNECT_TIME_WAIT
    const jitter = this.options.reconnectJitter ?? DEFAULT_RECONNECT_JITTER
    return wait + (jitter > 0 ? Math.floor(Math.random() * jitter) : 0)
  }

  private delayWithJitter(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined
        resolve()
      }, ms)
    })
  }

  private async resolveConnectAuth(nonce?: string): Promise<Record<string, string>> {
    const auth: Record<string, string> = {}
    const { token, user, pass, authenticator } = this.options

    if (token) {
      auth.auth_token = token
    }
    if (user) {
      auth.user = user
      if (pass !== undefined) auth.pass = pass
    }

    if (typeof authenticator === 'function') {
      const res = await authenticator(nonce)
      Object.assign(auth, res)
    } else if (authenticator && typeof authenticator === 'object') {
      Object.assign(auth, authenticator)
    }

    return auth
  }

  private buildConnectPayload(auth: Record<string, string>): string {
    const echo = this.options.noEcho === true ? false : (this.options.echo ?? true)
    const body: Record<string, unknown> = {
      verbose: this.options.verbose ?? false,
      pedantic: this.options.pedantic ?? false,
      lang: SDK_LANG,
      version: SDK_VERSION,
      protocol: 1,
      headers: this.options.headers ?? true,
      no_responders: true,
      echo,
      ...(this.options.name ? { name: this.options.name } : {}),
      ...auth,
    }
    return `CONNECT ${JSON.stringify(body)}${CR_LF}`
  }

  private dial(serverUrl: string): Promise<void> {
    const handshakeDeferred = createDeferred<void>()
    const connectTimeoutMs = this.options.timeout ?? DEFAULT_CONNECT_TIMEOUT

    const parser = new NatsParser({
      onInfo: (rawJson) => {
        void this.handleInfoFrame(session, rawJson, handshakeDeferred)
      },
      onOk: () => {
        // +OK ignored when verbose is false
      },
      onErr: (message) => {
        const err = mapServerError(message)
        if (!session.handshakeSettled) {
          this.settleHandshakeReject(session, handshakeDeferred, err)
          this.closeSessionSocket(session, 1000)
        } else {
          this.statusQueue.push({ type: 'error', error: err })
          this.handleSessionLost(session, err)
        }
      },
      onPing: () => {
        this.sendRawString(session, `PONG${CR_LF}`)
      },
      onPong: () => {
        this.pendingPingsOut = 0
        const pong = this.pendingPongs.shift()
        if (pong) {
          this.lastRtt = Math.max(0, Date.now() - pong.sentAt)
          pong.deferred.resolve()
        }
      },
      onMsg: (args, headerData, payload) => {
        this.statsCounters.inMsgs += 1
        this.statsCounters.inBytes += headerData.byteLength + payload.byteLength
        const sub = this.subscriptions.get(args.sid)
        if (!sub) return
        const hdrs = args.headerBytes > 0 ? decodeHeaders(headerData) : undefined
        const msg = new MsgImpl(this, args.subject, args.sid, payload, args.reply, hdrs)
        sub._deliver(msg)
      },
    })

    let task: SocketTaskLike
    try {
      task = this.adapter.connect({
        url: serverUrl,
        protocols: this.options.socketProtocols,
        headers: this.options.socketHeaders,
        timeout: this.options.socketTimeout,
      })
    } catch (err) {
      const wrapped = err instanceof Error ? err : new ConnectionError(String(err))
      return Promise.reject(wrapped)
    }

    const session: SocketSession = {
      task,
      serverUrl,
      parser,
      closeIssued: false,
      socketClosed: false,
      handshakeSettled: false,
      connectTimer: undefined,
    }
    this.session = session

    if (connectTimeoutMs > 0) {
      session.connectTimer = setTimeout(() => {
        if (!session.handshakeSettled) {
          const err = new TimeoutError(`connection timeout (${connectTimeoutMs}ms)`)
          this.settleHandshakeReject(session, handshakeDeferred, err)
          this.closeSessionSocket(session, 1000)
        }
      }, connectTimeoutMs)
    }

    task.onOpen(() => {
      if (this.closedFlag || this.session !== session) {
        this.closeSessionSocket(session, 1000)
      }
    })

    task.onMessage((evt) => {
      if (this.closedFlag || this.session !== session || session.socketClosed) return
      try {
        const bytes = toUint8Array(evt.data)
        session.parser.parse(bytes)
      } catch (err) {
        const error = err instanceof Error ? err : new ProtocolError(String(err))
        if (!session.handshakeSettled) {
          this.settleHandshakeReject(session, handshakeDeferred, error)
          this.closeSessionSocket(session, 1000)
        } else {
          this.handleSessionLost(session, error)
        }
      }
    })

    task.onClose((evt: SocketCloseEvent) => {
      session.socketClosed = true
      this.clearSessionTimer(session)
      const reason =
        evt.wasClean === false || (evt.code !== undefined && evt.code !== 1000)
          ? new ConnectionError(evt.reason || `WebSocket closed (${evt.code ?? 'abnormal'})`)
          : undefined

      if (!session.handshakeSettled) {
        this.settleHandshakeReject(
          session,
          handshakeDeferred,
          reason || new ConnectionError('connection closed before handshake completed')
        )
        return
      }
      this.handleSessionLost(session, reason)
    })

    task.onError((evt: SocketErrorEvent) => {
      const detail = evt.message || evt.errMsg || 'WebSocket error'
      const err = evt.error instanceof Error ? evt.error : new ConnectionError(detail)
      if (!session.handshakeSettled) {
        this.settleHandshakeReject(session, handshakeDeferred, err)
        this.closeSessionSocket(session, 1000)
        return
      }
      this.handleSessionLost(session, err)
    })

    return handshakeDeferred.promise
  }

  private async handleInfoFrame(
    session: SocketSession,
    rawJson: string,
    handshakeDeferred: Deferred<void>
  ): Promise<void> {
    if (session.socketClosed || this.session !== session) return

    let serverInfo: ServerInfo
    try {
      serverInfo = JSON.parse(rawJson) as ServerInfo
    } catch (err) {
      const error = new ProtocolError(`invalid INFO payload: ${String(err)}`)
      this.settleHandshakeReject(session, handshakeDeferred, error)
      this.closeSessionSocket(session, 1000)
      return
    }

    const isFirstInfo = !session.handshakeSettled
    this.info = serverInfo
    this.mergeClusterUrls(serverInfo)

    if (!isFirstInfo) {
      if (serverInfo.ldm) {
        this.statusQueue.push({ type: 'ldm', server: session.serverUrl })
      }
      return
    }

    try {
      const auth = await this.resolveConnectAuth(serverInfo.nonce)
      if (this.closedFlag || this.session !== session || session.socketClosed) {
        return
      }
      const connectCmd = this.buildConnectPayload(auth)
      const pongDeferred = createDeferred<void>()
      this.pendingPongs.push({ deferred: pongDeferred, sentAt: Date.now() })

      // 在一次写帧中合并 CONNECT + PING，同时注册首个 PONG 确认建连
      this.sendRawString(session, `${connectCmd}PING${CR_LF}`)
      await pongDeferred.promise

      if (this.closedFlag || this.session !== session || session.socketClosed) {
        return
      }
      this.currentServer = session.serverUrl
      this.connectedFlag = true
      this.reconnectAttempts = 0
      this.settleHandshakeResolve(session, handshakeDeferred)
      this.startPingTimer(session)
    } catch (err) {
      const error = err instanceof Error ? err : new ConnectionError(String(err))
      this.settleHandshakeReject(session, handshakeDeferred, error)
      this.closeSessionSocket(session, 1000)
    }
  }

  private mergeClusterUrls(info: ServerInfo): void {
    if (this.options.ignoreClusterUpdates || !Array.isArray(info.connect_urls)) return
    const bareTls = this.options.wssOnly !== null
    const encrypted = parseWsUrl(this.session?.serverUrl || this.serverPool[0]!, undefined, bareTls).encrypted
    const added: string[] = []
    for (const raw of info.connect_urls) {
      try {
        const normalized = parseWsUrl(raw, encrypted, bareTls).href
        if (!this.serverPool.includes(normalized)) {
          this.serverPool.push(normalized)
          added.push(normalized)
        }
      } catch {
        // 忽略无效的集群广播地址
      }
    }
    if (added.length > 0) {
      this.statusQueue.push({ type: 'update', added })
    }
  }

  private clearSessionTimer(session: SocketSession): void {
    if (session.connectTimer !== undefined) {
      clearTimeout(session.connectTimer)
      session.connectTimer = undefined
    }
  }

  private settleHandshakeResolve(session: SocketSession, d: Deferred<void>): void {
    if (session.handshakeSettled) return
    session.handshakeSettled = true
    this.clearSessionTimer(session)
    d.resolve()
  }

  private settleHandshakeReject(session: SocketSession, d: Deferred<void>, err: Error): void {
    if (session.handshakeSettled) return
    session.handshakeSettled = true
    this.clearSessionTimer(session)
    d.reject(err)
  }

  private closeSessionSocket(session: SocketSession, code?: number): void {
    if (session.closeIssued || session.socketClosed) return
    session.closeIssued = true
    try {
      session.task.close(code)
    } catch {
      // 忽略底层 socket 已经关闭的异常
    }
  }

  private stopPingTimer(): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer)
      this.pingTimer = undefined
    }
  }

  private startPingTimer(session: SocketSession): void {
    this.stopPingTimer()
    const interval = this.options.pingInterval ?? DEFAULT_PING_INTERVAL
    const maxPingOut = this.options.maxPingOut ?? DEFAULT_MAX_PING_OUT
    if (interval <= 0) return

    this.pendingPingsOut = 0
    this.pingTimer = setInterval(() => {
      if (this.closedFlag || this.session !== session || session.socketClosed) {
        return
      }
      if (this.pendingPingsOut >= maxPingOut) {
        this.statusQueue.push({ type: 'staleConnection' })
        this.handleSessionLost(session, new ConnectionError('stale connection: ping timeout'))
        return
      }
      this.pendingPingsOut += 1
      this.statusQueue.push({ type: 'ping', pendingPings: this.pendingPingsOut })
      const d = createDeferred<void>()
      d.promise.catch(() => {})
      this.pendingPongs.push({ deferred: d, sentAt: Date.now() })
      this.sendRawString(session, `PING${CR_LF}`)
    }, interval)
  }

  private rejectPendingPongs(reason: Error): void {
    while (this.pendingPongs.length > 0) {
      const p = this.pendingPongs.shift()!
      p.deferred.reject(reason)
    }
  }

  private handleSessionLost(session: SocketSession, err?: Error): void {
    if (this.session !== session) return
    this.stopPingTimer()
    this.closeSessionSocket(session, 1000)
    this.session = null

    const wasConnected = this.connectedFlag
    this.connectedFlag = false
    this.rejectPendingPongs(err || new ConnectionError('connection disconnected'))

    if (this.closedFlag) {
      this.finalizeClose(err)
      return
    }

    if (wasConnected && this.currentServer) {
      this.statusQueue.push({ type: 'disconnect', server: this.currentServer })
    }

    const canReconnect = (this.options.reconnect ?? true) && !this.drainingFlag
    const maxReconnects = this.options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS
    if (!canReconnect || (maxReconnects !== -1 && this.reconnectAttempts >= maxReconnects)) {
      this.finalizeClose(err)
      return
    }

    void this.runReconnectLoop(maxReconnects)
  }

  private async runReconnectLoop(maxReconnects: number): Promise<void> {
    this.statusQueue.push({ type: 'reconnecting' })
    while (!this.closedFlag && !this.drainingFlag) {
      if (maxReconnects !== -1 && this.reconnectAttempts >= maxReconnects) {
        this.finalizeClose(new ConnectionError('maximum reconnect attempts reached'))
        return
      }
      this.reconnectAttempts += 1
      await this.delayWithJitter(this.getReconnectWait())
      if (this.closedFlag || this.drainingFlag) return

      const target = this.pickNextServer()
      try {
        await this.dial(target)
        this.resubscribeAll()
        this.statusQueue.push({ type: 'reconnect', server: target })
        return
      } catch (err) {
        if (err instanceof AuthorizationError || err instanceof PermissionViolationError) {
          this.finalizeClose(err)
          return
        }
      }
    }
  }

  private resubscribeAll(): void {
    const active = this.session
    if (!active) return
    const cmds: string[] = []
    for (const sub of this.subscriptions.values()) {
      if (sub.isClosed()) continue
      const queueSeg = sub.queueName ? ` ${sub.queueName}` : ''
      cmds.push(`SUB ${sub.getSubject()}${queueSeg} ${sub.sid}${CR_LF}`)
      const remaining = sub.getRemaining()
      if (remaining !== undefined && remaining > 0) {
        cmds.push(`UNSUB ${sub.sid} ${remaining}${CR_LF}`)
      }
    }
    if (cmds.length > 0) {
      this.sendRawString(active, cmds.join(''))
    }
  }

  private sendRawString(session: SocketSession, text: string): void {
    this.sendRawBytes(session, encodeUtf8(text))
  }

  private sendRawBytes(session: SocketSession, bytes: Uint8Array): void {
    if (session.socketClosed || this.closedFlag) return
    this.statsCounters.outBytes += bytes.byteLength
    try {
      const result = session.task.send(toExactArrayBuffer(bytes))
      if (result && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>).catch(() => {
          // 异步发送错误由 socket onError/onClose 或心跳超时统一感知
        })
      }
    } catch {
      // ignore synchronous write failure
    }
  }

  private ensureOpenSession(checkDrainForSub: boolean, checkDrainForPub: boolean): SocketSession {
    if (this.closedFlag) {
      throw new ClosedConnectionError()
    }
    if ((checkDrainForSub || checkDrainForPub) && this.drainingFlag) {
      throw new DrainingConnectionError()
    }
    if (!this.session || !this.connectedFlag) {
      throw new ConnectionError('connection is not ready')
    }
    return this.session
  }

  publish(subject: string, payload: Payload = Empty, options?: PublishOptions): void {
    const session = this.ensureOpenSession(false, true)
    validateSubject(subject, false)
    if (options?.reply) {
      validateSubject(options.reply, false)
    }

    const bodyBytes = toUint8Array(payload)
    const headerBytes = options?.headers ? encodeHeaders(options.headers) : Empty
    const totalBytes = headerBytes.byteLength + bodyBytes.byteLength

    if (this.info && this.info.max_payload > 0 && totalBytes > this.info.max_payload) {
      throw new InvalidArgumentError(`payload size ${totalBytes} exceeds server max_payload ${this.info.max_payload}`)
    }

    const replySeg = options?.reply ? ` ${options.reply}` : ''
    let frame: Uint8Array
    if (headerBytes.byteLength > 0) {
      const cmd = encodeUtf8(
        `HPUB ${subject}${replySeg} ${headerBytes.byteLength} ${totalBytes}${CR_LF}`
      )
      frame = concatBytes(cmd, headerBytes, bodyBytes, encodeUtf8(CR_LF))
    } else {
      const cmd = encodeUtf8(`PUB ${subject}${replySeg} ${bodyBytes.byteLength}${CR_LF}`)
      frame = concatBytes(cmd, bodyBytes, encodeUtf8(CR_LF))
    }

    this.statsCounters.outMsgs += 1
    this.sendRawBytes(session, frame)
  }

  subscribe(subject: string, opts: SubscriptionOptions = {}): Subscription {
    const session = this.ensureOpenSession(true, false)
    validateSubject(subject, true)

    const sid = this.nextSid++
    const sub = new SubscriptionImpl(this, sid, subject, opts)
    this.subscriptions.set(sid, sub)

    const queueSeg = opts.queue ? ` ${opts.queue}` : ''
    let cmd = `SUB ${subject}${queueSeg} ${sid}${CR_LF}`
    if (typeof opts.max === 'number' && opts.max > 0) {
      cmd += `UNSUB ${sid} ${opts.max}${CR_LF}`
    }
    this.sendRawString(session, cmd)

    return sub
  }

  _sendUnsub(sid: number, max?: number): void {
    const session = this.session
    if (!session || session.socketClosed) return
    const cmd =
      typeof max === 'number' && max > 0 ? `UNSUB ${sid} ${max}${CR_LF}` : `UNSUB ${sid}${CR_LF}`
    this.sendRawString(session, cmd)
  }

  _removeSubscription(sid: number, sendUnsub: boolean): void {
    if (sendUnsub) {
      this._sendUnsub(sid)
    }
    this.subscriptions.delete(sid)
  }

  async request(
    subject: string,
    payload: Payload = Empty,
    opts: RequestOptions = {}
  ): Promise<Msg> {
    if (this.closedFlag) {
      throw new ClosedConnectionError()
    }
    if (this.drainingFlag) {
      throw new DrainingConnectionError()
    }
    validateSubject(subject, false)

    const timeoutMs = opts.timeout ?? 1000
    if (opts.noMux) {
      const replySubject = opts.reply || `${this.options.inboxPrefix || '_INBOX'}.${nuid.next()}`
      const deferred = createDeferred<Msg>()
      const sub = this.subscribe(replySubject, {
        max: 1,
        callback: (err, msg) => {
          if (err) {
            deferred.reject(err)
          } else if (msg.headers?.code === 503) {
            deferred.reject(new NoRespondersError(subject))
          } else {
            deferred.resolve(msg)
          }
        },
      })
      const timer = setTimeout(() => {
        sub.unsubscribe()
        deferred.reject(new TimeoutError(`request '${subject}' timed out`))
      }, timeoutMs)

      try {
        this.publish(subject, payload, { reply: replySubject, headers: opts.headers })
        return await deferred.promise
      } finally {
        clearTimeout(timer)
      }
    }

    if (!this.muxPrefix || !this.muxSub || this.muxSub.isClosed()) {
      const base = this.options.inboxPrefix || '_INBOX'
      this.muxPrefix = `${base}.${nuid.next()}`
      this.muxSub = this.subscribe(`${this.muxPrefix}.*`, {
        callback: (_err, msg) => {
          const token = msg.subject.slice(this.muxPrefix.length + 1)
          const pending = this.muxRequests.get(token)
          if (!pending) return
          this.muxRequests.delete(token)
          clearTimeout(pending.timer)
          if (msg.headers?.code === 503) {
            pending.deferred.reject(new NoRespondersError(pending.subject))
          } else {
            pending.deferred.resolve(msg)
          }
        },
      }) as SubscriptionImpl
    }

    const token = nuid.next()
    const replyInbox = `${this.muxPrefix}.${token}`
    const deferred = createDeferred<Msg>()
    const timer = setTimeout(() => {
      if (this.muxRequests.delete(token)) {
        deferred.reject(new TimeoutError(`request '${subject}' timed out`))
      }
    }, timeoutMs)

    this.muxRequests.set(token, { subject, deferred, timer })
    try {
      this.publish(subject, payload, { reply: replyInbox, headers: opts.headers })
      return await deferred.promise
    } catch (err) {
      if (this.muxRequests.delete(token)) {
        clearTimeout(timer)
      }
      throw err
    }
  }

  async flush(): Promise<void> {
    const session = this.ensureOpenSession(false, false)
    const deferred = createDeferred<void>()
    this.pendingPongs.push({ deferred, sentAt: Date.now() })
    this.sendRawString(session, `PING${CR_LF}`)
    return deferred.promise
  }

  async rtt(): Promise<number> {
    const start = Date.now()
    await this.flush()
    const measured = Date.now() - start
    return measured >= 0 ? measured : this.lastRtt
  }

  async reconnect(): Promise<void> {
    if (this.closedFlag) {
      throw new ClosedConnectionError()
    }
    this.statusQueue.push({ type: 'forceReconnect' })
    const current = this.session
    if (current) {
      this.closeSessionSocket(current, 1000)
    }
  }

  async drain(): Promise<void> {
    if (this.closedFlag) {
      throw new ClosedConnectionError()
    }
    if (this.drainPromise) {
      return this.drainPromise
    }
    this.drainingFlag = true
    this.drainPromise = (async () => {
      const subs = Array.from(this.subscriptions.values())
      for (const sub of subs) {
        if (!sub.isClosed()) {
          this._sendUnsub(sub.sid)
        }
      }
      try {
        if (this.session && this.connectedFlag) {
          await this.flush()
        }
      } catch {
        // 即使 flush 失败也要继续关闭连接
      }
      await this.close()
    })()
    return this.drainPromise
  }

  async close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise
    }
    this.closePromise = (async () => {
      const current = this.session
      if (current) {
        this.closeSessionSocket(current, 1000)
      }
      this.finalizeClose()
      await this.closedDeferred.promise
    })()
    return this.closePromise
  }

  private finalizeClose(err?: Error): void {
    if (this.closedFlag) return
    this.closedFlag = true
    this.connectedFlag = false
    this.stopPingTimer()
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }

    if (this.session) {
      this.closeSessionSocket(this.session, 1000)
      this.session = null
    }

    const closeReason = err || new ClosedConnectionError()
    this.rejectPendingPongs(closeReason)

    for (const [token, pending] of this.muxRequests.entries()) {
      clearTimeout(pending.timer)
      this.muxRequests.delete(token)
      pending.deferred.reject(closeReason)
    }

    for (const sub of this.subscriptions.values()) {
      sub._closeInternal(err)
    }
    this.subscriptions.clear()

    this.statusQueue.push({ type: 'close' })
    this.statusQueue.close()
    this.closedDeferred.resolve(err)
  }

  closed(): Promise<void | Error> {
    return this.closedDeferred.promise
  }

  isClosed(): boolean {
    return this.closedFlag
  }

  isDraining(): boolean {
    return this.drainingFlag
  }

  getServer(): string {
    if (!this.currentServer) return ''
    return parseWsUrl(this.currentServer).hostname + ':' + parseWsUrl(this.currentServer).port
  }

  status(): AsyncIterable<Status> {
    return this.statusQueue
  }

  stats(): Stats {
    return { ...this.statsCounters }
  }
}

export function connectWithAdapter(
  adapter: SocketAdapter,
  opts: UniNatsConnectionOptions = {}
): Promise<NatsConnection> {
  return NatsConnectionImpl.connect(adapter, opts)
}
