import { describe, expect, it } from 'vitest'
import { InvalidArgumentError } from '../src/core/errors'
import {
  canonicalMIMEHeaderKey,
  decodeHeaders,
  encodeHeaders,
  headers,
  MsgHdrsImpl,
} from '../src/core/headers'
import { Match } from '../src/core/types'

describe('NATS/1.0 headers (对齐 @nats-io/nats-core 3.5.0)', () => {
  it('默认采用 Match.Exact，并支持 CanonicalMIME / IgnoreCase 匹配与编码解码往返', () => {
    const h = headers()
    h.set('x-trace-id', 'trace-001')
    expect(h.get('x-trace-id')).toBe('trace-001')
    expect(h.get('X-Trace-Id')).toBe('')
    expect(h.get('X-Trace-Id', Match.CanonicalMIME)).toBe('')
    expect(h.get('X-Trace-Id', Match.IgnoreCase)).toBe('trace-001')

    h.set('x-norm', 'abc', Match.CanonicalMIME)
    expect(h.get('X-Norm')).toBe('abc')

    h.append('x-tag', 'ktv')
    h.append('X-Tag', 'vip', Match.IgnoreCase)
    expect(h.values('x-tag', Match.IgnoreCase)).toEqual(['ktv', 'vip'])
    expect(h.last('x-tag')).toBe('vip')

    const raw = encodeHeaders(h)
    const decoded = decodeHeaders(raw) as MsgHdrsImpl
    expect(decoded.get('x-trace-id')).toBe('trace-001')
    expect(decoded.values('X-Tag', Match.IgnoreCase)).toEqual(['ktv', 'vip'])
    expect(decoded.equals(h as MsgHdrsImpl)).toBe(true)
  })

  it('支持 toRecord / fromRecord / code 与 description 参数校验 / RFC822 非法键校验', () => {
    expect(() => headers(0, 'desc')).toThrowError(InvalidArgumentError)
    expect(() => headers(503, '')).toThrowError(InvalidArgumentError)
    expect(() => canonicalMIMEHeaderKey('Bad:Header')).toThrowError(InvalidArgumentError)
    expect(() => canonicalMIMEHeaderKey('Bad Header')).toThrowError(InvalidArgumentError)

    const h = MsgHdrsImpl.fromRecord({ 'X-Room': ['101', '102'], 'X-User': 'alice' })
    expect(h.toRecord()).toEqual({ 'X-Room': ['101', '102'], 'X-User': ['alice'] })
  })

  it('能正确解码 NATS 503 No Responders 状态头，并在无 description 时编码往返保留状态码', () => {
    const raw = new TextEncoder().encode('NATS/1.0 503 No Responders\r\n\r\n')
    const decoded = decodeHeaders(raw)
    expect(decoded.code).toBe(503)
    expect(decoded.description).toBe('No Responders')
    expect(decoded.hasError).toBe(true)

    const bareRaw = new TextEncoder().encode('NATS/1.0 503\r\n\r\n')
    const bareDecoded = decodeHeaders(bareRaw)
    expect(bareDecoded.code).toBe(503)
    expect(bareDecoded.description).toBe('')
    expect(bareDecoded.hasError).toBe(true)

    const reEncoded = decodeHeaders(encodeHeaders(bareDecoded))
    expect(reEncoded.code).toBe(503)
    expect(reEncoded.hasError).toBe(true)
  })
})
