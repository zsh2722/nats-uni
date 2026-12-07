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
import { NatsUniError } from '../src/core/types'

describe('platform adapters', () => {
  it('createUniSocketAdapter 正确传递 complete 回调与握手选项', async () => {
    const sent: ArrayBuffer[] = []
    let capturedOpts: Parameters<UniGlobalLike['connectSocket']>[0] | undefined

    const fakeTask: UniSocketTask = {
      send({ data, success }) {
        sent.push(data as ArrayBuffer)
        success?.()
      },
      close() {},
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
  })

  it('createWxSocketAdapter 与 createWxRandomSource 适配微信小程序 API', async () => {
    const connectSocket = vi.fn((): WxSocketTask => ({
      send: ({ success }) => success?.(),
      close: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onClose: () => {},
      onError: () => {},
    }))

    const fakeWx: WxGlobalLike = {
      connectSocket,
      getRandomValues({ length, success }) {
        const bytes = new Uint8Array(length).fill(9)
        success?.({ randomValues: bytes.buffer })
      },
    }

    const wxAdapter = createWxSocketAdapter(fakeWx)
    expect(wxAdapter.name).toBe('wx')
    wxAdapter.connect({ url: 'wss://nats.example.com:443/' })
    expect(connectSocket).toHaveBeenCalledTimes(1)

    const randomSource = createWxRandomSource(fakeWx)
    const buf = await randomSource(16)
    expect(new Uint8Array(buf)).toHaveLength(16)
    expect(new Uint8Array(buf)[0]).toBe(9)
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
})
