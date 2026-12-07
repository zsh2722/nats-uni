import { describe, expect, it } from 'vitest'
import { decodeHeaders, encodeHeaders, headers } from '../src/core/headers'
import { Match } from '../src/core/types'

describe('NATS/1.0 headers', () => {
  it('支持大小写规范化读写、多值追加与编码解码往返', () => {
    const h = headers()
    h.set('x-trace-id', 'trace-001')
    h.append('x-tag', 'ktv')
    h.append('X-Tag', 'vip')

    expect(h.get('X-Trace-Id')).toBe('trace-001')
    expect(h.values('x-tag', Match.IgnoreCase)).toEqual(['ktv', 'vip'])
    expect(h.last('x-tag')).toBe('vip')

    const raw = encodeHeaders(h)
    const decoded = decodeHeaders(raw)
    expect(decoded.get('x-trace-id')).toBe('trace-001')
    expect(decoded.values('X-Tag')).toEqual(['ktv', 'vip'])
  })

  it('能正确解码 NATS 503 No Responders 状态头', () => {
    const raw = new TextEncoder().encode('NATS/1.0 503 No Responders\r\n\r\n')
    const decoded = decodeHeaders(raw)
    expect(decoded.code).toBe(503)
    expect(decoded.description).toBe('No Responders')
    expect(decoded.hasError).toBe(true)
  })
})
