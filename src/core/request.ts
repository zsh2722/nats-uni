import { ensureError, NoRespondersError, RequestError, TimeoutError } from './errors'
import type { MuxSubscription } from './muxsubscription'
import type {
  Msg,
  Request,
  RequestManyOptions,
  RequestOptions,
  SentinelFn,
  Timeout,
} from './types'
import { deferred, randomToken, timeout } from './util'

export class BaseRequest implements Request {
  token: string
  received: number
  ctx: RequestError | undefined
  requestSubject: string
  mux: MuxSubscription

  constructor(mux: MuxSubscription, requestSubject: string, asyncTraces = true) {
    this.mux = mux
    this.requestSubject = requestSubject
    this.received = 0
    this.token = randomToken()
    if (asyncTraces) {
      this.ctx = new RequestError()
    }
  }

  resolver(_err: Error | null, _msg: Msg): void {}
  cancel(_err?: Error): void {}
}

function stallTimeout(opts: Partial<RequestManyOptions>): number {
  if (typeof opts.stall === 'number' && opts.stall > 0) {
    return opts.stall
  }
  return opts.strategy === 'stall' ? 300 : 0
}

function guard(fns: SentinelFn[]): SentinelFn {
  return (msg: Msg) => {
    for (const fn of fns) {
      let r: boolean | Error
      try {
        r = fn(msg)
      } catch (err) {
        return ensureError('request many strategy', err)
      }
      if (r === false || r instanceof Error) {
        return r
      }
    }
    return true
  }
}

function requestManyStrategy(opts: Partial<RequestManyOptions>): SentinelFn {
  const strategy = opts.strategy
  if (typeof strategy === 'function') {
    return guard([strategy])
  }
  if (Array.isArray(strategy)) {
    return guard(strategy)
  }
  switch (strategy) {
    case 'count': {
      let max = typeof opts.maxMessages === 'number' && opts.maxMessages > 0 ? opts.maxMessages : -1
      return () => {
        max--
        return max !== 0
      }
    }
    case 'sentinel':
      return (msg: Msg) => msg.data.length > 0
    default:
      return () => true
  }
}

interface Ender {
  start(end: (err?: Error) => void): void
  msg(m: Msg): boolean | Error
  stop(): void
}

class TimerEnder implements Ender {
  private readonly ms: number
  private readonly mode: 'max' | 'first' | 'stall'
  private readonly errFactory?: () => Error
  private timer: ReturnType<typeof setTimeout> | undefined
  private endFn?: (err?: Error) => void

  constructor(ms: number, mode: 'max' | 'first' | 'stall', errFactory?: () => Error) {
    this.ms = ms
    this.mode = mode
    this.errFactory = errFactory
  }

  start(end: (err?: Error) => void): void {
    this.endFn = end
    if (this.mode !== 'stall') {
      this.arm()
    }
  }

  msg(): boolean {
    if (this.mode === 'first') {
      this.stop()
    } else if (this.mode === 'stall') {
      this.arm()
    }
    return true
  }

  private arm(): void {
    this.stop()
    this.timer = setTimeout(() => {
      this.endFn?.(this.errFactory?.())
    }, this.ms)
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}

class CheckEnder implements Ender {
  private readonly fn: SentinelFn

  constructor(fn: SentinelFn) {
    this.fn = fn
  }

  start(): void {}

  msg(m: Msg): boolean | Error {
    return this.fn(m)
  }

  stop(): void {}
}

export class RequestManyEnd {
  private readonly enders: Ender[] = []
  private done = false
  private readonly onEnd: (err?: Error) => void

  constructor(
    opts: Partial<RequestManyOptions>,
    onEnd: (err?: Error) => void,
    asyncTraces = true
  ) {
    this.onEnd = onEnd
    const maxWait = opts.maxWait ?? 1000
    if (Number.isFinite(maxWait)) {
      this.enders.push(new TimerEnder(maxWait, 'max'))
    }
    if (typeof opts.timeout === 'number' && opts.timeout > 0) {
      const err = asyncTraces ? new TimeoutError() : undefined
      this.enders.push(new TimerEnder(opts.timeout, 'first', () => err || new TimeoutError()))
    }
    const stall = stallTimeout(opts)
    if (stall && stall < maxWait) {
      this.enders.push(new TimerEnder(stall, 'stall'))
    }
    this.enders.push(new CheckEnder(requestManyStrategy(opts)))
  }

  start(): void {
    for (const e of this.enders) {
      e.start((err) => this.end(err))
    }
  }

  msg(m: Msg): void {
    for (const e of this.enders) {
      if (this.done) {
        return
      }
      const r = e.msg(m)
      if (r !== true) {
        this.end(r === false ? undefined : r)
        return
      }
    }
  }

  end(err?: Error): void {
    if (this.done) {
      return
    }
    this.stop()
    this.onEnd(err)
  }

  stop(): void {
    this.done = true
    for (const e of this.enders) {
      e.stop()
    }
  }
}

export type RequestManyCallback = (err: Error | null, msg: Msg | null) => void

export class RequestMany extends BaseRequest {
  private readonly callback: RequestManyCallback
  private readonly done = deferred<void>()
  private readonly end: RequestManyEnd
  private readonly noResponders?: NoRespondersError

  constructor(
    mux: MuxSubscription,
    requestSubject: string,
    opts: Partial<RequestManyOptions> & { callback: RequestManyCallback },
    asyncTraces = true
  ) {
    super(mux, requestSubject, asyncTraces)
    if (this.ctx) {
      this.noResponders = new NoRespondersError(requestSubject)
    }
    if (typeof opts.callback !== 'function') {
      throw new TypeError('callback must be a function')
    }
    this.callback = opts.callback
    this.done.then(() => {
      this.callback(null, null)
    })
    this.end = new RequestManyEnd(
      opts,
      (err) => {
        this.cancel(err)
      },
      asyncTraces
    )
    this.end.start()
  }

  override cancel(err?: Error): void {
    if (err) {
      this.callback(err, null)
    }
    this.end.stop()
    this.mux.cancel(this)
    this.done.resolve()
  }

  override resolver(err: Error | null, msg: Msg): void {
    if (err) {
      if (err instanceof NoRespondersError && this.noResponders) {
        err = this.noResponders
      }
      this.cancel(err)
    } else {
      this.callback(null, msg)
      this.end.msg(msg)
    }
  }
}

export class RequestOne extends BaseRequest {
  readonly deferred = deferred<Msg>()
  readonly timer: Timeout<Msg>

  constructor(
    mux: MuxSubscription,
    requestSubject: string,
    opts: Partial<RequestOptions> = { timeout: 1000 },
    asyncTraces = true
  ) {
    super(mux, requestSubject, asyncTraces)
    this.timer = timeout<Msg>(opts.timeout ?? 1000, asyncTraces)
  }

  override resolver(err: Error | null, msg: Msg): void {
    this.timer.cancel()
    if (err) {
      if (!(err instanceof TimeoutError)) {
        if (this.ctx) {
          this.ctx.message = err.message
          this.ctx.cause = err
          err = this.ctx
        } else {
          err = new RequestError(err.message, { cause: err })
        }
      }
      this.deferred.reject(err)
    } else {
      this.deferred.resolve(msg)
    }
    this.cleanup()
  }

  cleanup(): void {
    this.timer.cancel()
    this.mux.cancel(this)
  }

  override cancel(err?: Error): void {
    this.cleanup()
    this.deferred.reject(err ? err : new RequestError('cancelled'))
  }
}
