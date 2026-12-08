import { DataBuffer } from './databuffer'
import { ProtocolError } from './errors'
import { decodeUtf8, Empty, encodeUtf8 } from './runtime'

export const enum Kind {
  OK = 0,
  ERR = 1,
  MSG = 2,
  INFO = 3,
  PING = 4,
  PONG = 5,
}

export interface MsgArg {
  subject: Uint8Array
  sid: number
  reply?: Uint8Array
  hdr: number
  size: number
}

export type ParserEvent =
  | { kind: Kind.OK }
  | { kind: Kind.PING }
  | { kind: Kind.PONG }
  | { kind: Kind.ERR; data: Uint8Array }
  | { kind: Kind.INFO; data: Uint8Array }
  | { kind: Kind.MSG; msg: MsgArg; data: Uint8Array }

export interface ParserDispatcher {
  push(e: ParserEvent): void
}

const MAX_CONTROL_LINE_BYTES = 4 * 1024 * 1024

const enum ParseState {
  ControlLine = 0,
  Payload = 1,
}

/**
 * 字节级 NATS 线协议增量状态机解析器：
 * 严格按 CRLF 与声明字节长度切片，确保半包、粘包及多字节 UTF-8 跨帧传输 100% 精确，且大 INFO 帧不会被误拦截。
 */
export class Parser {
  private buffer: Uint8Array = Empty
  private offset = 0
  private state: ParseState = ParseState.ControlLine
  private pendingMsg: MsgArg | null = null
  private readonly dispatcher: ParserDispatcher

  constructor(dispatcher: ParserDispatcher) {
    this.dispatcher = dispatcher
  }

  reset(): void {
    this.buffer = Empty
    this.offset = 0
    this.state = ParseState.ControlLine
    this.pendingMsg = null
  }

  parse(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return

    if (this.offset >= this.buffer.byteLength) {
      this.buffer = chunk
      this.offset = 0
    } else {
      const remaining = this.buffer.subarray(this.offset)
      this.buffer = DataBuffer.concat(remaining, chunk)
      this.offset = 0
    }

    while (this.offset < this.buffer.byteLength) {
      if (this.state === ParseState.ControlLine) {
        const crlfIdx = this.findCrlf(this.offset)
        if (crlfIdx === -1) {
          if (this.buffer.byteLength - this.offset > MAX_CONTROL_LINE_BYTES) {
            throw new ProtocolError('control line exceeded maximum length')
          }
          break
        }
        const lineBytes = this.buffer.subarray(this.offset, crlfIdx)
        this.offset = crlfIdx + 2
        this.processControlLine(lineBytes)
      } else {
        const args = this.pendingMsg!
        const needed = args.size + 2
        if (this.buffer.byteLength - this.offset < needed) {
          break
        }
        const payloadEnd = this.offset + args.size
        if (this.buffer[payloadEnd] !== 13 || this.buffer[payloadEnd + 1] !== 10) {
          throw new ProtocolError('invalid NATS payload terminator')
        }
        const data =
          args.size > 0 ? this.buffer.slice(this.offset, payloadEnd) : Empty

        this.offset = payloadEnd + 2
        this.state = ParseState.ControlLine
        this.pendingMsg = null
        this.dispatcher.push({ kind: Kind.MSG, msg: args, data })
      }
    }

    if (this.offset > 0) {
      if (this.offset >= this.buffer.byteLength) {
        this.buffer = Empty
        this.offset = 0
      } else if (this.offset > 64 * 1024) {
        this.buffer = this.buffer.slice(this.offset)
        this.offset = 0
      }
    }
  }

  private findCrlf(start: number): number {
    for (let i = start; i + 1 < this.buffer.byteLength; i++) {
      if (this.buffer[i] === 13 && this.buffer[i + 1] === 10) {
        return i
      }
    }
    return -1
  }

  private processControlLine(lineBytes: Uint8Array): void {
    const line = decodeUtf8(lineBytes)
    const upperPrefix = line.slice(0, 5).toUpperCase()
    if (upperPrefix.startsWith('MSG ') || upperPrefix.startsWith('MSG\t')) {
      this.parseMsgHeader(line, false)
      return
    }
    if (upperPrefix === 'HMSG ' || upperPrefix === 'HMSG\t') {
      this.parseMsgHeader(line, true)
      return
    }
    if (upperPrefix === 'PING' && line.length === 4) {
      this.dispatcher.push({ kind: Kind.PING })
      return
    }
    if (upperPrefix === 'PONG' && line.length === 4) {
      this.dispatcher.push({ kind: Kind.PONG })
      return
    }
    if (upperPrefix === '+OK' && line.length === 3) {
      this.dispatcher.push({ kind: Kind.OK })
      return
    }
    if (upperPrefix === '-ERR ' || upperPrefix === '-ERR\t') {
      this.dispatcher.push({
        kind: Kind.ERR,
        data: encodeUtf8(line.slice(5).trim()),
      })
      return
    }
    if (upperPrefix === 'INFO ' || upperPrefix === 'INFO\t') {
      this.dispatcher.push({
        kind: Kind.INFO,
        data: encodeUtf8(line.slice(5).trim()),
      })
      return
    }
    throw new ProtocolError(`unexpected NATS protocol line: ${line}`)
  }

  private parseStrictNonNegativeInt(s: string | undefined): number {
    if (!s || !/^\d+$/.test(s)) {
      return -1
    }
    const n = Number(s)
    return Number.isSafeInteger(n) ? n : -1
  }

  private parseMsgHeader(line: string, withHeaders: boolean): void {
    // MSG  <subject> <sid> [reply-to] <#bytes>
    // HMSG <subject> <sid> [reply-to] <#header bytes> <#total bytes>
    const parts = line.trim().split(/\s+/)
    if (withHeaders) {
      if (parts.length !== 5 && parts.length !== 6) {
        throw new ProtocolError(`malformed HMSG line: ${line}`)
      }
      const subject = encodeUtf8(parts[1]!)
      const sid = this.parseStrictNonNegativeInt(parts[2])
      const reply = parts.length === 6 ? encodeUtf8(parts[3]!) : undefined
      const headerBytes = this.parseStrictNonNegativeInt(parts.length === 6 ? parts[4] : parts[3])
      const totalBytes = this.parseStrictNonNegativeInt(parts.length === 6 ? parts[5] : parts[4])
      if (sid <= 0 || headerBytes < 0 || totalBytes < headerBytes) {
        throw new ProtocolError(`invalid HMSG byte lengths: ${line}`)
      }
      this.pendingMsg = {
        subject,
        sid,
        reply,
        hdr: headerBytes,
        size: totalBytes,
      }
      this.state = ParseState.Payload
    } else {
      if (parts.length !== 4 && parts.length !== 5) {
        throw new ProtocolError(`malformed MSG line: ${line}`)
      }
      const subject = encodeUtf8(parts[1]!)
      const sid = this.parseStrictNonNegativeInt(parts[2])
      const reply = parts.length === 5 ? encodeUtf8(parts[3]!) : undefined
      const totalBytes = this.parseStrictNonNegativeInt(parts.length === 5 ? parts[4] : parts[3])
      if (sid <= 0 || totalBytes < 0) {
        throw new ProtocolError(`invalid MSG byte length: ${line}`)
      }
      this.pendingMsg = {
        subject,
        sid,
        reply,
        hdr: -1,
        size: totalBytes,
      }
      this.state = ParseState.Payload
    }
  }
}
