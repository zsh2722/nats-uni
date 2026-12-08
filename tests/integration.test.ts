import { describe, expect, it } from 'vitest'
import { NoRespondersError, RequestError } from '../src/core/errors'
import { headers } from '../src/core/headers'
import { concatBytes, decodeUtf8, encodeUtf8, toExactArrayBuffer } from '../src/core/runtime'
import type {
  SocketAdapter,
  SocketCloseEvent,
  SocketMessageEvent,
  SocketOpenEvent,
  SocketTaskLike,
} from '../src/core/types'
import { connectWithAdapter } from '../src/core/ws_connect'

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

function createInMemoryNatsServerAdapter() {
  let activeCloseCb: ((e: SocketCloseEvent) => void) | undefined
  let connectCount = 0
  let closeCalls = 0
  let lastConnectJson: Record<string, unknown> | null = null

  const adapter: SocketAdapter = {
    name: 'in-memory-nats-server',
    connect() {
      connectCount += 1
      const subs = new Map<string, string>()
      let buf: Uint8Array = new Uint8Array(0)
      let onOpenCb: ((e: SocketOpenEvent) => void) | undefined
      let onMessageCb: ((e: SocketMessageEvent) => void) | undefined
      let onCloseCb: ((e: SocketCloseEvent) => void) | undefined

      const emitBytes = (bytes: Uint8Array) => {
        onMessageCb?.({ data: toExactArrayBuffer(bytes) })
      }
      const emitText = (text: string) => emitBytes(encodeUtf8(text))

      const findCrlf = (start: number): number => {
        for (let i = start; i + 1 < buf.byteLength; i++) {
          if (buf[i] === 13 && buf[i + 1] === 10) return i
        }
        return -1
      }

      const processClient = () => {
        while (buf.byteLength > 0) {
          const crlf = findCrlf(0)
          if (crlf === -1) return
          const line = decodeUtf8(buf.subarray(0, crlf))

          if (line.startsWith('PUB ') || line.startsWith('HPUB ')) {
            const isH = line.startsWith('HPUB ')
            const parts = line.split(' ')
            const subject = parts[1]!
            let reply = ''
            let hdrLen = 0
            let totalLen = 0
            if (isH) {
              if (parts.length === 5) {
                reply = parts[2]!
                hdrLen = Number(parts[3])
                totalLen = Number(parts[4])
              } else {
                hdrLen = Number(parts[2])
                totalLen = Number(parts[3])
              }
            } else if (parts.length === 4) {
              reply = parts[2]!
              totalLen = Number(parts[3])
            } else {
              totalLen = Number(parts[2])
            }

            const start = crlf + 2
            if (buf.byteLength < start + totalLen + 2) return
            const rawBody = buf.slice(start, start + totalLen)
            buf = buf.slice(start + totalLen + 2)

            if (subject === 'echo.service' && reply) {
              const resp = encodeUtf8(`echo:${decodeUtf8(rawBody)}`)
              for (const [sid, pat] of subs.entries()) {
                if (matchSubject(pat, reply)) {
                  emitBytes(
                    concatBytes(
                      encodeUtf8(`MSG ${reply} ${sid} ${resp.byteLength}\r\n`),
                      resp,
                      encodeUtf8('\r\n')
                    )
                  )
                }
              }
            }

            if (subject === 'missing.service' && reply) {
              const noRespHdr = encodeUtf8('NATS/1.0 503 No Responders\r\n\r\n')
              for (const [sid, pat] of subs.entries()) {
                if (matchSubject(pat, reply)) {
                  emitBytes(
                    concatBytes(
                      encodeUtf8(
                        `HMSG ${reply} ${sid} ${noRespHdr.byteLength} ${noRespHdr.byteLength}\r\n`
                      ),
                      noRespHdr,
                      encodeUtf8('\r\n')
                    )
                  )
                }
              }
            }

            for (const [sid, pat] of subs.entries()) {
              if (matchSubject(pat, subject)) {
                const replySeg = reply ? ` ${reply}` : ''
                if (isH) {
                  emitBytes(
                    concatBytes(
                      encodeUtf8(`HMSG ${subject} ${sid}${replySeg} ${hdrLen} ${totalLen}\r\n`),
                      rawBody,
                      encodeUtf8('\r\n')
                    )
                  )
                } else {
                  emitBytes(
                    concatBytes(
                      encodeUtf8(`MSG ${subject} ${sid}${replySeg} ${totalLen}\r\n`),
                      rawBody,
                      encodeUtf8('\r\n')
                    )
                  )
                }
              }
            }
            continue
          }

          buf = buf.slice(crlf + 2)
          if (line.startsWith('CONNECT ')) {
            lastConnectJson = JSON.parse(line.slice('CONNECT '.length)) as Record<string, unknown>
          } else if (line === 'PING') {
            emitText('PONG\r\n')
          } else if (line.startsWith('SUB ')) {
            const parts = line.split(' ')
            const subject = parts[1]
            const sid = parts[parts.length - 1]
            if (subject && sid) subs.set(sid, subject)
          } else if (line.startsWith('UNSUB ')) {
            const sid = line.split(' ')[1]
            if (sid) subs.delete(sid)
          }
        }
      }

      const task: SocketTaskLike = {
        send(data: ArrayBuffer) {
          buf = concatBytes(buf, new Uint8Array(data))
          processClient()
        },
        close(code = 1000, reason = '') {
          closeCalls += 1
          queueMicrotask(() => onCloseCb?.({ code, reason, wasClean: true }))
        },
        onOpen(fn) {
          onOpenCb = fn
          queueMicrotask(() => {
            onOpenCb?.({})
            emitText(
              'INFO {"server_id":"MEM1","version":"2.15.3","proto":1,"go":"1.27.4","host":"127.0.0.1","port":8443,"headers":true,"max_payload":1048576}\r\n'
            )
          })
        },
        onMessage(fn) {
          onMessageCb = fn
        },
        onClose(fn) {
          onCloseCb = fn
          activeCloseCb = fn
        },
        onError() {},
      }
      return task
    },
  }

  return {
    adapter,
    get connectCount() {
      return connectCount
    },
    get closeCalls() {
      return closeCalls
    },
    get lastConnectJson() {
      return lastConnectJson
    },
    dropActiveSocket() {
      activeCloseCb?.({ code: 1006, reason: 'network lost', wasClean: false })
    },
  }
}

