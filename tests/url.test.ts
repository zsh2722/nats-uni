import { describe, expect, it } from 'vitest'
import { InvalidArgumentError, NatsUniError } from '../src/core/errors'
import {
  applyWssOnly,
  hostPort,
  normalizeWsUrl,
  parseWsUrl,
  validateWssOnly,
  wsUrlParseFn,
} from '../src/core/url'

describe('pure RFC3986 parseWsUrl / wsUrlParseFn / hostPort', () => {
  it('规范化 wss/ws 与默认端口', () => {
    expect(wsUrlParseFn('wss://nats.example.com')).toBe('wss://nats.example.com:443/')
    expect(wsUrlParseFn('ws://nats.example.com')).toBe('ws://nats.example.com:80/')
    expect(wsUrlParseFn('wss://nats.example.com:8443/ws?token=abc')).toBe(
      'wss://nats.example.com:8443/ws?token=abc'
    )
    expect(normalizeWsUrl('wss://soslink.ktvsky.com:7222')).toBe('wss://soslink.ktvsky.com:7222/')
  })

  it('转换 nats/tls/http/https 协议与 IPv6 / 裸主机格式，并提取内嵌凭据', () => {
    expect(wsUrlParseFn('demo.nats.io')).toBe('wss://demo.nats.io:443/')
    expect(wsUrlParseFn('demo.nats.io:8080', undefined, false)).toBe('ws://demo.nats.io:8080/')
    expect(wsUrlParseFn('nats://127.0.0.1:8080')).toBe('ws://127.0.0.1:8080/')
    expect(wsUrlParseFn('tls://broker.local:8443')).toBe('wss://broker.local:8443/')
    expect(wsUrlParseFn('https://broker.local/nats')).toBe('wss://broker.local:443/nats')
    expect(wsUrlParseFn('http://broker.local/nats')).toBe('ws://broker.local:80/nats')

    const ipv6 = parseWsUrl('wss://[::1]:8443/nats')
    expect(ipv6.hostname).toBe('[::1]')

    const withCreds = parseWsUrl('wss://alice:p%40ss@broker.local:8443/ws')
    expect(withCreds.username).toBe('alice')
    expect(withCreds.password).toBe('p@ss')
    expect(withCreds.href).toBe('wss://broker.local:8443/ws')
  })

  it('hostPort 行为对齐 @nats-io/nats-core（含 IPv6 与 IPv4 映射）', () => {
    expect(hostPort('wss://demo.nats.io:8443/ws')).toEqual({
      hostname: 'demo.nats.io',
      port: 8443,
      listen: 'demo.nats.io:8443',
    })
    expect(hostPort('ws://[::1]:8080/ws')).toEqual({
      hostname: '::1',
      port: 8080,
      listen: '[::1]:8080',
    })
    expect(hostPort('::FFFF:127.0.0.1:4222')).toEqual({
      hostname: '127.0.0.1',
      port: 4222,
      listen: '127.0.0.1:4222',
    })
  })

  it('根据 gossip encrypted 参数强制覆盖协议并校验 wssOnly', () => {
    expect(wsUrlParseFn('10.0.0.1:8443', true)).toBe('wss://10.0.0.1:8443/')
    expect(wsUrlParseFn('wss://10.0.0.1:8080', false)).toBe('ws://10.0.0.1:8080/')
    expect(() => applyWssOnly('ws://127.0.0.1:8080', true)).toThrowError(InvalidArgumentError)
    expect(() => validateWssOnly('wss://127.0.0.1:8443', null)).toThrowError(InvalidArgumentError)
  })

  it('空字符串或非法 URL/端口显式抛出 INVALID_URL', () => {
    expect(() => normalizeWsUrl('   ')).toThrowError(NatsUniError)
    expect(() => normalizeWsUrl('http://[::1')).toThrowError(NatsUniError)
    expect(() => normalizeWsUrl('wss://host:99999')).toThrowError(NatsUniError)
  })
})
