import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  createUniSocketAdapter,
  getUniRuntime,
  type UniGlobalLike,
  type UniSocketTask,
} from '../src/adapters/uni'
import {
  createWxRandomSource,
  createWxSocketAdapter,
  getWxRuntime,
  type WxGlobalLike,
  type WxSocketTask,
} from '../src/adapters/wx'
import { NatsUniError } from '../src/core/errors'
import { encodeUtf8, toExactArrayBuffer } from '../src/core/runtime'
import { connect as indexConnect, wsconnect as indexWsConnect } from '../src/index'
import { connect as uniConnect, wsconnect as uniWsConnect } from '../src/uni'
import { connect as webConnect, wsconnect as webWsConnect } from '../src/web'
import { connect as wxConnect, wsconnect as wxWsConnect } from '../src/wx'

describe('platform adapters & entry parity', () => {
  it('四个入口均导出一致的 connect / wsconnect', () => {
    expect(indexWsConnect).toBe(indexConnect)
    expect(webWsConnect).toBe(webConnect)
    expect(uniWsConnect).toBe(uniConnect)
    expect(wxWsConnect).toBe(wxConnect)
  })

  it('createUniSocketAdapter 正确传递 complete 回调与握手选项', async () => {
    const sent: ArrayBuffer[] = []
    let capturedOpts: Parameters<UniGlobalLike['connectSocket']>[0] | undefined
    let capturedCloseFail: ((err: unknown) => void) | undefined

    const fakeTask: UniSocketTask = {
      send({ data, success }) {
        sent.push(data as ArrayBuffer)
        success?.()
      },
      close(opts) {
        capturedCloseFail = opts?.fail
      },
      onOpen() {},
      onMessage() {},
      onClose() {},
      onError() {},
    }

    const fakeUni: UniGlobalLike = {
      connectSocket(opts) {
        capturedOpts = opts
        return fakeTask
      },
    }

    const adapter = createUniSocketAdapter(fakeUni)
    expect(adapter.name).toBe('uni')

    const task = adapter.connect({
      url: 'wss://nats.example.com:443/',
      headers: { 'X-App': 'ktv' },
      protocols: ['nats'],
      timeout: 5000,
    })

    expect(typeof capturedOpts?.complete).toBe('function')
    expect(capturedOpts?.header).toEqual({ 'X-App': 'ktv' })
    expect(capturedOpts?.protocols).toEqual(['nats'])
    expect(capturedOpts?.timeout).toBe(5000)

    const buf = new Uint8Array([1, 2, 3]).buffer
    await task.send(buf)
    expect(sent).toEqual([buf])
    task.close(1000, 'bye')
    expect(typeof capturedCloseFail).toBe('function')
  })

  it('纯浏览器 H5 下即使存在 uni 全局也优先使用原生 WebSocket 适配器，微信浏览器存在 jweixin wx 对象时同样优先原生 WebSocket', async () => {
    const uniConnectSpy = vi.fn()
    const wsInstances: Array<{ url: string; binaryType: string }> = []

    class MockWebSocket {
      binaryType = 'blob'
      url: string
      onopen: (() => void) | null = null
      onmessage: ((e: { data: ArrayBuffer }) => void) | null = null
      onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null
      onerror: ((e: Event) => void) | null = null

      constructor(url: string) {
        this.url = url
        wsInstances.push(this)
        queueMicrotask(() => {
          this.onopen?.()
          this.onmessage?.({
            data: toExactArrayBuffer(
              encodeUtf8(
                'INFO {"server_id":"H5","version":"2.10.0","proto":1,"go":"1.22","host":"127.0.0.1","port":8443,"headers":true,"max_payload":1048576}\r\n'
              )
            ),
          })
        })
      }

      send(data: ArrayBuffer) {
        const txt = new TextDecoder().decode(new Uint8Array(data))
        if (txt.includes('PING\r\n')) {
          queueMicrotask(() => {
            this.onmessage?.({ data: toExactArrayBuffer(encodeUtf8('PONG\r\n')) })
          })
        }
      }

      close() {
        queueMicrotask(() => {
          this.onclose?.({ code: 1000, reason: '', wasClean: true })
        })
      }
    }

    const g = globalThis as Record<string, unknown>
    const origWindow = g.window
    const origDoc = g.document
    const origWs = g.WebSocket
    const origUni = g.uni
    const origWx = g.wx

    try {
      g.window = g
      g.document = {}
      g.WebSocket = MockWebSocket
      g.uni = { connectSocket: uniConnectSpy }
      g.wx = { config: vi.fn() }

      const nc = await indexConnect({ servers: 'wss://h5.example.com:8443' })
      expect(uniConnectSpy).not.toHaveBeenCalled()
      expect(wsInstances).toHaveLength(1)
      expect(wsInstances[0]!.binaryType).toBe('arraybuffer')
      await nc.close()
    } finally {
      g.window = origWindow
      g.document = origDoc
      g.WebSocket = origWs
      g.uni = origUni
      g.wx = origWx
    }
  })

  it('createWxRandomSource 能兼容微信跨 Realm 返回的 ArrayBuffer', async () => {
    const mainRealm = vm.createContext({})
    const foreignRandomAb = vm.runInContext(
      'new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11, 12, 13, 14, 15, 16]).buffer',
      mainRealm
    ) as ArrayBuffer

    expect(foreignRandomAb instanceof ArrayBuffer).toBe(false)

    let wxCloseFail: ((err: unknown) => void) | undefined
    const connectSocket = vi.fn((): WxSocketTask => ({
      send: ({ success }) => success?.(),
      close: (opts) => {
        wxCloseFail = opts?.fail
      },
      onOpen: () => {},
      onMessage: () => {},
      onClose: () => {},
      onError: () => {},
    }))

    const fakeWx: WxGlobalLike = {
      connectSocket,
      getRandomValues({ success }) {
        success?.({ randomValues: foreignRandomAb })
      },
    }

    const wxAdapter = createWxSocketAdapter(fakeWx)
    expect(wxAdapter.name).toBe('wx')
    const wxTask = wxAdapter.connect({ url: 'wss://nats.example.com:443/' })
    expect(connectSocket).toHaveBeenCalledTimes(1)
    wxTask.close(1000, 'done')
    expect(typeof wxCloseFail).toBe('function')

    const randomSource = createWxRandomSource(fakeWx)
    const out = await randomSource(16)
    expect(Array.from(new Uint8Array(out))).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11, 12, 13, 14, 15, 16])
  })

  it('缺少 wx.getRandomValues 时显式抛出 CRYPTO_UNAVAILABLE', () => {
    const fakeWxNoRandom: WxGlobalLike = {
      connectSocket: () => ({
        send: () => {},
        close: () => {},
        onOpen: () => {},
        onMessage: () => {},
        onClose: () => {},
        onError: () => {},
      }),
    }

    expect(() => createWxRandomSource(fakeWxNoRandom)).toThrowError(NatsUniError)
  })

  it('缺少 uni/wx 全局运行时或通过 getUniRuntime/getWxRuntime 检测不到时抛出 UNSUPPORTED_RUNTIME', () => {
    expect(getUniRuntime()).toBeUndefined()
    expect(getWxRuntime()).toBeUndefined()

    const customUni = { connectSocket: vi.fn() } as unknown as UniGlobalLike
    const customWx = { connectSocket: vi.fn() } as unknown as WxGlobalLike
    expect(getUniRuntime(customUni)).toBe(customUni)
    expect(getWxRuntime(customWx)).toBe(customWx)

    expect(() => createUniSocketAdapter()).toThrowError(NatsUniError)
    expect(() => createWxSocketAdapter()).toThrowError(NatsUniError)
  })

  it('无全局 WebSocket/uni/wx 时通过 nats-uni 与 nats-uni/web 传入 opts.wsFactory 可正常建连', async () => {
    const createMockSocket = (url: string) => {
      const ws = {
        binaryType: 'blob',
        url,
        onopen: null as (() => void) | null,
        onmessage: null as ((e: { data: ArrayBuffer }) => void) | null,
        onclose: null as ((e: { code: number; reason: string; wasClean: boolean }) => void) | null,
        onerror: null as ((e: Event) => void) | null,
        send(data: ArrayBuffer) {
          const txt = new TextDecoder().decode(new Uint8Array(data))
          if (txt.includes('PING\r\n')) {
            queueMicrotask(() => {
              ws.onmessage?.({ data: toExactArrayBuffer(encodeUtf8('PONG\r\n')) })
            })
          }
        },
        close() {
          queueMicrotask(() => {
            ws.onclose?.({ code: 1000, reason: '', wasClean: true })
          })
        },
      }
      setTimeout(() => {
        ws.onopen?.()
        ws.onmessage?.({
          data: toExactArrayBuffer(
            encodeUtf8(
              'INFO {"server_id":"WSF","version":"2.15.3","proto":1,"go":"1.22","host":"127.0.0.1","port":8443,"headers":true,"max_payload":1048576}\r\n'
            )
          ),
        })
      }, 0)
      return ws as unknown as WebSocket
    }

    const g = globalThis as Record<string, unknown>
    const origWs = g.WebSocket
    const origUni = g.uni
    const origWx = g.wx
    try {
      g.WebSocket = undefined
      g.uni = undefined
      g.wx = undefined

      const factory = vi.fn(async (url: string) => ({ socket: createMockSocket(url) }))
      const ncWeb = await webConnect({ servers: 'wss://wsf-web.local:8443', wsFactory: factory })
      await ncWeb.flush()
      await ncWeb.close()

      const ncIndex = await indexConnect({ servers: 'wss://wsf-idx.local:8443', wsFactory: factory })
      await ncIndex.flush()
      await ncIndex.close()

      expect(factory).toHaveBeenCalledTimes(2)
    } finally {
      g.WebSocket = origWs
      g.uni = origUni
      g.wx = origWx
    }
  })
})
