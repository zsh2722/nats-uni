import { describe, expect, it } from 'vitest'
import type { ConnectionOptions, Server } from '@nats-io/nats-core'
import { SocketAdapterTransport } from '../src/core/transport'
import type {
  SocketAdapter,
  SocketCloseEvent,
  SocketErrorEvent,
  SocketMessageEvent,
  SocketOpenEvent,
  SocketTaskLike,
} from '../src/core/types'

function createMockServer(src = 'wss://nats.example.test:443/'): Server {
  return {
    hostname: 'nats.example.test',
    port: 443,
    listen: 'nats.example.test:443',
    src,
    tlsName: 'nats.example.test',
    reconnects: 0,
    lastConnect: Date.now(),
    gossiped: false,
    didConnect: false,
  }
}

function createHarness() {
  const sentBuffers: ArrayBuffer[] = []
  let onOpenFn: ((e: SocketOpenEvent) => void) | undefined
  let onMessageFn: ((e: SocketMessageEvent) => void) | undefined
  let onCloseFn: ((e: SocketCloseEvent) => void) | undefined
  let onErrorFn: ((e: SocketErrorEvent) => void) | undefined
  let closeCalls = 0

  const task: SocketTaskLike = {
    send(data: ArrayBuffer) {
      sentBuffers.push(data)
    },
    close() {
      closeCalls += 1
      queueMicrotask(() => onCloseFn?.({ code: 1000, reason: '', wasClean: true }))
    },
    onOpen(fn) {
      onOpenFn = fn
    },
    onMessage(fn) {
      onMessageFn = fn
    },
    onClose(fn) {
      onCloseFn = fn
    },
    onError(fn) {
      onErrorFn = fn
    },
  }

  const adapter: SocketAdapter = {
    name: 'mock',
    connect() {
      return task
    },
  }

  return {
    adapter,
    sentBuffers,
    get closeCalls() {
      return closeCalls
    },
    emitOpen() {
      onOpenFn?.({})
    },
    emitMessage(data: ArrayBuffer | Uint8Array | string) {
      onMessageFn?.({ data })
    },
    emitClose(evt: SocketCloseEvent) {
      onCloseFn?.(evt)
    },
    emitError(evt: SocketErrorEvent) {
      onErrorFn?.(evt)
    },
  }
}

describe('SocketAdapterTransport', () => {
  it('收到服务端 INFO 后完成建连，并在 send 时精确切片 subarray 缓冲区', async () => {
    const h = createHarness()
    const transport = new SocketAdapterTransport(h.adapter)

    const connectPromise = transport.connect(createMockServer(), {} as ConnectionOptions)
    h.emitOpen()

    const infoPayload = new TextEncoder().encode(
      'INFO {"server_id":"S1","version":"2.10.0","proto":1,"go":"1.22","host":"0.0.0.0","port":4222,"headers":true,"max_payload":1048576}\r\n'
    )
    h.emitMessage(infoPayload.buffer)

    await connectPromise
    expect(transport.isEncrypted()).toBe(true)

    // 构造带前后脏字节的底层共享缓冲区，验证 send 只发出切片内容
    const backing = new Uint8Array([99, 99, 80, 73, 78, 71, 13, 10, 88, 88])
    const frame = backing.subarray(2, 8) // "PING\r\n"
    transport.send(frame)

    expect(h.sentBuffers).toHaveLength(1)
    expect(new TextDecoder().decode(h.sentBuffers[0])).toBe('PING\r\n')

    const iterator = transport[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.done).toBe(false)
    expect(new TextDecoder().decode(first.value)).toBe(new TextDecoder().decode(infoPayload))

    await transport.close()
    expect(transport.isClosed).toBe(true)
    expect(h.closeCalls).toBe(1)
  })

  it('建连后发生底层错误会触发断线错误并终止 closed()', async () => {
    const h = createHarness()
    const transport = new SocketAdapterTransport(h.adapter)

    const connectPromise = transport.connect(createMockServer('ws://localhost:8080/'), {} as ConnectionOptions)
    h.emitOpen()
    h.emitMessage(
      new TextEncoder().encode(
        'INFO {"server_id":"S1","version":"2.10.0","proto":1,"go":"1.22","host":"0.0.0.0","port":4222,"max_payload":1048576}\r\n'
      ).buffer
    )
    await connectPromise
    expect(transport.isEncrypted()).toBe(false)

    const closedPromise = transport.closed()
    h.emitError({ errMsg: 'network broken' })

    const err = await closedPromise
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('network broken')
    expect(transport.isClosed).toBe(true)
  })

  it('重复调用 close/disconnect/discard 时幂等，不会引发异步关闭死循环', async () => {
    const h = createHarness()
    const transport = new SocketAdapterTransport(h.adapter)

    const connectPromise = transport.connect(createMockServer(), {} as ConnectionOptions)
    h.emitOpen()
    h.emitMessage(
      new TextEncoder().encode(
        'INFO {"server_id":"S1","version":"2.10.0","proto":1,"go":"1.22","host":"0.0.0.0","port":4222,"max_payload":1048576}\r\n'
      ).buffer
    )
    await connectPromise

    await Promise.all([transport.close(), transport.close()])
    transport.disconnect()
    transport.discard()

    expect(h.closeCalls).toBe(1)
    expect(transport.isClosed).toBe(true)
  })
})
