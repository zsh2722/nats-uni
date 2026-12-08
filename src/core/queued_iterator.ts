import { InvalidOperationError } from './errors'
import type { CallbackFn, Deferred, Dispatcher, QueuedIterator } from './types'
import { deferred } from './util'

/**
 * 标准异步消息/状态队列，1:1 对齐 @nats-io/nats-core 3.5.0 QueuedIteratorImpl。
 */
export class QueuedIteratorImpl<T> implements QueuedIterator<T>, Dispatcher<T> {
  inflight = 0
  processed = 0
  received = 0
  noIterator = false
  iterClosed: Deferred<void | Error>
  done = false
  signal: Deferred<void>
  yields: Array<T | CallbackFn> = []
  filtered = 0
  pendingFiltered = 0
  err: Error | undefined
  time = 0
  profile = false
  yielding = false
  didBreak = false

  constructor() {
    this.signal = deferred<void>()
    this.iterClosed = deferred<void | Error>()
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this.iterate()
  }

  push(v: T | CallbackFn): void {
    if (this.done) {
      return
    }
    if (this.didBreak) {
      if (typeof v === 'function') {
        const cb = v as CallbackFn
        try {
          cb()
        } catch {
          // 忽略已 break 后收尾回调抛出的异常
        }
      }
      return
    }
    if (typeof v === 'function') {
      this.pendingFiltered++
    }
    this.yields.push(v)
    this.signal.resolve()
  }

  async *iterate(): AsyncIterableIterator<T> {
    if (this.noIterator) {
      throw new InvalidOperationError('iterator cannot be used when a callback is registered')
    }
    if (this.yielding) {
      throw new InvalidOperationError('iterator is already yielding')
    }
    this.yielding = true
    try {
      while (true) {
        if (this.yields.length === 0) {
          await this.signal
        }
        if (this.err) {
          throw this.err
        }
        const yields = this.yields
        this.inflight = yields.length
        this.yields = []
        for (let i = 0; i < yields.length; i++) {
          const item = yields[i]!
          if (typeof item === 'function') {
            this.pendingFiltered--
            this.inflight--
            const fn = item as CallbackFn
            fn()
            if (this.err) {
              throw this.err
            }
            continue
          }
          this.processed++
          this.inflight--
          const start = this.profile ? Date.now() : 0
          yield item
          this.time = this.profile ? Date.now() - start : 0
        }
        if (this.done && this.yields.length === 0) {
          break
        } else if (this.yields.length === 0) {
          yields.length = 0
          this.yields = yields
          this.signal = deferred<void>()
        }
      }
    } finally {
      this.didBreak = true
      this.stop()
    }
  }

  stop(err?: Error): void {
    if (this.done) {
      return
    }
    this.err = err
    this.done = true
    this.signal.resolve()
    this.iterClosed.resolve(err)
  }

  getProcessed(): number {
    return this.noIterator ? this.received : this.processed
  }

  getPending(): number {
    return this.yields.length + this.inflight - this.pendingFiltered
  }

  getReceived(): number {
    return this.received - this.filtered
  }
}
