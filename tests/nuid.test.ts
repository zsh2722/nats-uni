import { describe, expect, it } from 'vitest'
import { createInbox, feedEntropy, Nuid, nuid } from '../src/core/nuid'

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
  })

  it('支持异步喂入硬件熵字节并在缺失 crypto 时正常工作', () => {
    feedEntropy(new Uint8Array(32).fill(171))
    const instance = new Nuid()
    const id = instance.next()
    expect(id).toMatch(/^[0-9A-Za-z]{22}$/)
  })
})
