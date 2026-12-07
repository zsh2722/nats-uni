import { describe, expect, it } from 'vitest'
import { decodeUtf8, encodeUtf8 } from '../src/core/binary'
import { ProtocolError } from '../src/core/errors'
import { NatsParser, type ParsedMsgArgs } from '../src/core/parser'

describe('NatsParser 字节级线协议解析器', () => {
  it('逐字节拆包喂入也能正确解析 INFO/MSG/HMSG/PING/PONG/+OK/-ERR', () => {
    const events: string[] = []
    const msgs: Array<{ args: ParsedMsgArgs; header: string; body: string }> = []

    const parser = new NatsParser({
      onInfo: (json) => events.push(`INFO:${json}`),
      onOk: () => events.push('+OK'),
      onErr: (msg) => events.push(`-ERR:${msg}`),
      onPing: () => events.push('PING'),
      onPong: () => events.push('PONG'),
      onMsg: (args, hdr, body) => {
        msgs.push({ args, header: decodeUtf8(hdr), body: decodeUtf8(body) })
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

    // 逐字节输入，最严格考验多字节 UTF-8 跨包和状态机恢复
    for (let i = 0; i < stream.byteLength; i++) {
      parser.parse(stream.subarray(i, i + 1))
    }

    expect(events).toEqual([
      'INFO:{"server_id":"N1"}',
      '+OK',
      'PING',
      'PONG',
      '-ERR:Authorization Violation',
    ])
    expect(msgs).toHaveLength(2)
    expect(msgs[0]).toEqual({
      args: { subject: 'room.1', sid: 7, reply: 'reply.1', headerBytes: 0, totalBytes: bodyBytes.byteLength },
      header: '',
      body: bodyText,
    })
    expect(msgs[1]).toEqual({
      args: {
        subject: 'room.2',
        sid: 8,
        reply: undefined,
        headerBytes: hdrBytes.byteLength,
        totalBytes: hdrBytes.byteLength + bodyBytes.byteLength,
      },
      header: hdrText,
      body: bodyText,
    })
  })

  it('非法负载终结符抛出 ProtocolError', () => {
    const parser = new NatsParser({
      onInfo: () => {},
      onOk: () => {},
      onErr: () => {},
      onPing: () => {},
      onPong: () => {},
      onMsg: () => {},
    })
    expect(() => parser.parse(encodeUtf8('MSG a 1 3\r\nabcXX'))).toThrowError(ProtocolError)
  })
})
