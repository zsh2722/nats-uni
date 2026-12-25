import { isAsyncAuth } from './authenticator'
import { DataBuffer } from './databuffer'
import {
  AuthorizationError,
  ClosedConnectionError,
  ConnectionError,
  DrainingConnectionError,
  ensureError,
  InvalidArgumentError,
  InvalidOperationError,
  PermissionViolationError,
  ProtocolError,
  reportCallbackError,
  RequestError,
  UserAuthenticationExpiredError,
} from './errors'
import { MsgHdrsImpl } from './headers'
import { Heartbeat } from './heartbeats'
import { MsgImpl } from './msg'
import { MuxSubscription } from './muxsubscription'
import { DEFAULT_RECONNECT_TIME_WAIT, type ParsedUniOptions } from './options'
import { Kind, Parser, type ParserDispatcher, type ParserEvent } from './parser'
import { QueuedIteratorImpl } from './queued_iterator'
import { RequestOne } from './request'
import {
  type AbortControllerLike,
  createAbortController,
  decodeUtf8,
  Empty,
  encodeUtf8,
  getAsyncDisposeSymbol,
  isUint8Array,
  scheduleMicrotask,
} from './runtime'
import { Features, parseSemVer } from './semver'
import { checkConnectUrls, type ServerImpl, Servers } from './servers'
import { CR_LF, CRLF, type Transport, type TransportFactory } from './transport'
import type {
  Auth,
  Deferred,
  Delay,
  FirstConnectFn,
  Msg,
  MsgCallback,
  MsgHdrs,
  Payload,
  PublishOptions,
  Replier,
  Request,
  ServerInfo,
  Status,
  Subscription,
  SubscriptionOptions,
  Timeout,
  TraceOptions,
} from './types'
import { deferred, delay, extend, timeout } from './util'

const FLUSH_THRESHOLD = 1024 * 32
const PONG_CMD = new Uint8Array([80, 79, 78, 71, 13, 10])
const PING_CMD = new Uint8Array([80, 73, 78, 71, 13, 10])
const DEFAULT_CLOSE_TIMEOUT = 2000
const ERR_RECONNECT_HANDLER_FAILED = 'client option reconnectToServer handler failed'
const ERR_RECONNECT_HANDLER_NOT_IN_POOL = 'returned server is not in the pool'

function isDelayedServer(x: unknown): x is { server: ServerImpl; delay: number } {
  return Boolean(x !== null && typeof x === 'object' && 'server' in x && 'delay' in x)
}

export class Connect {
  echo?: boolean
  no_responders?: boolean
  protocol = 1
  verbose?: boolean
  pedantic?: boolean
  jwt?: string
  nkey?: string
  sig?: string
  user?: string
  pass?: string
  auth_token?: string
  tls_required?: boolean
  name?: string
  lang: string
  version: string
  headers?: boolean

  constructor(
    transport: { version: string; lang: string },
    opts: ParsedUniOptions,
    auth: Auth
  ) {
    this.version = transport.version
    this.lang = transport.lang
    if (opts.noEcho) {
      this.echo = false
    } else if (opts.echo !== undefined) {
      this.echo = opts.echo
    }
    this.verbose = opts.verbose
    this.pedantic = opts.pedantic
    this.tls_required = opts.tls ? true : undefined
    this.name = opts.name
    if (auth) {
      extend(this, auth)
    }
  }
}

class SlowNotifier {
  private readonly slow: number
  private readonly cb: (pending: number) => void
  private notified = false

  constructor(slow: number, cb: (pending: number) => void) {
    this.slow = slow
    this.cb = cb
  }

  maybeNotify(pending: number): void {
    if (pending <= this.slow) {
      this.notified = false
    } else if (!this.notified) {
      this.cb(pending)
      this.notified = true
    }
  }
}

export class SubscriptionImpl extends QueuedIteratorImpl<Msg> implements Subscription {
  sid = 0
  queue?: string
  draining = false
  max?: number
  subject: string
  drained?: Promise<void>
  protocol: ProtocolHandler
  timer?: Timeout<never>
  info?: unknown
  cleanupFn?: (sub: SubscriptionImpl, info: unknown) => void
  closed: Deferred<void | Error>
  requestSubject?: string
  slow?: SlowNotifier
  callback: MsgCallback<Msg>
  receivedAtReconnect = 0
  private readonly inflightCallbacks = new Set<Promise<void>>()

  constructor(protocol: ProtocolHandler, subject: string, opts: SubscriptionOptions = {}) {
    super()
    this.queue = opts.queue
    this.max = opts.max
    this.protocol = protocol
    this.subject = subject
    this.noIterator = typeof opts.callback === 'function'
    this.closed = deferred<void | Error>()
    const asyncTraces = !(protocol.options?.noAsyncTraces || false)

    const userCb = opts.callback
    this.callback = (err: Error | null, msg: Msg) => {
      this.cancelTimeout()
      if (userCb) {
        return userCb(err, msg)
      }
      if (err) {
        this.stop(err)
      } else {
        this.push(msg)
      }
      if (!err && this.slow) {
        this.slow.maybeNotify(this.getPending())
      }
    }

    if (opts.timeout) {
      this.timer = timeout<never>(opts.timeout, asyncTraces)
      this.timer
        .then(() => {
          this.timer = undefined
        })
        .catch((err: Error) => {
          if (!this.timer) {
            return
          }
          this.stop(err)
          if (this.noIterator) {
            this.protocol.guardedCallback(this, err, {} as Msg)
            this.closed.resolve(err)
            if (this.protocol.subscriptions.get(this.sid) === this) {
              this.unsubscribe()
            }
          }
        })
    }

    if (!this.noIterator) {
      this.iterClosed.then((err) => {
        this.closed.resolve(err)
        this.unsubscribe()
      })
    }
  }

