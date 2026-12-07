import { describe, expect, it } from 'vitest'
import { NatsUniError } from '../src/core/types'
import { normalizeWsUrl } from '../src/core/url'

describe('normalizeWsUrl', () => {
  it('规范化 wss/ws 与默认端口', () => {
    expect(normalizeWsUrl('wss://nats.example.com')).toBe('wss://nats.example.com:443/')
    expect(normalizeWsUrl('ws://nats.example.com')).toBe('ws://nats.example.com:80/')
    expect(normalizeWsUrl('wss://nats.example.com:8443/ws?token=abc')).toBe(
      'wss://nats.example.com:8443/ws?token=abc'
    )
  })

  it('转换 nats/tls/http/https 协议与裸主机格式', () => {
    expect(normalizeWsUrl('demo.nats.io')).toBe('wss://demo.nats.io:443/')
    expect(normalizeWsUrl('demo.nats.io:8080', undefined, false)).toBe('ws://demo.nats.io:8080/')
    expect(normalizeWsUrl('nats://127.0.0.1:8080')).toBe('ws://127.0.0.1:8080/')
    expect(normalizeWsUrl('tls://broker.local:8443')).toBe('wss://broker.local:8443/')
    expect(normalizeWsUrl('https://broker.local/nats')).toBe('wss://broker.local:443/nats')
    expect(normalizeWsUrl('http://broker.local/nats')).toBe('ws://broker.local:80/nats')
  })

  it('根据 gossip encrypted 参数强制覆盖协议', () => {
    expect(normalizeWsUrl('10.0.0.1:8443', true)).toBe('wss://10.0.0.1:8443/')
    expect(normalizeWsUrl('wss://10.0.0.1:8080', false)).toBe('ws://10.0.0.1:8080/')
  })

  it('空字符串或非法 URL 显式抛出 INVALID_URL', () => {
    expect(() => normalizeWsUrl('   ')).toThrowError(NatsUniError)
    try {
      normalizeWsUrl('   ')
    } catch (err) {
      expect((err as NatsUniError).code).toBe('INVALID_URL')
    }

    expect(() => normalizeWsUrl('http://[::1')).toThrowError(NatsUniError)
  })
})
