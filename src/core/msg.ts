import { InvalidArgumentError } from './errors'
import { MsgHdrsImpl } from './headers'
import type { MsgArg } from './parser'
import { decodeUtf8, Empty } from './runtime'
import type {
  Msg,
  MsgHdrs,
  Payload,
  PublishOptions,
  Replier,
  RequestInfo,
  RequestOptions,
  ReviverFn,
} from './types'

/**
 * 标准 NATS 消息封装，1:1 对齐 @nats-io/nats-core 3.5.0 MsgImpl。
 */
export class MsgImpl implements Msg {
  private _headers?: MsgHdrsImpl
  private readonly _msg: MsgArg
  private readonly _rdata: Uint8Array
  private _reply?: string
  private _subject?: string
  private readonly publisher: Replier

  constructor(msg: MsgArg, data: Uint8Array, publisher: Replier) {
    this._msg = msg
    this._rdata = data
    this.publisher = publisher
  }

  get subject(): string {
    if (this._subject !== undefined) {
      return this._subject
    }
    this._subject = decodeUtf8(this._msg.subject)
    return this._subject
  }

  get reply(): string | undefined {
    if (this._reply !== undefined) {
      return this._reply
    }
    if (!this._msg.reply || this._msg.reply.byteLength === 0) {
      return undefined
    }
    this._reply = decodeUtf8(this._msg.reply)
    return this._reply
  }

  get sid(): number {
    return this._msg.sid
  }

  get headers(): MsgHdrs | undefined {
    if (this._msg.hdr > -1 && !this._headers) {
      const buf = this._rdata.subarray(0, this._msg.hdr)
      this._headers = MsgHdrsImpl.decode(buf)
    }
    return this._headers
  }

  get data(): Uint8Array {
    if (!this._rdata) {
      return Empty
    }
    return this._msg.hdr > -1 ? this._rdata.subarray(this._msg.hdr) : this._rdata
  }

  respond(data: Payload = Empty, opts?: PublishOptions): boolean {
    if (this.reply) {
      this.publisher.publish(this.reply, data, opts)
      return true
    }
    return false
  }

  respondRequest(
    data: Payload = Empty,
    opts: Partial<Omit<RequestOptions, 'noMux' | 'reply'>> = {}
  ): Promise<Msg> {
    if (!this.reply) {
      return Promise.reject(InvalidArgumentError.format('reply', 'is required'))
    }
    return this.publisher.pubRequest(this.reply, data, {
      timeout: opts.timeout || 2000,
      headers: opts.headers,
      traceDestination: opts.traceDestination,
      traceOnly: opts.traceOnly,
    })
  }

  size(): number {
    const subj = this._msg.subject.length
    const reply = this._msg.reply?.length || 0
    const payloadAndHeaders = this._msg.size === -1 ? 0 : this._msg.size
    return subj + reply + payloadAndHeaders
  }

  json<T = unknown>(reviver?: ReviverFn): T {
    return JSON.parse(this.string(), reviver as (this: unknown, key: string, value: unknown) => unknown) as T
  }

  string(): string {
    return decodeUtf8(this.data)
  }

  requestInfo(): RequestInfo | null {
    const v = this.headers?.get('Nats-Request-Info')
    if (v) {
      return JSON.parse(v, (key, value) => {
        if ((key === 'start' || key === 'stop') && value !== '') {
          return new Date(Date.parse(value as string))
        }
        return value
      }) as RequestInfo
    }
    return null
  }
}
