import { NoRespondersError, type PermissionViolationError, RequestError } from './errors'
import type { Msg, MsgCallback, Request } from './types'
import { createInbox } from './util'

/**
 * 共享请求-响应多路复用注册表，1:1 对齐 @nats-io/nats-core 3.5.0 MuxSubscription。
 */
export class MuxSubscription {
  baseInbox = ''
  private readonly reqs = new Map<string, Request>()

  size(): number {
    return this.reqs.size
  }

  init(prefix?: string): string {
    this.baseInbox = `${createInbox(prefix)}.`
    return this.baseInbox
  }

  add(r: Request): void {
    if (!Number.isNaN(r.received)) {
      r.received = 0
    }
    this.reqs.set(r.token, r)
  }

  get(token: string): Request | undefined {
    return this.reqs.get(token)
  }

  cancel(r: Request): void {
    this.reqs.delete(r.token)
  }

  getToken(m: Msg): string | null {
    const s = m.subject || ''
    if (this.baseInbox && s.indexOf(this.baseInbox) === 0) {
      return s.substring(this.baseInbox.length)
    }
    return null
  }

  all(): Request[] {
    return Array.from(this.reqs.values())
  }

  handleError(isMuxPermissionError: boolean, err: PermissionViolationError): boolean {
    if (isMuxPermissionError) {
      this.all().forEach((r) => {
        r.resolver(err, {} as Msg)
      })
      return true
    }
    if (err.operation === 'publish') {
      const req = this.all().find((s) => s.requestSubject === err.subject)
      if (req) {
        req.resolver(err, {} as Msg)
        return true
      }
    }
    return false
  }

  dispatcher(): MsgCallback<Msg> {
    return (err, m) => {
      const token = this.getToken(m)
      if (token) {
        const r = this.get(token)
        if (r) {
          if (err === null) {
            err =
              m?.data?.length === 0 && m.headers?.code === 503
                ? new NoRespondersError(r.requestSubject)
                : null
          }
          r.resolver(err, m)
        }
      }
    }
  }

  close(): void {
    const err = new RequestError('connection closed')
    this.reqs.forEach((req) => {
      req.resolver(err, {} as Msg)
    })
  }
}
