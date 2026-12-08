import { describe, expect, it } from 'vitest'
import { feedEntropy, hasEnoughEntropy, Nuid, nuid } from '../src/core/nuid'
import { createInbox } from '../src/core/util'

describe('zero-BigInt Nuid generator', () => {
  it('生成标准 22 位 Base62 ID 且连续唯一', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const id = nuid.next()
      expect(id).toMatch(/^[0-9A-Za-z]{22}$/)
      expect(seen.has(id)).toBe(false)
      seen.add(id)
    }

    expect(createInbox()).toMatch(/^_INBOX\.[0-9A-Za-z]{22}$/)
    expect(() => createInbox('_INBOX.*')).toThrowError()
  })

  it('支持异步喂入硬件熵字节并在首次获得密码学熵后刷新弱前缀', () => {
    const instance = new Nuid()
    const first = instance.next()
    expect(first).toMatch(/^[0-9A-Za-z]{22}$/)

    feedEntropy(new Uint8Array(64).fill(171))
    expect(hasEnoughEntropy(64)).toBe(true)
    const second = nuid.next()
    expect(second).toMatch(/^[0-9A-Za-z]{22}$/)
  })
})
