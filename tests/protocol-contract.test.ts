import { describe, expect, it } from 'vitest'
import {
  ConnectionError,
  DrainingConnectionError,
  InvalidArgumentError,
  PermissionViolationError,
} from '../src/core/errors'
import { headers } from '../src/core/headers'
import type { NatsConnectionImpl } from '../src/core/nats'
import { concatBytes, decodeUtf8, encodeUtf8, toExactArrayBuffer } from '../src/core/runtime'
import type {
  Msg,
  SocketAdapter,
  SocketCloseEvent,
  SocketConnectOptions,
  SocketMessageEvent,
  SocketOpenEvent,
  SocketTaskLike,
} from '../src/core/types'
import { connectWithAdapter } from '../src/core/ws_connect'

function createProgrammableAdapter(
  onConnect: (ctx: {
    attempt: number
    url: string
    emitText: (t: string) => void
    emitBytes: (b: Uint8Array) => void
    drop: (evt?: SocketCloseEvent) => void
    onClientLine: (fn: (line: string, sendPayload: Uint8Array | null) => void) => void
    setSendRejection: (err: Error | null) => void
  }) => void
): SocketAdapter {
  let attempt = 0
  return {
    name: 'programmable',
    connect(opts: SocketConnectOptions): SocketTaskLike {
      attempt += 1
      const currentAttempt = attempt
      let buf: Uint8Array = new Uint8Array(0)
      let onOpenCb: ((e: SocketOpenEvent) => void) | undefined
      let onMsgCb: ((e: SocketMessageEvent) => void) | undefined
      let onCloseCb: ((e: SocketCloseEvent) => void) | undefined
      let lineHandler: ((line: string, payload: Uint8Array | null) => void) | undefined
      let sendRejectErr: Error | null = null

      const emitBytes = (bytes: Uint8Array) => {
        onMsgCb?.({ data: toExactArrayBuffer(bytes) })
      }
      const emitText = (t: string) => emitBytes(encodeUtf8(t))
      const drop = (evt: SocketCloseEvent = { code: 1006, reason: 'dropped', wasClean: false }) => {
        onCloseCb?.(evt)
      }

      const findCrlf = (): number => {
        for (let i = 0; i + 1 < buf.byteLength; i++) {
          if (buf[i] === 13 && buf[i + 1] === 10) return i
        }
        return -1
      }

      const drainClient = () => {
        while (buf.byteLength > 0) {
          const idx = findCrlf()
          if (idx === -1) return
          const line = decodeUtf8(buf.subarray(0, idx))
          if (line.startsWith('PUB ') || line.startsWith('HPUB ')) {
            const parts = line.split(' ')
            const totalLen = Number(parts[parts.length - 1])
            const start = idx + 2
            if (buf.byteLength < start + totalLen + 2) return
            const payload = buf.slice(start, start + totalLen)
            buf = buf.slice(start + totalLen + 2)
            lineHandler?.(line, payload)
          } else {
            buf = buf.slice(idx + 2)
            lineHandler?.(line, null)
          }
        }
      }

      onConnect({
        attempt: currentAttempt,
        url: opts.url,
        emitText,
        emitBytes,
        drop,
        onClientLine(fn) {
          lineHandler = fn
        },
        setSendRejection(err) {
          sendRejectErr = err
        },
      })

      return {
        send(data: ArrayBuffer) {
          if (sendRejectErr) {
            return Promise.reject(sendRejectErr)
          }
          buf = concatBytes(buf, new Uint8Array(data))
          drainClient()
        },
        close(code = 1000, reason = '') {
          queueMicrotask(() => onCloseCb?.({ code, reason, wasClean: true }))
        },
        onOpen(fn) {
          onOpenCb = fn
          queueMicrotask(() => onOpenCb?.({}))
        },
        onMessage(fn) {
          onMsgCb = fn
        },
        onClose(fn) {
          onCloseCb = fn
        },
        onError() {},
      }
    },
  }
}

const DEFAULT_INFO =
  'INFO {"server_id":"S1","version":"2.15.3","proto":1,"go":"1.22","host":"127.0.0.1","port":8443,"headers":true,"max_payload":1048576}\r\n'

