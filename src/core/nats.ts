import {
  ClosedConnectionError,
  DrainingConnectionError,
  InvalidArgumentError,
  InvalidSubjectError,
  NoRespondersError,
  RequestError,
  TimeoutError,
} from './errors'
import { parseOptions } from './options'
import { ProtocolHandler, SubscriptionImpl } from './protocol'
import { QueuedIteratorImpl } from './queued_iterator'
import { RequestMany, type RequestManyCallback, RequestManyEnd, RequestOne } from './request'
import { Empty, getAsyncDisposeSymbol } from './runtime'
import { type Features, parseSemVer } from './semver'
import type { TransportFactory } from './transport'
import { applyWssOnly } from './url'
import type {
  ConnectionClosedListener,
  Context,
  Msg,
  NatsConnection,
  Payload,
  PublishOptions,
  RequestManyOptions,
  RequestOptions,
  SemVer,
  Server,
  ServerInfo,
  Stats,
  Status,
  Subscription,
  SubscriptionOptions,
  UniNatsConnectionOptions,
} from './types'
import { createInbox, deferred } from './util'

const whitespaceRegex = /[ \n\r\t]/

class CloseListeners {
  private listeners: ConnectionClosedListener[] = []

  constructor(closed: Promise<void | Error>) {
    closed.then((err) => {
      this.notify(err)
    })
  }

  add(listener: ConnectionClosedListener): void {
    this.listeners.push(listener)
  }

  remove(listener: ConnectionClosedListener): void {
    this.listeners = this.listeners.filter((l) => l !== listener)
  }

  notify(err: void | Error): void {
    this.listeners.forEach((l) => {
      if (typeof l.connectionClosedCallback === 'function') {
        try {
          l.connectionClosedCallback(err)
        } catch {
          // 忽略关闭监听内部异常
        }
      }
    })
    this.listeners = []
  }
}

/**
 * 标准 NATS 客户端连接对象，1:1 对齐 @nats-io/nats-core 3.5.0 NatsConnectionImpl。
 */
export class NatsConnectionImpl implements NatsConnection {
  options: ReturnType<typeof parseOptions>
  protocol!: ProtocolHandler
  private closeListeners: CloseListeners | undefined

  private constructor(opts: UniNatsConnectionOptions, defaultPort?: number) {
    this.options = parseOptions(opts, defaultPort, false)
  }

  static connect(
    opts: UniNatsConnectionOptions = {},
    transportFactory: TransportFactory = {}
  ): Promise<NatsConnection> {
    return new Promise((resolve, reject) => {
      let nc: NatsConnectionImpl
      try {
        nc = new NatsConnectionImpl(opts, transportFactory.defaultPort)
      } catch (err) {
        reject(err)
        return
      }
      ProtocolHandler.connect(nc.options, nc, transportFactory)
        .then((ph) => {
          nc.protocol = ph
          resolve(nc)
        })
        .catch((err) => {
          reject(err)
        })
    })
  }

  closed(): Promise<void | Error> {
    return this.protocol.closed
  }

  async close(): Promise<void> {
    await this.protocol.close()
  }

  _check(subject: string, sub: boolean, pub: boolean): void {
    if (this.isClosed()) {
      throw new ClosedConnectionError()
    }
    if (sub && this.isDraining()) {
      throw new DrainingConnectionError()
    }
    if (pub && this.protocol.noMorePublishing) {
      throw new DrainingConnectionError()
    }
    subject = subject || ''
    if (subject.length === 0 || whitespaceRegex.test(subject)) {
      throw new InvalidSubjectError(subject)
    }
  }

  publish(subject: string, data: Payload = Empty, options?: PublishOptions): void {
    this._check(subject, false, true)
    if (options?.reply) {
      this._check(options.reply, false, true)
    }
    this.protocol.publish(subject, data, options)
  }

  publishMessage(msg: Msg): void {
    this.publish(msg.subject, msg.data, {
      reply: msg.reply,
      headers: msg.headers,
    })
  }