describe('NATS Core 端到端协议集成测试', () => {
  it('完整跑通 connect / headers / request / 503 NoResponders / reconnect 重订阅 / drain / 幂等关闭', async () => {
    const server = createInMemoryNatsServerAdapter()

    const nc = await connectWithAdapter(server.adapter, {
      servers: 'wss://mock.nats.local:8443',
      name: 'nats-uni-integration',
      reconnectTimeWait: 20,
      reconnectJitter: 0,
    })

    expect(server.lastConnectJson?.lang).toBe('nats-uni')
    expect(server.lastConnectJson?.headers).toBe(true)

    const statuses: string[] = []
    void (async () => {
      for await (const s of nc.status()) {
        statuses.push(s.type)
      }
    })()

    const received: Array<{ subject: string; body: string; traceId?: string }> = []
    const sub = nc.subscribe('room.>')
    const consumeTask = (async () => {
      for await (const msg of sub) {
        received.push({
          subject: msg.subject,
          body: msg.string(),
          traceId: msg.headers?.get('x-trace-id'),
        })
        if (received.length === 2) {
          sub.unsubscribe()
        }
      }
    })()

    const hdrs = headers()
    hdrs.set('x-trace-id', 'trace-123')
    nc.publish('room.101.status', 'playing', { headers: hdrs })
    await nc.flush()

    // 对齐 @nats-io/nats-core 3.5.0：503 返回 RequestError 且 err.isNoResponders() === true，cause 为 NoRespondersError
    let capturedErr: unknown
    try {
      await nc.request('missing.service', 'hello', { timeout: 1000 })
    } catch (err) {
      capturedErr = err
    }
    expect(capturedErr).toBeInstanceOf(RequestError)
    expect((capturedErr as RequestError).isNoResponders()).toBe(true)
    expect((capturedErr as RequestError).cause).toBeInstanceOf(NoRespondersError)

    const replyMsg = await nc.request('echo.service', 'ping-ktv', { timeout: 2000 })
    expect(replyMsg.string()).toBe('echo:ping-ktv')

    server.dropActiveSocket()
    await new Promise((r) => setTimeout(r, 80))
    expect(server.connectCount).toBe(2)

    nc.publish('room.101.status', 'resumed')
    await nc.flush()
    await consumeTask

    expect(received).toEqual([
      { subject: 'room.101.status', body: 'playing', traceId: 'trace-123' },
      { subject: 'room.101.status', body: 'resumed', traceId: undefined },
    ])
    expect(statuses).toContain('disconnect')
    expect(statuses).toContain('reconnect')

    const rttMs = await nc.rtt()
    expect(rttMs).toBeGreaterThanOrEqual(0)
    expect(nc.stats().outMsgs).toBeGreaterThanOrEqual(4)

    await Promise.all([nc.drain(), nc.close()])
    expect(nc.isClosed()).toBe(true)
    expect(server.closeCalls).toBe(1)
  })
})
