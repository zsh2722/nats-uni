import { describe, expect, it } from 'vitest'
import { ProtocolError } from '../src/core/errors'
import { Kind, type MsgArg, Parser, type ParserEvent } from '../src/core/parser'
import { decodeUtf8, encodeUtf8 } from '../src/core/runtime'

describe('Parser 字节级线协议解析器', () => {
  it('逐字节拆包喂入也能正确解析 INFO/MSG/HMSG/PING/PONG/+OK/-ERR', () => {
    const events: string[] = []
    const msgs: Array<{ args: MsgArg; header: string; body: string }> = []

    const parser = new Parser({
      push(e: ParserEvent) {
        switch (e.kind) {
          case Kind.INFO:
            events.push(`INFO:${decodeUtf8(e.data)}`)
            break
          case Kind.OK:
            events.push('+OK')
            break
          case Kind.ERR:
            events.push(`-ERR:${decodeUtf8(e.data)}`)
            break
          case Kind.PING:
            events.push('PING')
            break
          case Kind.PONG:
            events.push('PONG')
            break
          case Kind.MSG: {
            const hdr = e.msg.hdr > -1 ? decodeUtf8(e.data.subarray(0, e.msg.hdr)) : ''
            const body =
              e.msg.hdr > -1 ? decodeUtf8(e.data.subarray(e.msg.hdr)) : decodeUtf8(e.data)
            msgs.push({ args: e.msg, header: hdr, body })
            break
          }
        }
      },
    })

    const bodyText = '点歌成功-周杰伦🎤'
    const bodyBytes = encodeUtf8(bodyText)
    const hdrText = 'NATS/1.0\r\nX-Id: 42\r\n\r\n'
    const hdrBytes = encodeUtf8(hdrText)

    const stream = encodeUtf8(
      [
        'INFO {"server_id":"N1"}\r\n',
        '+OK\r\n',
        'PING\r\n',
        'PONG\r\n',
        "-ERR 'Authorization Violation'\r\n",
        `MSG room.1 7 reply.1 ${bodyBytes.byteLength}\r\n${bodyText}\r\n`,
        `HMSG room.2 8 ${hdrBytes.byteLength} ${hdrBytes.byteLength + bodyBytes.byteLength}\r\n${hdrText}${bodyText}\r\n`,
      ].join('')
    )

    for (let i = 0; i < stream.byteLength; i++) {
      parser.parse(stream.subarray(i, i + 1))
    }

    expect(events).toEqual([
      'INFO:{"server_id":"N1"}',
      '+OK',
      'PING',
      'PONG',
      "-ERR:'Authorization Violation'",
    ])
    expect(msgs).toHaveLength(2)
    expect(decodeUtf8(msgs[0]!.args.subject)).toBe('room.1')
    expect(msgs[0]!.args.sid).toBe(7)
    expect(decodeUtf8(msgs[0]!.args.reply!)).toBe('reply.1')
    expect(msgs[0]!.args.hdr).toBe(-1)
    expect(msgs[0]!.body).toBe(bodyText)

    expect(decodeUtf8(msgs[1]!.args.subject)).toBe('room.2')
    expect(msgs[1]!.args.sid).toBe(8)
    expect(msgs[1]!.args.reply).toBeUndefined()
    expect(msgs[1]!.header).toBe(hdrText)
    expect(msgs[1]!.body).toBe(bodyText)
  })

  it('支持超过 64KB 的大型集群 INFO 控制行', () => {
    const bigInfoPayload = JSON.stringify({
      server_id: 'BIG',
      version: '2.15.3',
      go: '1.22',
      host: '0.0.0.0',
      port: 8443,
      max_payload: 1048576,
      connect_urls: Array.from({ length: 4000 }, (_, i) => `10.0.${i % 255}.${(i + 1) % 255}:8443`),
    })
    expect(bigInfoPayload.length).toBeGreaterThan(64 * 1024)

    let receivedInfo = ''
    const parser = new Parser({
      push(e) {
        if (e.kind === Kind.INFO) {
          receivedInfo = decodeUtf8(e.data)
        }
      },
    })
    parser.parse(encodeUtf8(`INFO ${bigInfoPayload}\r\n`))
    expect(receivedInfo).toBe(bigInfoPayload)
  })

  it('非法负载终结符抛出 ProtocolError', () => {
    const parser = new Parser({ push: () => {} })
    expect(() => parser.parse(encodeUtf8('MSG a 1 3\r\nabcXX'))).toThrowError(ProtocolError)
  })

  it('支持 Tab 分隔控制行，并拒绝负数/非十进制 sid 或长度', () => {
    const events: ParserEvent[] = []
    const parser = new Parser({
      push(e) {
        events.push(e)
      },
    })

    parser.parse(
      encodeUtf8(
        'INFO\t{"server_id":"T1"}\r\n-ERR\t\'Stale Connection\'\r\nMSG\ttab.subj\t3\t2\r\nhi\r\n'
      )
    )
    expect(events).toHaveLength(3)
    expect(events[0]!.kind).toBe(Kind.INFO)
    expect(events[1]!.kind).toBe(Kind.ERR)
    expect(events[2]!.kind).toBe(Kind.MSG)

    expect(() => parser.parse(encodeUtf8('MSG bad -1 2\r\nhi\r\n'))).toThrowError(ProtocolError)
    parser.reset()
    expect(() => parser.parse(encodeUtf8('MSG bad 0 2\r\nhi\r\n'))).toThrowError(ProtocolError)
    parser.reset()
    expect(() => parser.parse(encodeUtf8('MSG bad 1e2 2\r\nhi\r\n'))).toThrowError(ProtocolError)
  })
})