  _trackCallback(p: Promise<void>): void {
    this.inflightCallbacks.add(p)
    const done = () => {
      this.inflightCallbacks.delete(p)
    }
    p.then(done, done)
  }

  setSlowNotificationFn(slow: number, fn?: (pending: number) => void): void {
    this.slow = undefined
    if (fn) {
      if (this.noIterator) {
        throw new Error("callbacks don't support slow notifications")
      }
      this.slow = new SlowNotifier(slow, fn)
    }
  }

  close(err?: Error): void {
    if (!this.isClosed()) {
      this.cancelTimeout()
      const fn = () => {
        this.stop(err)
        if (this.cleanupFn) {
          try {
            this.cleanupFn(this, this.info)
          } catch {
            // 忽略清理函数内部异常
          }
        }
        this.closed.resolve(err)
      }
      if (this.noIterator) {
        fn()
      } else {
        this.push(fn)
      }
    }
  }

  unsubscribe(max?: number): void {
    this.protocol.unsubscribe(this, max)
  }

  cancelTimeout(): void {
    if (this.timer) {
      this.timer.cancel()
      this.timer = undefined
    }
  }

  drain(): Promise<void> {
    if (this.protocol.isClosed()) {
      return Promise.reject(new ClosedConnectionError())
    }
    if (this.isClosed()) {
      return Promise.reject(new InvalidOperationError('subscription is already closed'))
    }
    if (!this.drained) {
      this.cancelTimeout()
      this.protocol.unsub(this)
      this.draining = true
      this.drained = this.protocol
        .flush(deferred<void>())
        .then(async () => {
          if (this.inflightCallbacks.size > 0) {
            await Promise.allSettled(Array.from(this.inflightCallbacks))
          }
          this.protocol.subscriptions.cancel(this)
          if (!this.noIterator && this.yielding) {
            await this.closed
          }
        })
        .catch(async () => {
          this.protocol.subscriptions.cancel(this)
          if (!this.noIterator && this.yielding) {
            await this.closed
          }
        })
    }
    return this.drained
  }

  isDraining(): boolean {
    return this.draining
  }

  isClosed(): boolean {
    return this.done
  }

  getSubject(): string {
    return this.subject
  }

  getMax(): number | undefined {
    return this.max
  }

  getID(): number {
    return this.sid
  }
}

const asyncDisposeSym = getAsyncDisposeSymbol()
if (asyncDisposeSym) {
  Object.defineProperty(SubscriptionImpl.prototype, asyncDisposeSym, {
    value: async function (this: SubscriptionImpl): Promise<void> {
      if (this.protocol.isClosed() || this.isClosed()) {
        return
      }
      if (this.drained) {
        await this.drained
        return
      }
      await this.drain()
    },
    enumerable: false,
    configurable: true,
    writable: true,
  })
}

export class Subscriptions {
  private mux: SubscriptionImpl | null = null
  private readonly subs = new Map<number, SubscriptionImpl>()
  sidCounter = 0

  size(): number {
    return this.subs.size
  }

  add(s: SubscriptionImpl): SubscriptionImpl {
    this.sidCounter++
    s.sid = this.sidCounter
    this.subs.set(s.sid, s)
    return s
  }

  setMux(s: SubscriptionImpl | null): SubscriptionImpl | null {
    this.mux = s
    return s
  }

  getMux(): SubscriptionImpl | null {
    return this.mux
  }

  get(sid: number): SubscriptionImpl | undefined {
    return this.subs.get(sid)
  }

  resub(s: SubscriptionImpl): SubscriptionImpl {
    this.sidCounter++
    this.subs.delete(s.sid)
    s.sid = this.sidCounter
    this.subs.set(s.sid, s)
    return s
  }

  all(): SubscriptionImpl[] {
    return Array.from(this.subs.values())
  }

  cancel(s?: SubscriptionImpl): void {
    if (s) {
      s.close()
      this.subs.delete(s.sid)
    }
  }

  handleError(err: PermissionViolationError): boolean {
    const subs = this.all()
    let sub: SubscriptionImpl | undefined
    if (err.operation === 'subscription') {
      sub = subs.find((s) => s.subject === err.subject && s.queue === err.queue)
    } else if (err.operation === 'publish') {
      sub = subs.find((s) => s.requestSubject === err.subject)
    }
    if (sub) {
      sub.protocol.guardedCallback(sub, err, {} as Msg)
      sub.close(err)
      this.subs.delete(sub.sid)
      return sub !== this.mux
    }
    return false
  }

  close(): void {
    this.subs.forEach((sub) => {
      sub.close()
    })
  }
}

function traceHeaders(options?: PublishOptions): MsgHdrs | undefined {
  const opts = options as (PublishOptions & TraceOptions) | undefined
  const dest = typeof opts?.traceDestination === 'string'
  const only = opts?.traceOnly === true
  if (!dest && !only) {
    return opts?.headers
  }
  const src = opts?.headers
  const h = new MsgHdrsImpl(src?.code, src?.description)
  if (src) {
    for (const [k, v] of src) {
      h.headers.set(k, [...v])
    }
  }
  if (only) {
    h.set('Nats-Trace-Only', 'true')
  }
  if (dest && opts?.traceDestination) {
    h.set('Nats-Trace-Dest', opts.traceDestination)
  }
  return h
}

