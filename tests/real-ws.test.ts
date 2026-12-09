import { createHash } from 'node:crypto'
import http from 'node:http'
import type { Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createWebSocketAdapter } from '../src/adapters/web'
import { connectWithAdapter } from '../src/core/ws_connect'
import { connect as webConnect } from '../src/web'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

interface RealWsNatsServer {
  url: string
  close: () => Promise<void>
}

function encodeWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.length
  let header: Buffer
  if (len < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | opcode
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, Buffer.from(payload)])
}

function matchSubject(pattern: string, subject: string): boolean {
  if (pattern === subject) return true
  const pParts = pattern.split('.')
  const sParts = subject.split('.')
  for (let i = 0; i < pParts.length; i++) {
    const tok = pParts[i]
    if (tok === '>') return true
    if (i >= sParts.length) return false
    if (tok !== '*' && tok !== sParts[i]) return false
  }
  return pParts.length === sParts.length
}

/**
 * 启动真实 TCP + RFC 6455 WebSocket 服务端，并在其上运行标准 NATS 协议（INFO/CONNECT/PING/SUB/PUB/MSG）。
 */
async function startRealWsNatsServer(): Promise<RealWsNatsServer> {
  const te = new TextEncoder()
  const td = new TextDecoder()
  const sockets = new Set<Socket>()

  const server = http.createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })

  server.on('upgrade', (req, socket: Socket) => {
    const key = req.headers['sec-websocket-key']
    if (typeof key !== 'string') {
      socket.destroy()
      return
    }
    sockets.add(socket)
    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    )

    const subscriptions = new Map<string, string>()
    let wsRawBuf = Buffer.alloc(0)
    let natsBuf = ''

    const sendNats = (text: string) => {
      if (!socket.destroyed) {
        socket.write(encodeWsFrame(0x02, te.encode(text)))
      }
    }

    const handleNatsStream = () => {
      while (natsBuf.length > 0) {
        const crlfIndex = natsBuf.indexOf('\r\n')
        if (crlfIndex === -1) return

        const line = natsBuf.slice(0, crlfIndex)
        if (line.startsWith('PUB ')) {
          const parts = line.split(' ')
          const subject = parts[1]!
          const reply = parts.length === 4 ? parts[2]! : ''
          const bytes = Number(parts.length === 4 ? parts[3] : parts[2])
          const payloadStart = crlfIndex + 2
          // PUB 长度是 UTF-8 字节数，按字节切分：
          const remainingBytes = Buffer.from(natsBuf.slice(payloadStart), 'utf8')
          if (remainingBytes.byteLength < bytes + 2) {
            return
          }
          const payloadBuf = remainingBytes.subarray(0, bytes)
          const restBuf = remainingBytes.subarray(bytes + 2)
          natsBuf = restBuf.toString('utf8')

          const payloadText = payloadBuf.toString('utf8')
          if (subject === 'echo.real' && reply) {
            const resp = `real-echo:${payloadText}`
            const respBytes = Buffer.byteLength(resp, 'utf8')
            for (const [sid, pat] of subscriptions.entries()) {
              if (matchSubject(pat, reply)) {
                sendNats(`MSG ${reply} ${sid} ${respBytes}\r\n${resp}\r\n`)
              }
            }
          }

          for (const [sid, pat] of subscriptions.entries()) {
            if (matchSubject(pat, subject)) {
              const replyPart = reply ? ` ${reply}` : ''
              sendNats(`MSG ${subject} ${sid}${replyPart} ${bytes}\r\n${payloadText}\r\n`)
            }
          }
          continue
        }

        natsBuf = natsBuf.slice(crlfIndex + 2)
        if (line === 'PING') {
          sendNats('PONG\r\n')
        } else if (line.startsWith('SUB ')) {
          const [, subject, sid] = line.split(' ')
          if (subject && sid) {
            subscriptions.set(sid, subject)
          }
        } else if (line.startsWith('UNSUB ')) {
          const [, sid] = line.split(' ')
          if (sid) {
            subscriptions.delete(sid)
          }
        }
      }
    }

    socket.on('data', (chunk: Buffer) => {
      wsRawBuf = Buffer.concat([wsRawBuf, chunk])
      while (wsRawBuf.length >= 2) {
        const b0 = wsRawBuf[0]!
        const b1 = wsRawBuf[1]!
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let payloadLen = b1 & 0x7f
        let offset = 2

        if (payloadLen === 126) {
          if (wsRawBuf.length < 4) return
          payloadLen = wsRawBuf.readUInt16BE(2)
          offset = 4
        } else if (payloadLen === 127) {
          if (wsRawBuf.length < 10) return
          payloadLen = Number(wsRawBuf.readBigUInt64BE(2))
          offset = 10
        }

        const maskBytes = masked ? 4 : 0
        if (wsRawBuf.length < offset + maskBytes + payloadLen) return

        const mask = masked ? wsRawBuf.subarray(offset, offset + 4) : null
        offset += maskBytes
        const data = Buffer.from(wsRawBuf.subarray(offset, offset + payloadLen))
        wsRawBuf = wsRawBuf.subarray(offset + payloadLen)

        if (mask) {
          for (let i = 0; i < data.length; i++) {
            data[i] = data[i]! ^ mask[i % 4]!
          }
        }

        if (opcode === 0x08) {
          // Close 帧回包并关闭 TCP 连接
          if (!socket.destroyed) {
            socket.write(encodeWsFrame(0x08, Buffer.alloc(0)))
            socket.end()
          }
          return
        }
        if (opcode === 0x09) {
          if (!socket.destroyed) {
            socket.write(encodeWsFrame(0x0a, data))
          }
          continue
        }
        if (opcode === 0x01 || opcode === 0x02 || opcode === 0x00) {
          natsBuf += td.decode(data)
          handleNatsStream()
        }
      }
    })

    socket.on('close', () => {
      sockets.delete(socket)
    })

    // 握手完成后立即推送标准 NATS INFO 帧
    sendNats(
      'INFO {"server_id":"REALWS","version":"2.10.0","proto":1,"go":"1.22","host":"127.0.0.1","port":8080,"headers":true,"max_payload":1048576}\r\n'
    )
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind test server port')
  }

  return {
    url: `ws://127.0.0.1:${addr.port}`,
    async close() {
      for (const s of sockets) {
        s.destroy()
      }
      sockets.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const hasNativeWebSocket = typeof WebSocket === 'function'

describe.skipIf(!hasNativeWebSocket)('真实 TCP WebSocket 环回联调测试', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      await fn?.()
    }
  })

  it('nats-uni/web 通过真实 WebSocket 跑通发布订阅与请求响应（含中文 UTF-8）', async () => {
    const srv = await startRealWsNatsServer()
    cleanups.push(() => srv.close())

    const nc = await webConnect({ servers: srv.url })
    const sub = nc.subscribe('ktv.room.*')

    const received: string[] = []
    const done = (async () => {
      for await (const msg of sub) {
        received.push(`${msg.subject}:${msg.string()}`)
        if (received.length === 1) sub.unsubscribe()
      }
    })()

    nc.publish('ktv.room.888', '点歌成功-七里香')
    await nc.flush()
    await done

    expect(received).toEqual(['ktv.room.888:点歌成功-七里香'])

    const reply = await nc.request('echo.real', '你好NATS', { timeout: 2000 })
    expect(reply.string()).toBe('real-echo:你好NATS')

    await nc.drain()
    expect(nc.isClosed()).toBe(true)
  })

  it('SocketAdapterTransport + createWebSocketAdapter 通过真实 WebSocket 二进制帧跑通全流程', async () => {
    const srv = await startRealWsNatsServer()
    cleanups.push(() => srv.close())

    const nc = await connectWithAdapter(createWebSocketAdapter(), {
      servers: srv.url,
    })

    const sub = nc.subscribe('ktv.cmd.>')
    const received: string[] = []
    const done = (async () => {
      for await (const msg of sub) {
        received.push(msg.string())
        if (received.length === 1) sub.unsubscribe()
      }
    })()

    nc.publish('ktv.cmd.play', JSON.stringify({ songId: 10086, title: '夜曲' }))
    await nc.flush()
    await done

    expect(received).toEqual(['{"songId":10086,"title":"夜曲"}'])

    const reply = await nc.request('echo.real', 'adapter-check', { timeout: 2000 })
    expect(reply.string()).toBe('real-echo:adapter-check')

    await nc.drain()
    expect(nc.isClosed()).toBe(true)
  })
})
