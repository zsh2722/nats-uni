import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  decodeUtf8,
  encodeUtf8,
  isArrayBuffer,
  isUint8ArrayLike,
  toExactArrayBuffer,
  toUint8Array,
} from '../src/core/binary'
import { NatsUniError } from '../src/core/errors'

describe('cross-realm binary utilities', () => {
  it('能正确识别来自另一个 vm Realm 的 ArrayBuffer 和 Uint8Array', () => {
    const foreignCtx = vm.createContext({})
    const foreignAb = vm.runInContext('new Uint8Array([72, 101, 108, 108, 111]).buffer', foreignCtx)
    const foreignU8 = vm.runInContext('new Uint8Array([87, 111, 114, 108, 100])', foreignCtx)

    // 确认在当前 Realm 中原生的 instanceof 为 false（复现微信小程序跨上下文场景）
    expect(foreignAb instanceof ArrayBuffer).toBe(false)
    expect(foreignU8 instanceof Uint8Array).toBe(false)

    // 而跨 Realm 安全检测必须全部准确识别
    expect(isArrayBuffer(foreignAb)).toBe(true)
    expect(isUint8ArrayLike(foreignU8)).toBe(true)

    expect(decodeUtf8(toUint8Array(foreignAb))).toBe('Hello')
    expect(decodeUtf8(toUint8Array(foreignU8))).toBe('World')
  })

  it('toExactArrayBuffer 严格按 byteOffset/byteLength 切片并产出当前 Realm ArrayBuffer', () => {
    const backing = new Uint8Array([99, 99, 80, 73, 78, 71, 13, 10, 88])
    const sub = backing.subarray(2, 8)
    const exact = toExactArrayBuffer(sub)

    expect(exact instanceof ArrayBuffer).toBe(true)
    expect(exact.byteLength).toBe(6)
    expect(decodeUtf8(new Uint8Array(exact))).toBe('PING\r\n')
  })

  it('encodeUtf8 / decodeUtf8 准确处理中文与 Emoji 多字节序列', () => {
    const sample = '你好 NATS 🎤🎵🎉'
    const encoded = encodeUtf8(sample)
    expect(decodeUtf8(encoded)).toBe(sample)
  })

  it('传入非法类型时抛出 INVALID_ARGUMENT', () => {
    expect(() => toUint8Array(12345)).toThrowError(NatsUniError)
  })
})
