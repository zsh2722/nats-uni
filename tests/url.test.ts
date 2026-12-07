import { describe, expect, it } from 'vitest'
import { ensureStandardUrl, MiniAppURL } from '../src/core/runtime-url'
import { NatsUniError } from '../src/core/types'
import { normalizeWsUrl } from '../src/core/url'

describe('normalizeWsUrl', () => {
  it('规范化 wss/ws 与默认端口', () => {
    expect(normalizeWsUrl('wss://nats.example.com')).toBe('wss://nats.example.com:443/')
    expect(normalizeWsUrl('ws://nats.example.com')).toBe('ws://nats.example.com:80/')
    expect(normalizeWsUrl('wss://nats.example.com:8443/ws?token=abc')).toBe(
      'wss://nats.example.com:8443/ws?token=abc'
    )
    expect(normalizeWsUrl('wss://soslink.ktvsky.com:7222')).toBe('wss://soslink.ktvsky.com:7222/')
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

describe('MiniAppURL & ensureStandardUrl', () => {
  it('完整解析标准 URL 并支持默认端口省略与 port setter 联动', () => {
    const u1 = new MiniAppURL('https://soslink.ktvsky.com:7222/ws?token=abc#hash')
    expect(u1.protocol).toBe('https:')
    expect(u1.hostname).toBe('soslink.ktvsky.com')
    expect(u1.port).toBe('7222')
    expect(u1.host).toBe('soslink.ktvsky.com:7222')
    expect(u1.pathname).toBe('/ws')
    expect(u1.search).toBe('?token=abc')
    expect(u1.hash).toBe('#hash')

    const u2 = new MiniAppURL('https://example.com:443/path')
    expect(u2.port).toBe('')
    expect(u2.host).toBe('example.com')

    // 模拟 @nats-io/nats-core servers.js 翻转协议后设置 url.port 的语义
    const u3 = new MiniAppURL('https://127.0.0.1')
    u3.port = '80'
    expect(u3.port).toBe('80')
    expect(u3.host).toBe('127.0.0.1:80')
    expect(u3.href).toBe('https://127.0.0.1:80/')

    const ipv6 = new MiniAppURL('https://[::1]:8443/nats')
    expect(ipv6.hostname).toBe('[::1]')
    expect(ipv6.port).toBe('8443')
    expect(ipv6.host).toBe('[::1]:8443')
  })

  it('非法格式抛出 TypeError，且原生 URL 存在时不覆盖', () => {
    expect(() => new MiniAppURL('http://[::1')).toThrow(TypeError)
    expect(() => new MiniAppURL('')).toThrow(TypeError)

    const nativeCtor = URL
    const fakeWithNative = { URL: nativeCtor } as unknown as typeof globalThis
    ensureStandardUrl(fakeWithNative)
    expect((fakeWithNative as { URL: unknown }).URL).toBe(nativeCtor)

    const fakeWithoutUrl = {} as unknown as typeof globalThis
    ensureStandardUrl(fakeWithoutUrl)
    expect((fakeWithoutUrl as { URL: unknown }).URL).toBe(MiniAppURL)
  })
})
