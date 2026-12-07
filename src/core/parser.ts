import { concatBytes, decodeUtf8, Empty } from './binary'
import { ProtocolError } from './errors'

export interface ParsedMsgArgs {
  subject: string
  sid: number
  reply?: string
  headerBytes: number
  totalBytes: number
}

export interface ParserDispatcher {
  onInfo(rawJson: string): void
  onOk(): void
  onErr(message: string): void
  onPing(): void
  onPong(): void
  onMsg(args: ParsedMsgArgs, headerData: Uint8Array, payload: Uint8Array): void
}

const MAX_CONTROL_LINE_BYTES = 32 * 1024

const enum ParseState {
  ControlLine = 0,
  Payload = 1,
}

/**
 * 字节级 NATS 线协议状态机解析器：
 * 严格按 CRLF 与声明字节长度切片，确保半包、粘包及多字节 UTF-8 跨帧传输 100% 精确。
 */
export class NatsParser {
  private buffer: Uint8Array = Empty
  private offset = 0
  private state: ParseState = ParseState.ControlLine
  private pendingMsg: ParsedMsgArgs | null = null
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
      this.buffer = concatBytes(remaining, chunk)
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
        const line = decodeUtf8(this.buffer.subarray(this.offset, crlfIdx))
        this.offset = crlfIdx + 2
        this.processControlLine(line)
      } else {
        const args = this.pendingMsg!
        const needed = args.totalBytes + 2
        if (this.buffer.byteLength - this.offset < needed) {
          break
        }
        const payloadEnd = this.offset + args.totalBytes
        if (this.buffer[payloadEnd] !== 13 || this.buffer[payloadEnd + 1] !== 10) {
          throw new ProtocolError('invalid NATS payload terminator')
        }
        const headerData =
          args.headerBytes > 0
            ? this.buffer.slice(this.offset, this.offset + args.headerBytes)
            : Empty
        const payload =
          args.totalBytes > args.headerBytes
            ? this.buffer.slice(this.offset + args.headerBytes, payloadEnd)
            : Empty

        this.offset = payloadEnd + 2
        this.state = ParseState.ControlLine
        this.pendingMsg = null
        this.dispatcher.onMsg(args, headerData, payload)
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

  private processControlLine(line: string): void {
    const upperPrefix = line.slice(0, 5).toUpperCase()
    if (upperPrefix.startsWith('MSG ')) {
      this.parseMsgHeader(line, false)
      return
    }
    if (upperPrefix === 'HMSG ') {
      this.parseMsgHeader(line, true)
      return
    }
    if (upperPrefix === 'PING' && line.length === 4) {
      this.dispatcher.onPing()
      return
    }
    if (upperPrefix === 'PONG' && line.length === 4) {
      this.dispatcher.onPong()
      return
    }
    if (upperPrefix === '+OK' && line.length === 3) {
      this.dispatcher.onOk()
      return
    }
    if (upperPrefix === '-ERR ') {
      const rawMsg = line.slice(5).trim()
      const unwrapped =
        rawMsg.startsWith("'") && rawMsg.endsWith("'") && rawMsg.length >= 2
          ? rawMsg.slice(1, -1)
          : rawMsg
      this.dispatcher.onErr(unwrapped)
      return
    }
    if (upperPrefix === 'INFO ') {
      this.dispatcher.onInfo(line.slice(5).trim())
      return
    }
    throw new ProtocolError(`unexpected NATS protocol line: ${line}`)
  }

  private parseMsgHeader(line: string, withHeaders: boolean): void {
    // MSG  <subject> <sid> [reply-to] <#bytes>
    // HMSG <subject> <sid> [reply-to] <#header bytes> <#total bytes>
    const parts = line.trim().split(/\s+/)
    if (withHeaders) {
      if (parts.length !== 5 && parts.length !== 6) {
        throw new ProtocolError(`malformed HMSG line: ${line}`)
      }
      const subject = parts[1]!
      const sid = Number(parts[2])
      const reply = parts.length === 6 ? parts[3] : undefined
      const headerBytes = Number(parts.length === 6 ? parts[4] : parts[3])
      const totalBytes = Number(parts.length === 6 ? parts[5] : parts[4])
      if (
        !Number.isInteger(sid) ||
        !Number.isInteger(headerBytes) ||
        !Number.isInteger(totalBytes) ||
        headerBytes < 0 ||
        totalBytes < headerBytes
      ) {
        throw new ProtocolError(`invalid HMSG byte lengths: ${line}`)
      }
      this.pendingMsg = { subject, sid, reply, headerBytes, totalBytes }
      this.state = ParseState.Payload
    } else {
      if (parts.length !== 4 && parts.length !== 5) {
        throw new ProtocolError(`malformed MSG line: ${line}`)
      }
      const subject = parts[1]!
      const sid = Number(parts[2])
      const reply = parts.length === 5 ? parts[3] : undefined
      const totalBytes = Number(parts.length === 5 ? parts[4] : parts[3])
      if (!Number.isInteger(sid) || !Number.isInteger(totalBytes) || totalBytes < 0) {
        throw new ProtocolError(`invalid MSG byte length: ${line}`)
      }
      this.pendingMsg = { subject, sid, reply, headerBytes: 0, totalBytes }
      this.state = ParseState.Payload
    }
  }
}