export function parseInfo(m: Uint8Array, ignoreClusterUpdates?: boolean): ServerInfo {
  const info = JSON.parse(decodeUtf8(m)) as ServerInfo
  if (typeof info.version === 'string' && info.version.length > 0) {
    parseSemVer(info.version)
  }
  if (ignoreClusterUpdates) {
    delete info.connect_urls
  } else {
    checkConnectUrls(info.connect_urls)
  }
  return info
}

function isRefusedDial(err: Error): boolean {
  return err instanceof ConnectionError && err.message.startsWith('connection refused')
}

export function dialError(
  failed: Array<{ server: string; error: Error }>,
  lastErr: Error | null
): Error | null {
  if (!lastErr || !failed.some((f) => f.error === lastErr)) {
    return lastErr
  }
  if (failed.length < 2) {
    return lastErr
  }
  const reason = failed.find((f) => !isRefusedDial(f.error))?.error ?? lastErr
  return Object.assign(reason, {
    errors: failed.filter((f) => f.error !== reason),
  })
}

function callbackName(sub: SubscriptionImpl): string {
  const q = sub.queue ? ` (queue "${sub.queue}")` : ''
  return `subscription callback for "${sub.subject}"${q}`
}

/**
 * 标准 NATS 协议控制器，1:1 对齐 @nats-io/nats-core 3.5.0 ProtocolHandler。
 */
export class ProtocolHandler implements ParserDispatcher, Replier {
  connected = false
  connectedOnce = false
  infoReceived = false
  private authPendingTs = 0
  private authAbort: AbortControllerLike | undefined
  info: ServerInfo | undefined
  muxSubscriptions = new MuxSubscription()
  options: ParsedUniOptions
  outbound = new DataBuffer()
  private readonly controlFrames = new Set<Uint8Array>()
  pongs: Array<Deferred<void>> = []
  subscriptions = new Subscriptions()
  transport!: Transport
  readonly transportFactory: TransportFactory
  noMorePublishing = false
  private connectError: ((err?: Error) => void) | undefined
  publisher: { _check?: (subject: string, sub: boolean, pub: boolean) => void }
  _closed = false
  _closing = false
  _draining = false
  closed: Deferred<void | Error>
  listeners: Array<QueuedIteratorImpl<Status>> = []
  heartbeats: Heartbeat
  parser: Parser
  outMsgs = 0
  inMsgs = 0
  outBytes = 0
  inBytes = 0
  pendingLimit = FLUSH_THRESHOLD
  closeTimeout = DEFAULT_CLOSE_TIMEOUT
  lastError: Error | undefined
  abortReconnect = false
  private readonly waitOnFirstConnect: FirstConnectFn | undefined
  private firstConnectFailures = 0
  whyClosed = ''
  servers: Servers
  server: ServerImpl | undefined
  features: Features
  private connectPromise: Promise<void> | null = null
  private dialDelay: Delay | null = null
  private raceTimer: Timeout<never> | undefined
  private readLoop: Promise<void> | undefined

  constructor(
    options: ParsedUniOptions,
    publisher: { _check?: (subject: string, sub: boolean, pub: boolean) => void },
    transportFactory: TransportFactory
  ) {
    this.options = options
    this.publisher = publisher
    this.transportFactory = transportFactory

    const w = options.waitOnFirstConnect
    this.waitOnFirstConnect =
      w === true ? () => true : typeof w === 'function' ? w : undefined

    const extOpts = options as ParsedUniOptions & {
      pendingLimit?: number
      closeTimeout?: number
    }
    this.pendingLimit = extOpts.pendingLimit || this.pendingLimit
    this.closeTimeout = extOpts.closeTimeout || DEFAULT_CLOSE_TIMEOUT

    this.features = new Features({ major: 0, minor: 0, micro: 0 })
    this.servers = new Servers({
      randomize: !options.noRandomize,
      urlParseFn: transportFactory.urlParseFn,
    })
    this.servers.setServers(options.servers)
    this.closed = deferred<void | Error>()
    this.parser = new Parser(this)
    this.heartbeats = new Heartbeat(
      this,
      this.options.pingInterval,
      this.options.maxPingOut
    )
  }

  private resetOutbound(): void {
    const pongs = this.pongs
    this.pongs = []
    const err = new RequestError('connection disconnected')
    err.stack = ''
    pongs.forEach((p) => {
      p.reject(err)
    })
    // 与官方 @nats-io/nats-core 直接 outbound.reset() 不同：本库保留重连前未发出的 PUB/HPUB 业务帧；
    // 按对象引用剔除 PING 与 SUB/UNSUB 控制帧，避免误删任意二进制载荷，也避免重连时与 sendSubscriptions() 重复重放旧控制命令或产生幽灵订阅。
    if (this.outbound.buffers.length > 0) {
      let bytes = 0
      const kept: Uint8Array[] = []
      for (let i = 0; i < this.outbound.buffers.length; i++) {
        const b = this.outbound.buffers[i]!
        if (b !== PING_CMD && !this.controlFrames.has(b)) {
          kept.push(b)
          bytes += b.length
        }
      }
      this.outbound.buffers = kept
      this.outbound.byteLength = bytes
    }
    this.controlFrames.clear()
    this.parser = new Parser(this)
    this.infoReceived = false
    this.abortAuth()
  }

