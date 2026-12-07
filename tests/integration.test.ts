import { describe, expect, it } from 'vitest'
import { headers } from '@nats-io/nats-core'
import { connectWithAdapter } from '../src/core/connect'
import type {
  SocketAdapter,
  SocketCloseEvent,
  SocketMessageEvent,
  SocketOpenEvent,
  SocketTaskLike,
} from '../src/core/types'

/**
 * 内存级微型 NATS 服务端模拟器（用于真实跑通 @nats-io/nats-core 全套线协议栈）：
 * 支持 INFO 握手、CONNECT、PING/PONG、SUB/UNSUB、PUB、HMSG（Headers）及 request-reply。
 */
function createInMemoryNatsServerAdapter() {
  const te = new TextEncoder()
  const td = new TextDecoder()

  const subscriptions = new Map<string, { subject: string }>()
  let receivedBuffer = ''
  let onOpenCb: ((e: SocketOpenEvent) => void) | undefined
  let onMessageCb: ((e: SocketMessageEvent) => void) | undefined
  let onCloseCb: ((e: SocketCloseEvent) => void) | undefined
  let closedByClient = false
  let lastConnectJson: Record<string, unknown> | null = null

  function emitServerText(text: string) {
    onMessageCb?.({ data: te.encode(text).buffer })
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

  function processClientBuffer() {
    while (receivedBuffer.length > 0) {
      const crlfIndex = receivedBuffer.indexOf('\r\n')
      if (crlfIndex === -1) return

      const line = receivedBuffer.slice(0, crlfIndex)
      if (line.startsWith('PUB ') || line.startsWith('HPUB ')) {
        const isHeaderPub = line.startsWith('HPUB ')
        const parts = line.split(' ')
        const subject = parts[1]!
        let reply = ''
        let hdrBytes = 0
        let totalBytes = 0

        if (isHeaderPub) {
          if (parts.length === 5) {
            reply = parts[2]!
            hdrBytes = Number(parts[3])
            totalBytes = Number(parts[4])
          } else {
            hdrBytes = Number(parts[2])
            totalBytes = Number(parts[3])
          }
        } else if (parts.length === 4) {
          reply = parts[2]!
          totalBytes = Number(parts[3])
        } else {
          totalBytes = Number(parts[2])
        }

        const payloadStart = crlfIndex + 2
        const payloadEnd = payloadStart + totalBytes
        if (receivedBuffer.length < payloadEnd + 2) {
          return
        }
        const rawPayload = receivedBuffer.slice(payloadStart, payloadEnd)
        receivedBuffer = receivedBuffer.slice(payloadEnd + 2)

        // 如果发往 echo.service，自动按 reply 主题回复响应
        if (subject === 'echo.service' && reply) {
          const responseText = `echo:${rawPayload}`
          for (const [sid, sub] of subscriptions.entries()) {
            if (matchSubject(sub.subject, reply)) {
              emitServerText(`MSG ${reply} ${sid} ${te.encode(responseText).byteLength}\r\n${responseText}\r\n`)
            }
          }
        }

        for (const [sid, sub] of subscriptions.entries()) {
          if (matchSubject(sub.subject, subject)) {
            if (isHeaderPub) {
              const headerPart = reply ? ` ${reply}` : ''
              emitServerText(
                `HMSG ${subject} ${sid}${headerPart} ${hdrBytes} ${totalBytes}\r\n${rawPayload}\r\n`
              )
            } else {
              const replyPart = reply ? ` ${reply}` : ''
              emitServerText(`MSG ${subject} ${sid}${replyPart} ${totalBytes}\r\n${rawPayload}\r\n`)
            }
          }
        }
        continue
      }

      receivedBuffer = receivedBuffer.slice(crlfIndex + 2)

      if (line.startsWith('CONNECT ')) {
        lastConnectJson = JSON.parse(line.slice('CONNECT '.length)) as Record<string, unknown>
      } else if (line === 'PING') {
        emitServerText('PONG\r\n')
      } else if (line.startsWith('SUB ')) {
        const [, subject, sid] = line.split(' ')
        if (subject && sid) {
          subscriptions.set(sid, { subject })
        }
      } else if (line.startsWith('UNSUB ')) {
        const [, sid] = line.split(' ')
        if (sid) {
          subscriptions.delete(sid)
        }
      }
    }
  }

  const adapter: SocketAdapter = {
    name: 'in-memory-nats-server',
    connect() {
      const task: SocketTaskLike = {
        send(data: ArrayBuffer) {
          receivedBuffer += td.decode(new Uint8Array(data))
          processClientBuffer()
        },
        close(code = 1000, reason = '') {
          closedByClient = true
          queueMicrotask(() => onCloseCb?.({ code, reason, wasClean: true }))
        },
        onOpen(fn) {
          onOpenCb = fn
          queueMicrotask(() => {
            onOpenCb?.({})
            emitServerText(
              'INFO {"server_id":"MEM1","version":"2.10.0","proto":1,"go":"1.22","host":"127.0.0.1","port":8443,"headers":true,"max_payload":1048576}\r\n'
            )
          })
        },
        onMessage(fn) {
          onMessageCb = fn
        },
        onClose(fn) {
          onCloseCb = fn
        },
        onError() {},
      }
      return task
    },
  }

  return {
    adapter,
    get lastConnectJson() {
      return lastConnectJson
    },
    get closedByClient() {
      return closedByClient
    },
  }
}

describe('NATS 端到端协议栈集成测试', () => {
  it('完整跑通 connect / publish / subscribe(headers) / request(nuid) / drain / close', async () => {
    const server = createInMemoryNatsServerAdapter()

    const nc = await connectWithAdapter(server.adapter, {
      servers: 'wss://mock.nats.local:8443',
      name: 'nats-uni-integration',
    })

    expect(server.lastConnectJson?.lang).toBe('nats-uni')
    expect(server.lastConnectJson?.headers).toBe(true)

    const received: Array<{ subject: string; body: string; traceId?: string }> = []
    const sub = nc.subscribe('room.>')
    const consumeTask = (async () => {
      for await (const msg of sub) {
        received.push({
          subject: msg.subject,
          body: msg.string(),
          traceId: msg.headers?.get('x-trace-id'),
        })
        if (received.length === 1) {
          sub.unsubscribe()
        }
      }
    })()

    const hdrs = headers()
    hdrs.set('x-trace-id', 'trace-123')
    nc.publish('room.101.status', 'playing', { headers: hdrs })
    await nc.flush()
    await consumeTask

    expect(received).toEqual([
      {
        subject: 'room.101.status',
        body: 'playing',
        traceId: 'trace-123',
      },
    ])

    // 验证依赖 @nats-io/nuid 生成 Inbox 的 request-reply
    const replyMsg = await nc.request('echo.service', 'ping-ktv', { timeout: 2000 })
    expect(replyMsg.string()).toBe('echo:ping-ktv')

    await nc.drain()
    expect(nc.isClosed()).toBe(true)
    expect(server.closedByClient).toBe(true)
  })
})