  respondMessage(msg: Msg): boolean {
    if (msg.reply) {
      this.publish(msg.reply, msg.data, {
        reply: msg.reply,
        headers: msg.headers,
      })
      return true
    }
    return false
  }

  subscribe(subject: string, opts: SubscriptionOptions = {}): Subscription {
    this._check(subject, true, false)
    const sub = new SubscriptionImpl(this.protocol, subject, opts)
    if (typeof opts.callback !== 'function' && typeof opts.slow === 'number') {
      sub.setSlowNotificationFn(opts.slow, (pending) => {
        this.protocol.dispatchStatus({
          type: 'slowConsumer',
          sub,
          pending,
        })
      })
    }
    this.protocol.subscribe(sub)
    return sub
  }

  _resub(s: Subscription, subject: string, max?: number): void {
    this._check(subject, true, false)
    const si = s as SubscriptionImpl
    si.max = max
    if (max) {
      si.max = max + si.received
    }
    this.protocol.resub(si, subject)
  }

  requestMany(
    subject: string,
    data: Payload = Empty,
    opts: Partial<RequestManyOptions> = { maxWait: 1000, maxMessages: -1 }
  ): Promise<AsyncIterable<Msg>> {
    const asyncTraces = !(this.protocol.options.noAsyncTraces || false)
    try {
      this._check(subject, true, true)
    } catch (err) {
      return Promise.reject(err)
    }

    const rmoOpts: Partial<RequestManyOptions> = {
      ...opts,
      strategy: opts.strategy || 'timer',
      maxWait: opts.maxWait ?? 1000,
    }
    if ((rmoOpts.maxWait ?? 0) < 1) {
      return Promise.reject(InvalidArgumentError.format('timeout', 'must be greater than 0'))
    }
    const inRange = (v: number) => v >= 1 && v < (rmoOpts.maxWait ?? 1000)
    if (rmoOpts.timeout !== undefined && !inRange(rmoOpts.timeout)) {
      return Promise.reject(
        InvalidArgumentError.format('timeout', 'must be at least 1 and less than maxWait')
      )
    }

    const qi = new QueuedIteratorImpl<Msg>()
    function stop(err?: Error): void {
      qi.push(() => {
        qi.stop(err)
      })
    }

    const callback: RequestManyCallback = (err, msg) => {
      if (err || msg === null) {
        stop(err === null ? undefined : err)
      } else {
        qi.push(msg)
      }
    }

    if (rmoOpts.noMux) {
      const noResponders = asyncTraces ? new NoRespondersError(subject) : null
      const subHolder: { sub?: SubscriptionImpl } = {}
      let cancelled = false
      const cancel = (err?: Error) => {
        if (cancelled) {
          return
        }
        cancelled = true
        end.stop()
        subHolder.sub?.unsubscribe()
        stop(err)
      }
      const end = new RequestManyEnd(
        rmoOpts,
        (err) => {
          cancel(err)
        },
        asyncTraces
      )

      const sub = this.subscribe(createInbox(this.options.inboxPrefix), {
        callback: (err, msg) => {
          if (msg?.data?.length === 0 && msg?.headers?.code === 503) {
            err = noResponders || new NoRespondersError(subject)
          }
          if (err) {
            cancel(err)
            return
          }
          callback(null, msg)
          end.msg(msg)
        },
      }) as SubscriptionImpl
      subHolder.sub = sub
      sub.requestSubject = subject

      sub.closed
        .then((err) => {
          if (cancelled) {
            return
          }
          end.stop()
          if (!err && (this.protocol._closing || this.protocol.isClosed())) {
            err = new RequestError('connection closed')
          }
          cancel(err || undefined)
        })
        .catch((err) => {
          if (cancelled) {
            return
          }
          end.stop()
          cancelled = true
          qi.stop(err instanceof Error ? err : new RequestError(String(err)))
        })

      qi.iterClosed
        .then(() => {
          end.stop()
          sub.unsubscribe()
        })
        .catch(() => {
          end.stop()
          sub.unsubscribe()
        })

      const { headers, traceDestination, traceOnly } = rmoOpts
      try {
        this.publish(subject, data, {
          reply: sub.getSubject(),
          headers,
          traceDestination,
          traceOnly,
        })
      } catch (err) {
        end.stop()
        sub.unsubscribe()
        return Promise.reject(err)
      }
      end.start()
    } else {
      const r = new RequestMany(
        this.protocol.muxSubscriptions,
        subject,
        { ...rmoOpts, callback },
        asyncTraces
      )
      qi.iterClosed
        .then(() => {
          r.cancel()
        })
        .catch((err) => {
          r.cancel(err instanceof Error ? err : undefined)
        })
      this.protocol.request(r)
      const { headers, traceDestination, traceOnly } = rmoOpts
      try {
        this.publish(subject, data, {
          reply: `${this.protocol.muxSubscriptions.baseInbox}${r.token}`,
          headers,
          traceDestination,
          traceOnly,
        })
      } catch (err) {
        r.cancel()
        return Promise.reject(err)
      }
    }

    return Promise.resolve(qi)
  }