  private abortAuth(): void {
    this.authPendingTs = 0
    this.authAbort?.abort()
    this.authAbort = undefined
  }

  dispatchStatus(status: Status): void {
    this.listeners.forEach((q) => {
      q.push(status)
    })
  }

  private prepare(): Deferred<void> {
    if (this.transport) {
      this.transport.discard()
    }
    this.info = undefined
    this.resetOutbound()
    const pong = deferred<void>()
    pong.catch(() => {
      // 提前注册 catch，防止握手尚未 await 时发生 reject 导致未捕获异常
    })
    this.pongs.unshift(pong)
    this.connectError = (err?: Error) => {
      pong.reject(err)
    }
    if (typeof this.transportFactory?.factory !== 'function') {
      throw new Error('transport fn is not set')
    }
    this.readLoop = undefined
    const t = this.transportFactory.factory()
    this.transport = t
    t.closed().then(async () => {
      if (t !== this.transport) {
        return
      }
      const wasConnected = this.connected
      this.connected = false
      if (this.readLoop) {
        await this.readLoop
      }
      if (t !== this.transport) {
        return
      }
      if (!wasConnected) {
        this.connectError?.(
          t.closeError || this.lastError || new ConnectionError('connection closed')
        )
        return
      }
      if (!this.isClosed()) {
        await this.disconnected(t.closeError || this.lastError)
      }
    })
    return pong
  }

  disconnect(): void {
    this.dispatchStatus({ type: 'staleConnection' })
    if (this.transport) {
      this.transport.stale = true
      this.transport.disconnect()
    }
  }

  reconnect(): Promise<void> {
    if (this.connected && this.transport) {
      this.dispatchStatus({ type: 'forceReconnect' })
      this.transport.disconnect()
    }
    return Promise.resolve()
  }

  private async disconnected(err?: Error): Promise<void> {
    this.heartbeats.cancel()
    this.dispatchStatus({
      type: 'disconnect',
      server: (this.server ?? this.servers.getCurrentServer())?.toString() ?? '',
    })
    if (this.options.reconnect && this.options.maxReconnectAttempts !== 0 && !this._draining) {
      await this.dialLoop()
        .then(() => {
          this.dispatchStatus({
            type: 'reconnect',
            server: this.servers.getCurrentServer()?.toString() ?? '',
          })
          if (this.lastError instanceof UserAuthenticationExpiredError) {
            this.lastError = undefined
          }
        })
        .catch((reconnectErr) => {
          this.close(reconnectErr instanceof Error ? reconnectErr : undefined).catch(() => {})
        })
    } else {
      await this.close(err).catch(() => {})
    }
  }

  private async dial(srv: ServerImpl): Promise<void> {
    const pong = this.prepare()
    try {
      this.raceTimer = timeout<never>(this.options.timeout)
      const t = this.transport
      const cp = t.connect(srv, this.options)
      await Promise.race([cp, this.raceTimer])
      this.readLoop = (async () => {
        try {
          for await (const b of t) {
            if (t !== this.transport) {
              break
            }
            this.parser.parse(b)
          }
        } catch (err) {
          const protoErr = err instanceof Error ? err : new ProtocolError(String(err))
          this.lastError = protoErr
          if (this.connectError) {
            this.connectError(protoErr)
          } else {
            this.transport.disconnect()
          }
        }
      })()
      this.readLoop.catch(() => {})
    } catch (err) {
      pong.reject(err)
    }

    try {
      await Promise.race([this.raceTimer, pong])
      if (this._closing) {
        throw new ClosedConnectionError()
      }
      if (this.transport.isClosed) {
        throw (
          this.transport.closeError ||
          this.lastError ||
          new ConnectionError('connection closed')
        )
      }
      this.raceTimer?.cancel()
      this.connected = true
      this.connectError = undefined
      if (
        this.lastError instanceof ProtocolError ||
        this.lastError instanceof AuthorizationError ||
        this.lastError instanceof UserAuthenticationExpiredError
      ) {
        this.lastError = undefined
      }
      this.sendSubscriptions()
      this.connectedOnce = true
      srv.didConnect = true
      srv.reconnects = 0
      this.flushPending()
      this.heartbeats.start()
    } catch (err) {
      this.raceTimer?.cancel()
      this.abortAuth()
      await this.closeTransport(err instanceof Error ? err : undefined)
      throw err
    }
  }

  private async _doDial(srv: ServerImpl): Promise<void> {
    const alts = await srv.resolve()
    if (this._closing) {
      throw new ClosedConnectionError()
    }
    let lastErr: Error | null = null
    const failed: Array<{ server: string; error: Error }> = []
    for (const a of alts) {
      try {
        lastErr = null
        if (this.connectedOnce) {
          this.dispatchStatus({ type: 'reconnecting' })
        }
        await this.dial(a)
        return
      } catch (err) {
        lastErr = err instanceof Error ? err : new ConnectionError(String(err))
        failed.push({ server: a.toString(), error: lastErr })
        if (this._closing) {
          break
        }
        if (!this.connectedOnce && this.waitOnFirstConnect) {
          let keepTrying: boolean
          try {
            keepTrying = this.waitOnFirstConnect({
              server: a.toString(),
              error: lastErr,
              attempts: ++this.firstConnectFailures,
            })
          } catch (cbErr) {
            keepTrying = false
            lastErr = ensureError('waitOnFirstConnect', cbErr)
          }
          if (!keepTrying) {
            this.abortReconnect = true
            break
          }
        }
      }
    }
    throw dialError(failed, lastErr)
  }

