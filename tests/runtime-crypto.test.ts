import { describe, expect, it, vi } from 'vitest'
import {
  assertStandardRuntime,
  hasNativeGetRandomValues,
  prepareCryptoEntropy,
} from '../src/core/runtime-crypto'
import { NatsUniError } from '../src/core/types'

function createFakeGlobal(initialCrypto?: unknown): typeof globalThis {
  return {
    TextEncoder,
    TextDecoder,
    URL,
    ...(initialCrypto !== undefined ? { crypto: initialCrypto } : {}),
  } as unknown as typeof globalThis
}

describe('runtime-crypto', () => {
  it('校验标准运行时接口存在时不抛错', () => {
    expect(() => assertStandardRuntime()).not.toThrow()
  })

  it('已有原生 crypto.getRandomValues 时零侵入保留原生实现', async () => {
    const nativeGetRandomValues = vi.fn(<T extends ArrayBufferView>(arr: T) => arr)
    const fakeGlobal = createFakeGlobal({ getRandomValues: nativeGetRandomValues })
    const source = vi.fn(async (len: number) => new Uint8Array(len).buffer)

    expect(hasNativeGetRandomValues(fakeGlobal)).toBe(true)
    await prepareCryptoEntropy(source, { poolSize: 64 }, fakeGlobal)

    expect(source).not.toHaveBeenCalled()
    expect((fakeGlobal as { crypto: Crypto }).crypto.getRandomValues).toBe(nativeGetRandomValues)
  })

  it('缺失原生 crypto 时预热熵池并支持各类整型 TypedArray 同步填充', async () => {
    let seq = 1
    const source = vi.fn(async (len: number) => {
      const buf = new Uint8Array(len)
      for (let i = 0; i < len; i++) {
        buf[i] = (seq++ % 255) + 1
      }
      return buf.buffer
    })

    const fakeGlobal = createFakeGlobal()
    expect(hasNativeGetRandomValues(fakeGlobal)).toBe(false)

    await prepareCryptoEntropy(source, { poolSize: 64, refillThreshold: 32 }, fakeGlobal)
    expect(source).toHaveBeenCalledTimes(1)
    expect(source).toHaveBeenCalledWith(64)

    const cryptoObj = (fakeGlobal as unknown as { crypto: Crypto }).crypto
    const u8 = new Uint8Array(12)
    const ret8 = cryptoObj.getRandomValues(u8)
    expect(ret8).toBe(u8)
    expect(u8.some((v) => v > 0)).toBe(true)

    const u32 = new Uint32Array(4)
    cryptoObj.getRandomValues(u32)
    expect(u32.some((v) => v > 0)).toBe(true)

    // 再消费 20 字节后低于 32 字节阈值，应触发后台异步补池
    cryptoObj.getRandomValues(new Uint8Array(20))
    await Promise.resolve()
    expect(source.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('遇到非整型视图类型时按 W3C 规范抛出 TypeError', async () => {
    const fakeGlobal = createFakeGlobal()
    await prepareCryptoEntropy(
      async (len) => new Uint8Array(len).fill(7).buffer,
      { poolSize: 32, refillThreshold: 8 },
      fakeGlobal
    )
    const cryptoObj = (fakeGlobal as unknown as { crypto: Crypto }).crypto
    expect(() => cryptoObj.getRandomValues(new Float32Array(2) as unknown as Uint8Array)).toThrow(
      TypeError
    )
    expect(() =>
      cryptoObj.getRandomValues(new DataView(new ArrayBuffer(8)) as unknown as Uint8Array)
    ).toThrow(TypeError)
  })

  it('熵池耗尽时显式抛出 CRYPTO_POOL_EXHAUSTED，绝不降级到 Math.random', async () => {
    const mathRandomSpy = vi.spyOn(Math, 'random')
    const fakeGlobal = createFakeGlobal()

    await prepareCryptoEntropy(
      async (len) => new Uint8Array(len).fill(42).buffer,
      { poolSize: 16, refillThreshold: 0 },
      fakeGlobal
    )

    const cryptoObj = (fakeGlobal as unknown as { crypto: Crypto }).crypto
    let thrown: unknown
    try {
      cryptoObj.getRandomValues(new Uint8Array(32))
    } catch (err) {
      thrown = err
    }

    expect(thrown).toBeInstanceOf(NatsUniError)
    expect((thrown as NatsUniError).code).toBe('CRYPTO_POOL_EXHAUSTED')
    expect(mathRandomSpy).not.toHaveBeenCalled()
    mathRandomSpy.mockRestore()
  })
})