  request(
    subject: string,
    data: Payload = Empty,
    opts: Partial<RequestOptions> = { timeout: 1000, noMux: false }
  ): Promise<Msg> {
    try {
      this._check(subject, true, true)
    } catch (err) {
      return Promise.reject(err)
    }

    const asyncTraces = !(this.protocol.options.noAsyncTraces || false)
    const timeoutMs = opts.timeout ?? 1000
    if (timeoutMs < 1) {
      return Promise.reject(InvalidArgumentError.format('timeout', 'must be greater than 0'))
    }
    if (!opts.noMux && opts.reply) {
      return Promise.reject(
        InvalidArgumentError.format(['reply', 'noMux'], 'are mutually exclusive')
      )
    }

    if (opts.noMux) {
      const inbox = opts.reply ? opts.reply : createInbox(this.options.inboxPrefix)
      const d = deferred<Msg>()
      const errCtx = asyncTraces ? new RequestError('') : null
      const wrapRequestErr = (err: Error): Error => {
        if (err instanceof TimeoutError) {
          return err
        }
        if (errCtx) {
          errCtx.message = err.message
          errCtx.cause = err
          return errCtx
        }
        return new RequestError(err.message, { cause: err })
      }
      let settled = false
      const sub = this.subscribe(inbox, {
        max: 1,
        timeout: timeoutMs,
        callback: (err, msg) => {
          if (settled) {
            return
          }
          if (msg && msg.data?.length === 0 && msg.headers?.code === 503) {
            err = new NoRespondersError(subject)
          }
          settled = true
          if (err) {
            d.reject(wrapRequestErr(err))
            sub.unsubscribe()
          } else {
            d.resolve(msg)
          }
        },
      }) as SubscriptionImpl
      sub.requestSubject = subject
      sub.closed
        .then((err) => {
          if (settled) {
            return
          }
          settled = true
          const closeErr = err instanceof Error ? err : new RequestError('connection closed')
          d.reject(wrapRequestErr(closeErr))
        })
        .catch((err) => {
          if (settled) {
            return
          }
          settled = true
          d.reject(wrapRequestErr(err instanceof Error ? err : new RequestError(String(err))))
        })
      try {
        this.publish(subject, data, {
          reply: inbox,
          headers: opts.headers,
          traceDestination: opts.traceDestination,
          traceOnly: opts.traceOnly,
        })
      } catch (err) {
        settled = true
        sub.unsubscribe()
        return Promise.reject(err)
      }
      return d
    }

    const r = new RequestOne(
      this.protocol.muxSubscriptions,
      subject,
      { timeout: timeoutMs },
      asyncTraces
    )
    this.protocol.request(r)
    try {
      this.publish(subject, data, {
        reply: `${this.protocol.muxSubscriptions.baseInbox}${r.token}`,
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

  flush(): Promise<void> {
    if (this.isClosed()) {
      return Promise.reject(new ClosedConnectionError())
    }
    return this.protocol.flush()
  }

  drain(): Promise<void> {
    if (this.isClosed()) {
      return Promise.reject(new ClosedConnectionError())
    }
    if (this.isDraining()) {
      return Promise.reject(new DrainingConnectionError())
    }
    return this.protocol.drain()
  }

  isClosed(): boolean {
    return this.protocol.isClosed()
  }

  isDraining(): boolean {
    return this.protocol.isDraining()
  }

  getServer(): string {
    const srv = this.protocol.getServer()
    return srv ? srv.listen : ''
  }

  setServers(servers: string[]): void {
    const { wssOnly } = this.options
    const current = this.protocol.server
    this.protocol.servers.setServers(
      applyWssOnly(servers, wssOnly, this.protocol.transportFactory?.urlParseFn)
    )
    if (
      this.protocol.connected &&
      current &&
      !this.protocol.servers.getServers().includes(current)
    ) {
      this.reconnect().catch(() => {
        // 已关闭或正在排空时不切换
      })
    }
  }

  getServers(): ReadonlyArray<Server> {
    return this.protocol.servers.snapshot()
  }

  status(): AsyncIterable<Status> {
    const iter = new QueuedIteratorImpl<Status>()
    if (this.isClosed()) {
      iter.stop()
      return iter
    }
    iter.iterClosed.then(() => {
      const idx = this.protocol.listeners.indexOf(iter)
      if (idx > -1) {
        this.protocol.listeners.splice(idx, 1)
      }
    })
    this.protocol.listeners.push(iter)
    return iter
  }

  get info(): ServerInfo | undefined {
    return this.protocol.isClosed() ? undefined : this.protocol.info
  }

  async context(): Promise<Context> {
    const r = await this.request('$SYS.REQ.USER.INFO')
    return r.json<Context>((key, value) => {
      if (key === 'time') {
        return new Date(Date.parse(value as string))
      }
      return value
    })
  }

  stats(): Stats {
    return {
      inBytes: this.protocol.inBytes,
      outBytes: this.protocol.outBytes,
      inMsgs: this.protocol.inMsgs,
      outMsgs: this.protocol.outMsgs,
    }
  }

  getServerVersion(): SemVer | undefined {
    const info = this.info
    return info ? parseSemVer(info.version) : undefined
  }

  async rtt(): Promise<number> {
    if (this.isClosed()) {
      throw new ClosedConnectionError()
    }
    if (!this.protocol.connected) {
      throw new RequestError('connection disconnected')
    }
    const start = Date.now()
    await this.flush()
    return Date.now() - start
  }

  get features(): Features {
    return this.protocol.features
  }

  reconnect(): Promise<void> {
    if (this.isClosed()) {
      return Promise.reject(new ClosedConnectionError())
    }
    if (this.isDraining()) {
      return Promise.reject(new DrainingConnectionError())
    }
    return this.protocol.reconnect()
  }

  addCloseListener(listener: ConnectionClosedListener): void {
    if (this.closeListeners === undefined) {
      this.closeListeners = new CloseListeners(this.closed())
    }
    this.closeListeners.add(listener)
  }

  removeCloseListener(listener: ConnectionClosedListener): void {
    if (this.closeListeners) {
      this.closeListeners.remove(listener)
    }
  }
}

const asyncDisposeSym = getAsyncDisposeSymbol()
if (asyncDisposeSym) {
  Object.defineProperty(NatsConnectionImpl.prototype, asyncDisposeSym, {
    value: async function (this: NatsConnectionImpl): Promise<void> {
      if (this.isClosed()) {
        return
      }
      if (this.isDraining()) {
        await this.closed()
        return
      }
      await this.drain()
    },
    enumerable: false,
    configurable: true,
    writable: true,
  })
}