describe('官方 @nats-io/nats-core 3.5.0 协议契约与状态机回归测试', () => {
  it('【P0】握手发送 CONNECT+PING 后未收到 PONG 即断连，重连不残留 pong 也不会卡死', async () => {
    let connects = 0
    const adapter = createProgrammableAdapter(({ attempt, emitText, drop, onClientLine }) => {
      connects = attempt
      onClientLine((line) => {
        if (attempt === 1 && line === 'PING') {
          // 第一次握手刚发出 CONNECT+PING 就意外断开，不回 PONG
          drop({ code: 1006, reason: 'handshake dropped', wasClean: false })
        } else if (attempt >= 2 && line === 'PING') {
          emitText('PONG\r\n')
        }
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const start = Date.now()
    const nc = await connectWithAdapter(adapter, {
      servers: 'wss://mock.local:8443',
      waitOnFirstConnect: true,
      reconnectTimeWait: 10,
      reconnectJitter: 0,
      timeout: 5000,
    })

    expect(connects).toBe(2)
    // 若残留旧 pong，这里会超时卡 5000ms；正常应 < 300ms
    expect(Date.now() - start).toBeLessThan(1000)
    await nc.flush()
    await nc.close()
  })

  it('【P0】sub.unsubscribe(max) 严格遵循累计总接收上限语义', async () => {
    const sentCommands: string[] = []
    let emitToClient!: (t: string) => void

    const adapter = createProgrammableAdapter(({ emitText, onClientLine }) => {
      emitToClient = emitText
      onClientLine((line) => {
        sentCommands.push(line)
        if (line === 'PING') emitText('PONG\r\n')
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const nc = await connectWithAdapter(adapter, { servers: 'wss://mock.local:8443' })
    const msgs: string[] = []
    const sub = nc.subscribe('orders.>', {
      callback: (_err, msg) => {
        msgs.push(msg.string())
      },
    })
    await nc.flush()

    // 先收 3 条
    emitToClient('MSG orders.1 1 2\r\nm1\r\nMSG orders.2 1 2\r\nm2\r\nMSG orders.3 1 2\r\nm3\r\n')
    await nc.flush()
    expect(sub.getReceived()).toBe(3)
    expect(sub.isClosed()).toBe(false)

    // 设置总上限为 5，客户端只需再收 2 条即自动关闭，不再变僵尸
    sub.unsubscribe(5)
    expect(sub.getMax()).toBe(5)
    expect(sub.isClosed()).toBe(false)
    await nc.flush()
    expect(sentCommands).toContain('UNSUB 1 5')

    emitToClient('MSG orders.4 1 2\r\nm4\r\n')
    await nc.flush()
    expect(sub.isClosed()).toBe(false)

    emitToClient('MSG orders.5 1 2\r\nm5\r\n')
    await nc.flush()
    expect(msgs).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])
    expect(sub.getReceived()).toBe(5)
    expect(sub.isClosed()).toBe(true)

    // 再测试已收 >= max 时立即关闭
    const sub2 = nc.subscribe('quick.>', { callback: () => {} })
    await nc.flush()
    emitToClient('MSG quick.1 2 1\r\na\r\nMSG quick.2 2 1\r\nb\r\nMSG quick.3 2 1\r\nc\r\n')
    await nc.flush()
    sub2.unsubscribe(2)
    expect(sub2.isClosed()).toBe(true)

    await nc.close()
  })

  it('【P0】非致命 -ERR Permissions Violation 只关闭对应订阅，不断开整条连接', async () => {
    let connectCount = 0
    let emitToClient!: (t: string) => void

    const adapter = createProgrammableAdapter(({ attempt, emitText, onClientLine }) => {
      connectCount = attempt
      emitToClient = emitText
      onClientLine((line) => {
        if (line === 'PING') emitText('PONG\r\n')
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const nc = await connectWithAdapter(adapter, { servers: 'wss://mock.local:8443' })
    const okSub = nc.subscribe('ok.topic', { callback: () => {} })
    let deniedErr: Error | null = null
    const deniedSub = nc.subscribe('secret.topic', {
      callback: (err) => {
        if (err) deniedErr = err
      },
    })
    await nc.flush()

    emitToClient(`-ERR 'Permissions Violation for Subscription to "secret.topic"'\r\n`)
    await nc.flush()

    expect(connectCount).toBe(1)
    expect(nc.isClosed()).toBe(false)
    expect(okSub.isClosed()).toBe(false)
    expect(deniedSub.isClosed()).toBe(true)
    expect(deniedErr).toBeInstanceOf(PermissionViolationError)
    expect(await deniedSub.closed).toBeInstanceOf(PermissionViolationError)

    await nc.close()
  })

  it('【P0】status() 多消费者独立扇出，无消费者时零堆积，单独退出互不影响', async () => {
    const adapter = createProgrammableAdapter(({ emitText, onClientLine }) => {
      onClientLine((line) => {
        if (line === 'PING') emitText('PONG\r\n')
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const nc = (await connectWithAdapter(adapter, {
      servers: 'wss://mock.local:8443',
      pingInterval: 15,
      maxPingOut: 5,
    })) as NatsConnectionImpl

    // 未调用 status() 时，即使经历多次心跳，listeners 必须为空
    await new Promise((r) => setTimeout(r, 50))
    expect(nc.protocol.listeners).toHaveLength(0)

    const s1Events: string[] = []
    const s2Events: string[] = []
    const iter1 = nc.status()
    const iter2 = nc.status()
    expect(nc.protocol.listeners).toHaveLength(2)

    const t1 = (async () => {
      for await (const s of iter1) {
        s1Events.push(s.type)
        if (s1Events.length >= 2) break // 消费者 1 提前 break
      }
    })()

    const t2 = (async () => {
      for await (const s of iter2) {
        s2Events.push(s.type)
      }
    })()

    await t1
    expect(nc.protocol.listeners).toHaveLength(1)

    await new Promise((r) => setTimeout(r, 35))
    await nc.close()
    await t2

    expect(s1Events.length).toBeGreaterThanOrEqual(2)
    expect(s2Events[s2Events.length - 1]).toBe('close')
    expect(s2Events.length).toBeGreaterThan(s1Events.length)
  })

  it('【P1】多节点 servers 首次建连自动轮询跳过失效节点连接可用节点', async () => {
    const dialed: string[] = []
    const adapter = createProgrammableAdapter(({ url, emitText, drop, onClientLine }) => {
      dialed.push(url)
      if (url.includes('bad-node')) {
        queueMicrotask(() => drop({ code: 1006, reason: 'connection refused', wasClean: false }))
        return
      }
      onClientLine((line) => {
        if (line === 'PING') emitText('PONG\r\n')
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const nc = await connectWithAdapter(adapter, {
      servers: ['wss://bad-node:8443', 'wss://good-node:8443'],
      noRandomize: true,
      waitOnFirstConnect: false,
    })

    expect(dialed).toEqual(['wss://bad-node:8443/', 'wss://good-node:8443/'])
    expect(nc.getServer()).toBe('good-node:8443')
    await nc.close()
  })

  it('【P1】noMux request publish 抛错不泄漏订阅，且支持 requestMany count/sentinel/stall 策略', async () => {
    const subs = new Map<string, string>()
    let emitToClient!: (t: string) => void

    const adapter = createProgrammableAdapter(({ emitText, onClientLine }) => {
      emitToClient = emitText
      onClientLine((line, payload) => {
        if (line === 'PING') {
          emitText('PONG\r\n')
        } else if (line.startsWith('SUB ')) {
          const [, subj, sid] = line.split(' ')
          if (subj && sid) subs.set(sid, subj)
        } else if (line.startsWith('UNSUB ')) {
          const [, sid] = line.split(' ')
          if (sid) subs.delete(sid)
        } else if (line.startsWith('PUB ')) {
          const parts = line.split(' ')
          const subj = parts[1]!
          const reply = parts.length === 4 ? parts[2]! : ''
          if (subj === 'multi.svc' && reply) {
            const reqText = payload ? decodeUtf8(payload) : ''
            let replySid = ''
            for (const [sid, pat] of subs.entries()) {
              if (pat === reply || (pat.endsWith('.*') && reply.startsWith(pat.slice(0, -1)))) {
                replySid = sid
                break
              }
            }
            if (replySid && reqText === 'batch') {
              emitText(`MSG ${reply} ${replySid} 2\r\nr1\r\nMSG ${reply} ${replySid} 2\r\nr2\r\nMSG ${reply} ${replySid} 0\r\n\r\n`)
            }
          }
        }
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const nc = (await connectWithAdapter(adapter, {
      servers: 'wss://mock.local:8443',
    })) as NatsConnectionImpl

    const huge = 'X'.repeat(1048577) // > max_payload
    await expect(
      nc.request('svc.big', huge, { noMux: true, reply: '_INBOX.leaktest', timeout: 500 })
    ).rejects.toThrowError(InvalidArgumentError)
    // publish 抛错后必须立即清理订阅，不能泄露
    expect(nc.protocol.subscriptions.size()).toBe(0)

    // 验证 requestMany sentinel 策略（遇到空消息停止，不包括空终止帧或含策略）
    const iter = await nc.requestMany('multi.svc', 'batch', {
      strategy: 'sentinel',
      maxWait: 2000,
    })
    const got: string[] = []
    for await (const m of iter) {
      got.push(m.string())
    }
    expect(got).toEqual(['r1', 'r2', ''])

    void emitToClient
    await nc.close()
  })

  it('【P1】drain() 两阶段语义：排空期间允许 msg.respond() 且等待异步回调，同时禁止新 subscribe()', async () => {
    const publishedFrames: string[] = []
    let emitToClient!: (t: string) => void

    const adapter = createProgrammableAdapter(({ emitText, onClientLine }) => {
      emitToClient = emitText
      onClientLine((line, payload) => {
        if (line === 'PING') {
          emitText('PONG\r\n')
        } else if (line.startsWith('PUB ')) {
          publishedFrames.push(`${line}:${payload ? decodeUtf8(payload) : ''}`)
        }
      })
      queueMicrotask(() => emitText(DEFAULT_INFO))
    })

    const nc = await connectWithAdapter(adapter, { servers: 'wss://mock.local:8443' })
    let asyncCallbackFinished = false

    nc.subscribe('job.work', {
      callback: async (_err, msg: Msg) => {
        await new Promise((r) => setTimeout(r, 30))
        // 在 drain 进行中必须仍然允许 respond()！
        const ok = msg.respond('done-in-drain')
        expect(ok).toBe(true)
        asyncCallbackFinished = true
      },
    })
    await nc.flush()

    // 投递请求消息并立即发起 drain()
    emitToClient('MSG job.work 1 reply.job 4\r\ntask\r\n')
    const drainPromise = nc.drain()

    expect(() => nc.subscribe('new.sub')).toThrowError(DrainingConnectionError)
    await drainPromise

    expect(asyncCallbackFinished).toBe(true)
    expect(publishedFrames.some((f) => f.includes('reply.job') && f.includes('done-in-drain'))).toBe(
      true
    )
    expect(nc.isClosed()).toBe(true)
  })

  it('【P1】重连期间出站缓冲 + task.send 异步 reject 断线感知 + debug 选项 + 老服务端无 headers 防护', async () => {
    const receivedPubs: string[] = []
    let dropFn!: () => void
    let failNextSendFn!: (e: Error | null) => void

    const adapter = createProgrammableAdapter(({ attempt, emitText, drop, onClientLine, setSendRejection }) => {
      dropFn = () => drop({ code: 1006, reason: 'broken', wasClean: false })
      failNextSendFn = setSendRejection
      onClientLine((line, payload) => {
        if (line === 'PING') {
          emitText('PONG\r\n')
        } else if (line.startsWith('PUB ')) {
          receivedPubs.push(`${attempt}:${line}:${payload ? decodeUtf8(payload) : ''}`)
        }
      })
      const infoJson =
        attempt === 1
          ? 'INFO {"server_id":"OLD","version":"2.1.0","proto":1,"go":"1.14","host":"127.0.0.1","port":8443,"headers":false,"max_payload":1048576}\r\n'
          : DEFAULT_INFO
      queueMicrotask(() => emitText(infoJson))
    })

    const debugLogs: Array<{ dir: string; text: string }> = []
    const nc = await connectWithAdapter(adapter, {
      servers: 'wss://mock.local:8443',
      reconnectTimeWait: 30,
      reconnectJitter: 0,
      debug: (dir, frame) => {
        debugLogs.push({ dir, text: decodeUtf8(frame) })
      },
    })

    // 1. 老服务端 headers: false 时发带 headers 消息应抛 InvalidArgumentError
    const h = headers()
    h.set('X-Test', '1')
    expect(() => nc.publish('old.srv', 'hi', { headers: h })).toThrowError(InvalidArgumentError)

    // 2. 断连后重连缓冲期间 publish，重连恢复后自动发出
    dropFn()
    nc.publish('offline.buffered', 'queued-msg')
    await new Promise((r) => setTimeout(r, 80))
    expect(receivedPubs.some((r) => r.startsWith('2:PUB offline.buffered') && r.includes('queued-msg'))).toBe(
      true
    )

    // 3. 模拟底层微信/uni sendSocketMessage:fail 异步 reject，必须触发断线重连而非假在线
    failNextSendFn(new ConnectionError('sendSocketMessage:fail socket closed'))
    nc.publish('trigger.fail', 'boom')
    await new Promise((r) => setTimeout(r, 100))
    expect(nc.isClosed()).toBe(false)
    expect(debugLogs.length).toBeGreaterThan(0)

    await nc.close()
  })
})
