import { describe, expect, it } from 'vitest'
import { ConnectionError, NatsUniError } from '../src/core/errors'
import { normalizeWsUrl, parseWsUrl, validateWssOnly } from '../src/core/url'

describe('pure RFC3986 parseWsUrl / normalizeWsUrl', () => {
  it('规范化 wss/ws 与默认端口', () => {
    expect(normalizeWsUrl('wss://nats.example.com')).toBe('wss://nats.example.com:443/')
    expect(normalizeWsUrl('ws://nats.example.com')).toBe('ws://nats.example.com:80/')
    expect(normalizeWsUrl('wss://nats.example.com:8443/ws?token=abc')).toBe(
      'wss://nats.example.com:8443/ws?token=abc'
    )
    expect(normalizeWsUrl('wss://soslink.ktvsky.com:7222')).toBe('wss://soslink.ktvsky.com:7222/')
  })

  it('转换 nats/tls/http/https 协议与 IPv6 / 裸主机格式', () => {
    expect(normalizeWsUrl('demo.nats.io')).toBe('wss://demo.nats.io:443/')
    expect(normalizeWsUrl('demo.nats.io:8080', undefined, false)).toBe('ws://demo.nats.io:8080/')
    expect(normalizeWsUrl('nats://127.0.0.1:8080')).toBe('ws://127.0.0.1:8080/')
    expect(normalizeWsUrl('tls://broker.local:8443')).toBe('wss://broker.local:8443/')
    expect(normalizeWsUrl('https://broker.local/nats')).toBe('wss://broker.local:443/nats')
    expect(normalizeWsUrl('http://broker.local/nats')).toBe('ws://broker.local:80/nats')
    expect(parseWsUrl('wss://[::1]:8443/nats').hostname).toBe('[::1]')
  })

  it('根据 gossip encrypted 参数强制覆盖协议并校验 wssOnly', () => {
    expect(normalizeWsUrl('10.0.0.1:8443', true)).toBe('wss://10.0.0.1:8443/')
    expect(normalizeWsUrl('wss://10.0.0.1:8080', false)).toBe('ws://10.0.0.1:8080/')
    expect(() => validateWssOnly('ws://127.0.0.1:8080', true)).toThrowError(ConnectionError)
    expect(() => validateWssOnly('wss://127.0.0.1:8443', null)).toThrowError(ConnectionError)
  })

  it('空字符串或非法 URL/端口显式抛出 INVALID_URL', () => {
    expect(() => normalizeWsUrl('   ')).toThrowError(NatsUniError)
    expect(() => normalizeWsUrl('http://[::1')).toThrowError(NatsUniError)
    expect(() => normalizeWsUrl('wss://host:99999')).toThrowError(NatsUniError)
  })
})