  dialLoop(): Promise<void> {
    if (this.connectPromise === null) {
      this.connectPromise = this.dodialLoop()
      this.connectPromise
        .then(() => {})
        .catch(() => {})
        .finally(() => {
          this.connectPromise = null
        })
    }
    return this.connectPromise
  }

  private reconnectDelay(): number {
    const fn = this.options.reconnectDelayHandler
    if (!fn) {
      return DEFAULT_RECONNECT_TIME_WAIT
    }
    try {
      return fn()
    } catch (err) {
      throw ensureError('reconnectDelayHandler', err)
    }
  }

  private async dodialLoop(): Promise<void> {
    let lastError: Error | undefined
    while (true) {
      if (this._closed || this._closing) {
        this.servers.clear()
      }
      const wait = this.reconnectDelay()
      let maxWait = wait
      const srv = this.selectServer()
      if (!srv || this.abortReconnect) {
        if (lastError) {
          throw lastError
        } else if (this.lastError) {
          throw this.lastError
        } else {
          throw new ConnectionError('connection refused')
        }
      }

      const now = Date.now()
      if (srv.lastConnect === 0 || srv.lastConnect + wait <= now) {
        let target = srv
        let extraDelay = 0
        if (this.options.reconnectToServer) {
          try {
            const snap = this.servers.snapshotForHandler()
            const r = this.options.reconnectToServer(snap, this.info ?? null)
            let picked: ServerImpl | null = null
            if (isDelayedServer(r)) {
              const found = this.servers.find(r.server)
              if (!found) {
                throw new Error(ERR_RECONNECT_HANDLER_NOT_IN_POOL)
              }
              picked = found
              extraDelay =
                Number.isFinite(r.delay) && r.delay > 0 ? Math.floor(r.delay) : 0
            } else if (r !== null) {
              const found = this.servers.find(r as ServerImpl)
              if (!found) {
                throw new Error(ERR_RECONNECT_HANDLER_NOT_IN_POOL)
              }
              picked = found
            }
            if (picked !== null && picked !== srv) {
              target = picked
              this.servers.setCurrent(target)
              this.server = target
            }
          } catch (cause) {
            const c = ensureError('reconnectToServer', cause)
            throw new ConnectionError(`${ERR_RECONNECT_HANDLER_FAILED}: ${c.message}`, {
              cause: c,
            })
          }
        }

        if (extraDelay > 0) {
          this.dialDelay = delay(extraDelay)
          await this.dialDelay
        }

        target.lastConnect = Date.now()
        try {
          await this._doDial(target)
          break
        } catch (err) {
          lastError = err instanceof Error ? err : new ConnectionError(String(err))
          if (!this.connectedOnce) {
            if (this.waitOnFirstConnect) {
              continue
            }
            this.servers.removeCurrentServer()
          }
          target.reconnects++
          const mra = this.options.maxReconnectAttempts ?? 0
          if (mra !== -1 && target.reconnects >= mra) {
            this.servers.removeCurrentServer()
          }
        }
      } else {
        maxWait = Math.min(maxWait, srv.lastConnect + wait - now)
        this.dialDelay = delay(maxWait)
        await this.dialDelay
      }
    }
  }

  static async connect(
    options: ParsedUniOptions,
    publisher: { _check?: (subject: string, sub: boolean, pub: boolean) => void },
    transportFactory: TransportFactory
  ): Promise<ProtocolHandler> {
    const h = new ProtocolHandler(options, publisher, transportFactory)
    await h.dialLoop()
    return h
  }

  static toError(s: string): Error {
    let err: Error | null = PermissionViolationError.parse(s)
    if (err) {
      return err
    }
    err = UserAuthenticationExpiredError.parse(s)
    if (err) {
      return err
    }
    err = AuthorizationError.parse(s)
    if (err) {
      return err
    }
    return new ProtocolError(s)
  }

  guardedCallback(sub: SubscriptionImpl, err: Error | null, msg: Msg): void {
    try {
      const r = sub.callback(err, msg)
      if (r && typeof (r as Promise<void>).then === 'function') {
        const p = (r as Promise<void>).then(undefined, (e) => {
          reportCallbackError(callbackName(sub), e)
        })
        sub._trackCallback(p)
      }
    } catch (e) {
      reportCallbackError(callbackName(sub), e)
    }
  }

  private processMsg(msgArg: { subject: Uint8Array; sid: number; reply?: Uint8Array; hdr: number; size: number }, data: Uint8Array): void {
    this.inMsgs++
    this.inBytes += data.length
    if (!this.subscriptions.sidCounter) {
      return
    }
    const sub = this.subscriptions.get(msgArg.sid)
    if (!sub) {
      return
    }
    sub.received += 1
    if (sub.timer) {
      sub.cancelTimeout()
    }
    this.guardedCallback(sub, null, new MsgImpl(msgArg, data, this))
    if (sub.max !== undefined && sub.received >= sub.max) {
      sub.unsubscribe()
    }
  }

