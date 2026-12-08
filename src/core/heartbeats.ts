import type { Deferred, Status } from './types'
import { deferred } from './util'

export interface HeartbeatHandler {
  dispatchStatus(status: Status): void
  flush(p?: Deferred<void>): Promise<void>
  disconnect(): void
}

/**
 * 标准 NATS 心跳保活监控器，1:1 对齐 @nats-io/nats-core 3.5.0 Heartbeat。
 */
export class Heartbeat {
  private readonly ph: HeartbeatHandler
  private readonly interval: number
  private readonly maxOut: number
  private timer: ReturnType<typeof setTimeout> | undefined
  private pendings: Array<Deferred<void>> = []

  constructor(ph: HeartbeatHandler, interval: number, maxOut: number) {
    this.ph = ph
    this.interval = interval
    this.maxOut = maxOut
  }

  start(): void {
    this.cancel()
    if (this.interval <= 0) return
    this._schedule()
  }

  cancel(stale?: boolean): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this._reset()
    if (stale) {
      this.ph.disconnect()
    }
  }

  private _schedule(): void {
    this.timer = setTimeout(() => {
      this.ph.dispatchStatus({
        type: 'ping',
        pendingPings: this.pendings.length + 1,
      })
      if (this.pendings.length === this.maxOut) {
        this.cancel(true)
        return
      }
      const ping = deferred<void>()
      this.ph
        .flush(ping)
        .then(() => {
          this._reset()
        })
        .catch(() => {
          this.cancel()
        })
      this.pendings.push(ping)
      this._schedule()
    }, this.interval)
  }

  private _reset(): void {
    this.pendings = this.pendings.filter((p) => {
      p.resolve()
      return false
    })
  }
}