  private processError(m: Uint8Array): void {
    let s = decodeUtf8(m)
    if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
      s = s.slice(1, s.length - 1)
    }
    const err = ProtocolHandler.toError(s)
    if (err instanceof PermissionViolationError) {
      const mux = this.subscriptions.getMux()
      const isMuxPermission = mux ? err.subject === mux.subject : false
      this.subscriptions.handleError(err)
      this.muxSubscriptions.handleError(isMuxPermission, err)
      if (isMuxPermission) {
        this.subscriptions.setMux(null)
      }
    }
    if (err instanceof AuthorizationError && this.authPendingTs) {
      this.dispatchStatus({
        type: 'authenticatorPending',
        server: (this.server ?? this.servers.getCurrentServer())?.toString() ?? '',
        pending: Date.now() - this.authPendingTs,
      })
    }
    this.dispatchStatus({ type: 'error', error: err })
    this.handleError(err)
  }

  private handleError(err: Error): void {
    if (err instanceof UserAuthenticationExpiredError || err instanceof AuthorizationError) {
      this.handleAuthError(err)
    }
    if (!(err instanceof PermissionViolationError)) {
      this.lastError = err
    }
  }

  private handleAuthError(err: Error): void {
    if (
      (this.lastError instanceof UserAuthenticationExpiredError ||
        this.lastError instanceof AuthorizationError) &&
      this.options.ignoreAuthErrorAbort === false
    ) {
      this.abortReconnect = true
    }
    if (this.connectError) {
      this.connectError(err)
    } else if (this.transport) {
      this.transport.stale = true
      this.transport.disconnect()
    }
  }

  private processPing(): void {
    this.transport.send(PONG_CMD)
  }

  private processPong(): void {
    const cb = this.pongs.shift()
    if (cb) {
      cb.resolve()
    }
  }

  private processInfo(info: ServerInfo, ignoreClusterUpdates: boolean): void {
    const firstInfo = !this.infoReceived
    this.info = info
    const updates = ignoreClusterUpdates
      ? undefined
      : this.servers.update(info, this.transport.isEncrypted())

    if (firstInfo) {
      if (typeof info.version === 'string' && info.version.length > 0) {
        this.features.update(parseSemVer(info.version))
      }
      this.infoReceived = true
      const ac = createAbortController()
      try {
        const auth =
          typeof this.options.authenticator === 'function'
            ? this.options.authenticator(info.nonce, ac.signal)
            : undefined
        if (isAsyncAuth(auth)) {
          let t: Transport | null = this.transport
          let i: ServerInfo | null = info
          ac.signal.addEventListener(
            'abort',
            () => {
              t = null
              i = null
            },
            { once: true }
          )
          const stale = () =>
            t === null ||
            this.transport !== t ||
            t.isClosed ||
            this._closing ||
            this.isClosed()
          this.authPendingTs = Date.now()
          this.authAbort = ac
          auth
            .then((a) => {
              if (!stale() && i) {
                this.authPendingTs = 0
                this.authAbort = undefined
                this.sendConnect(i, a)
              }
            })
            .catch((err) => {
              if (!stale()) {
                this.abortAuth()
                this.close(ensureError('authenticator', err)).catch(() => {})
              }
            })
        } else {
          this.sendConnect(info, auth)
        }
      } catch (err) {
        ac.abort()
        this.close(ensureError('authenticator', err)).catch(() => {})
      }
    }

    if (updates && (updates.added.length > 0 || updates.deleted.length > 0)) {
      const { added, deleted } = updates
      this.dispatchStatus({ type: 'update', added, deleted })
    }
    const ldm = info.ldm !== undefined ? info.ldm : false
    if (ldm) {
      this.dispatchStatus({
        type: 'ldm',
        server: (this.server ?? this.servers.getCurrentServer())?.toString() ?? '',
      })
    }
  }

  private sendConnect(info: ServerInfo, auth: Auth): void {
    const { version, lang } = this.transport
    const c = new Connect({ version, lang }, this.options, auth)
    if (info.headers) {
      c.headers = true
      c.no_responders = true
    }
    const cs = JSON.stringify(c)
    this.transport.send(encodeUtf8(`CONNECT ${cs}${CR_LF}`))
    this.transport.send(PING_CMD)
  }

  push(e: ParserEvent): void {
    switch (e.kind) {
      case Kind.MSG: {
        this.processMsg(e.msg, e.data)
        break
      }
      case Kind.OK:
        break
      case Kind.ERR:
        this.processError(e.data)
        break
      case Kind.PING:
        this.processPing()
        break
      case Kind.PONG:
        this.processPong()
        break
      case Kind.INFO: {
        const ignoreClusterUpdates =
          this.options.ignoreClusterUpdates === true ||
          (!this.infoReceived && this.transport.tlsUpgraded === true)
        try {
          const info = parseInfo(e.data, ignoreClusterUpdates)
          this.processInfo(info, ignoreClusterUpdates)
        } catch (err) {
          this.failConnection(err instanceof Error ? err : new ProtocolError(String(err)))
        }
        break
      }
    }
  }

  private failConnection(cause: Error): void {
    const err = new ProtocolError(`invalid server info: ${cause.message}`, { cause })
    this.lastError = err
    this.dispatchStatus({ type: 'error', error: err })
    if (this.connectError) {
      this.connectError(err)
    } else {
      this.transport.disconnect()
    }
  }

  sendCommand(cmd: string | Uint8Array, ...payloads: Uint8Array[]): void {
    const len = this.outbound.length()
    const buf = typeof cmd === 'string' ? encodeUtf8(cmd) : cmd
    this.outbound.fill(buf, ...payloads)
    if (len === 0) {
      scheduleMicrotask(() => {
        this.flushPending()
      })
    } else if (this.outbound.size() >= this.pendingLimit) {
      this.flushPending()
    }
  }

  publish(subject: string, payload: Payload = Empty, options?: PublishOptions): void {
    let data: Uint8Array
    if (isUint8Array(payload)) {
      data =
        payload.constructor === Uint8Array
          ? payload
          : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    } else if (typeof payload === 'string') {
      data = encodeUtf8(payload)
    } else {
      throw new TypeError('payload types can be strings or Uint8Array')
    }

    let len = data.length
    const reply = options?.reply || ''
    const hdrs = traceHeaders(options)
    let encodedHdrs: Uint8Array = Empty
    let hlen = 0
    if (hdrs) {
      if (this.info && !this.info.headers) {
        throw InvalidArgumentError.format('headers', 'are not available on this server')
      }
      if (hdrs instanceof MsgHdrsImpl) {
        encodedHdrs = hdrs.encode()
      } else {
        const mh = new MsgHdrsImpl(hdrs.code, hdrs.description)
        for (const [k, vals] of hdrs) {
          for (const v of vals) {
            mh.append(k, v)
          }
        }
        encodedHdrs = mh.encode()
      }
      hlen = encodedHdrs.length
      len = data.length + hlen
    }

    if (this.info && this.info.max_payload > 0 && len > this.info.max_payload) {
      throw InvalidArgumentError.format('payload', 'max_payload size exceeded')
    }

    this.outBytes += len
    this.outMsgs++

    if (hdrs && hlen > 0) {
      const proto = reply
        ? `HPUB ${subject} ${reply} ${hlen} ${len}\r\n`
        : `HPUB ${subject} ${hlen} ${len}\r\n`
      this.sendCommand(proto, encodedHdrs, data, CRLF)
    } else {
      const proto = reply ? `PUB ${subject} ${reply} ${len}\r\n` : `PUB ${subject} ${len}\r\n`
      this.sendCommand(proto, data, CRLF)
    }
  }

  request(r: Request): Request {
    this.initMux()
    this.muxSubscriptions.add(r)
    return r
  }

  pubRequest(
    subject: string,
    data: Payload,
    opts: { timeout: number; headers?: MsgHdrs } & TraceOptions
  ): Promise<Msg> {
    if (this._closed || this._closing) {
      return Promise.reject(new ClosedConnectionError())
    }
    if (this._draining) {
      return Promise.reject(new DrainingConnectionError())
    }
    const trace = !(this.options?.noAsyncTraces || false)
    const r = new RequestOne(
      this.muxSubscriptions,
      subject,
      { timeout: opts.timeout },
      trace
    )
    this.request(r)
    try {
      this.publish(subject, data, {
        reply: `${this.muxSubscriptions.baseInbox}${r.token}`,
        headers: opts.headers,
        traceDestination: opts.traceDestination,
        traceOnly: opts.traceOnly,
      })
    } catch (err) {
      r.cancel(err instanceof Error ? err : new RequestError(String(err)))
    }
    const p = Promise.race([r.timer, r.deferred])
    p.catch(() => {
      r.cleanup()
    })
    return p
  }

  subscribe(s: SubscriptionImpl): SubscriptionImpl {
    this.subscriptions.add(s)
    this._subunsub(s)
    return s
  }

  private sendControlCommand(cmd: string): void {
    const buf = encodeUtf8(cmd)
    this.controlFrames.add(buf)
    this.sendCommand(buf)
  }

  private _sub(s: SubscriptionImpl): void {
    if (!this.connected || !this.infoReceived) {
      return
    }
    if (s.queue) {
      this.sendControlCommand(`SUB ${s.subject} ${s.queue} ${s.sid}\r\n`)
    } else {
      this.sendControlCommand(`SUB ${s.subject} ${s.sid}\r\n`)
    }
  }

  private _subunsub(s: SubscriptionImpl): SubscriptionImpl {
    this._sub(s)
    if (s.max) {
      this.unsubscribe(s, s.max)
    }
    return s
  }

  unsubscribe(s: SubscriptionImpl, max?: number): void {
    this.unsub(s, max)
    if (s.max === undefined || s.received >= s.max) {
      this.subscriptions.cancel(s)
    }
  }

  unsub(s: SubscriptionImpl, max?: number): void {
    if (!s || this.isClosed() || this._closing) {
      return
    }
    if (this.subscriptions.get(s.sid) !== s) {
      return
    }
    if (max === undefined && s.draining) {
      return
    }
    if (this.connected && this.infoReceived) {
      if (max !== undefined) {
        const wireMax = max - s.receivedAtReconnect
        if (wireMax > 0) {
          this.sendControlCommand(`UNSUB ${s.sid} ${wireMax}\r\n`)
        } else {
          this.sendControlCommand(`UNSUB ${s.sid}\r\n`)
        }
      } else {
        this.sendControlCommand(`UNSUB ${s.sid}\r\n`)
      }
    }
    s.max = max
  }

  resub(s: SubscriptionImpl, subject: string): void {
    if (!s || this.isClosed()) {
      return
    }
    const max = s.max
    this.unsub(s)
    s.max = max
    s.subject = subject
    s.receivedAtReconnect = s.received
    this.subscriptions.resub(s)
    this._sub(s)
    if (s.max !== undefined) {
      const remaining = s.max - s.received
      if (remaining > 0) {
        if (this.connected && this.infoReceived) {
          this.sendControlCommand(`UNSUB ${s.sid} ${remaining}\r\n`)
        }
      } else {
        this.subscriptions.cancel(s)
      }
    }
  }

  flush(p?: Deferred<void>): Promise<void> {
    if (!p) {
      p = deferred<void>()
    }
    this.pongs.push(p)
    this.outbound.fill(PING_CMD)
    this.flushPending()
    return p
  }

  private sendSubscriptions(): void {
    const cmds: string[] = []
    this.subscriptions.all().forEach((s) => {
      s.receivedAtReconnect = s.received
      if (s.queue) {
        cmds.push(`SUB ${s.subject} ${s.queue} ${s.sid}${CR_LF}`)
      } else {
        cmds.push(`SUB ${s.subject} ${s.sid}${CR_LF}`)
      }
      if (s.max !== undefined) {
        const remaining = s.max - s.received
        if (remaining > 0) {
          cmds.push(`UNSUB ${s.sid} ${remaining}${CR_LF}`)
        }
      }
    })
    if (cmds.length) {
      this.transport.send(encodeUtf8(cmds.join('')))
    }
  }

  async close(err?: Error): Promise<void> {
    if (this._closed || this._closing) {
      await this.closed
      return
    }
    this._closing = true
    this.abortAuth()
    try {
      this.whyClosed = new Error('close trace').stack || ''
      this.heartbeats.cancel()
      if (this.connectError) {
        this.connectError(err)
        this.connectError = undefined
      }
      this.muxSubscriptions.close()
      this.subscriptions.close()
      const proms: Array<Promise<void | Error>> = []
      for (let i = 0; i < this.listeners.length; i++) {
        const qi = this.listeners[i]
        if (qi) {
          qi.push({ type: 'close' })
          qi.stop()
          proms.push(qi.iterClosed)
        }
      }
      if (proms.length) {
        await Promise.all(proms)
      }
      this.flushPending()
      this._closed = true
      await this.closeTransport(err)
    } finally {
      this._closed = true
      this.outbound.reset()
      this.controlFrames.clear()
      // 修正官方在 close() 时未 reject 残留 pongs 的缺陷：
      // 避免在途 flush() 或关闭/断线瞬间触发的 sub.drain()/nc.drain() 永久挂起。
      if (this.pongs.length > 0) {
        const pongs = this.pongs
        this.pongs = []
        let pongErr = err
        if (!pongErr) {
          pongErr = new ClosedConnectionError()
          pongErr.stack = ''
        }
        pongs.forEach((p) => {
          p.reject(pongErr)
        })
      }
      this.raceTimer?.cancel()
      this.dialDelay?.cancel()
      this.closed.resolve(err)
    }
  }

  private async closeTransport(err?: Error): Promise<void> {
    const t = this.transport
    if (!t) {
      return
    }
    const wait = delay(this.closeTimeout)
    let closed: boolean
    try {
      closed = await Promise.race([
        t.close(err).then(() => true),
        wait.then(() => false),
      ])
    } finally {
      wait.cancel()
    }
    if (!closed) {
      t.stale = true
      await t.close(err)
    }
  }

  isClosed(): boolean {
    return this._closed
  }

  isDraining(): boolean {
    return this._draining
  }

  async drain(): Promise<void> {
    this._draining = true
    // 修正官方在断线重连态调用 nc.drain() 可能永久挂起的缺陷：
    // 当前无活跃传输层可完成 UNSUB+PING/PONG 往返时，直接进入 close() 完成收口并保留已入队列消息消费。
    if (!this.connected || !this.transport || this.transport.isClosed) {
      this.noMorePublishing = true
      return this.close()
    }
    const subs = this.subscriptions.all()
    const promises: Array<Promise<void>> = []
    subs.forEach((sub) => {
      promises.push(sub.drain())
    })
    try {
      await Promise.allSettled(promises)
    } catch {
      // 忽略子订阅排空异常，继续排空并关闭连接
    } finally {
      this.noMorePublishing = true
      if (this.connected && this.transport && !this.transport.isClosed) {
        await this.flush().catch(() => {})
      }
    }
    return this.close()
  }

  flushPending(): void {
    if (!this.infoReceived || !this.connected || !this.transport || this.transport.isClosed) {
      return
    }
    if (this.outbound.size()) {
      const d = this.outbound.drain()
      this.controlFrames.clear()
      this.transport.send(d)
    }
  }

  initMux(): void {
    const mux = this.subscriptions.getMux()
    if (!mux) {
      const inbox = this.muxSubscriptions.init(this.options.inboxPrefix)
      const sub = new SubscriptionImpl(this, `${inbox}*`)
      sub.noIterator = true
      sub.callback = this.muxSubscriptions.dispatcher()
      this.subscriptions.setMux(sub)
      this.subscribe(sub)
    }
  }

  selectServer(): ServerImpl | undefined {
    const server = this.servers.selectServer()
    if (server === undefined) {
      return undefined
    }
    this.server = server
    return this.server
  }

  getServer(): ServerImpl | undefined {
    return this.server
  }
}
