import { describe, expect, it } from 'vitest'
import {
  credsAuthenticator,
  jwtAuthenticator,
  multiAuthenticator,
  nkeyAuthenticator,
  parseCreds,
  tokenAuthenticator,
  usernamePasswordAuthenticator,
} from '../src/core/authenticator'
import { InvalidArgumentError } from '../src/core/errors'
import {
  type AbortSignalLike,
  base64UrlEncode,
  createAbortController,
  encodeUtf8,
} from '../src/core/runtime'
import type { NKeySeedProvider, NKeySigner } from '../src/core/types'

describe('零依赖标准认证器与自定义签名注入测试', () => {
  it('tokenAuthenticator / usernamePasswordAuthenticator / multiAuthenticator 正常工作', async () => {
    const tAuth = tokenAuthenticator(() => 'tok-123')
    const uAuth = usernamePasswordAuthenticator('alice', () => 'secret')
    expect(tAuth()).toEqual({ auth_token: 'tok-123' })
    expect(uAuth()).toEqual({ user: 'alice', pass: 'secret' })

    const mixed = multiAuthenticator([
      tokenAuthenticator('t1'),
      async (nonce) => ({ sig: `signed:${nonce}` } as unknown as { nkey: string; sig: string }),
    ])
    const res = await mixed('abc-nonce')
    expect(res).toEqual({ auth_token: 't1', sig: 'signed:abc-nonce' })
  })

  it('nkeyAuthenticator 与 jwtAuthenticator 支持同步和异步自定义 NKeySigner', async () => {
    const syncSigner: NKeySigner = {
      getPublicKey: () => 'UDEMO_PUBLIC_KEY',
      sign: (input) => new Uint8Array([input[0] ?? 0, 0xab, 0xcd]),
    }

    const nkSync = nkeyAuthenticator(syncSigner)
    expect(nkSync('A')).toEqual({
      nkey: 'UDEMO_PUBLIC_KEY',
      sig: base64UrlEncode(new Uint8Array([65, 0xab, 0xcd])),
    })
    expect(nkSync()).toEqual({ nkey: 'UDEMO_PUBLIC_KEY', sig: '' })

    const asyncJwt = jwtAuthenticator(
      async () => 'jwt.token.value',
      () => ({
        getPublicKey: () => 'UDEMO_ASYNC_KEY',
        sign: async (input) => `custom-b64-${input.length}`,
      })
    )
    expect(await asyncJwt('hello-nonce')).toEqual({
      jwt: 'jwt.token.value',
      nkey: 'UDEMO_ASYNC_KEY',
      sig: 'custom-b64-11',
    })

    // Bearer JWT 零依赖开箱即用
    expect(jwtAuthenticator('bearer.jwt.only')('nonce')).toEqual({ jwt: 'bearer.jwt.only' })
  })

  it('raw seed 与 credsAuthenticator 通过 NKeySeedProvider 注入工作，缺少 provider 时报错', () => {
    const rawSeed = encodeUtf8('SUAG123456')
    expect(() => nkeyAuthenticator(rawSeed)).toThrowError(InvalidArgumentError)
    expect(() =>
      credsAuthenticator('dummy', undefined as unknown as NKeySeedProvider)
    ).toThrowError(InvalidArgumentError)

    const fakeProvider: NKeySeedProvider = {
      fromSeed(seed) {
        return {
          getPublicKey: () => `PUB_${new TextDecoder().decode(seed)}`,
          sign: (input) => new Uint8Array([seed.length, input.length]),
        }
      },
      encode(sig) {
        return `prov:${Array.from(sig).join('-')}`
      },
    }

    const sampleCreds = [
      '-----BEGIN NATS USER JWT-----',
      'eyJ0eXAiOiJKV1QiLCJhbGciOiJlZDI1NTE5LW5rZXkifQ.payload.sig',
      '------END NATS USER JWT------',
      '',
      '************************* IMPORTANT *************************',
      '-----BEGIN USER NKEY SEED-----',
      'SUAMOCKSEEDVALUE1234',
      '------END USER NKEY SEED------',
    ].join('\r\n')

    const parsed = parseCreds(sampleCreds)
    expect(parsed.jwt).toBe('eyJ0eXAiOiJKV1QiLCJhbGciOiJlZDI1NTE5LW5rZXkifQ.payload.sig')
    expect(new TextDecoder().decode(parsed.seed)).toBe('SUAMOCKSEEDVALUE1234')

    const auth = credsAuthenticator(sampleCreds, fakeProvider)
    expect(auth('challenge')).toEqual({
      jwt: 'eyJ0eXAiOiJKV1QiLCJhbGciOiJlZDI1NTE5LW5rZXkifQ.payload.sig',
      nkey: 'PUB_SUAMOCKSEEDVALUE1234',
      sig: 'prov:20-9',
    })
  })

  it('credsAuthenticator 每次认证只调用一次动态回调，且 nkeyAuthenticator 透传 AbortSignal', async () => {
    let calls = 0
    const credsText = [
      '-----BEGIN NATS USER JWT-----',
      'jwt.once.value',
      '------END NATS USER JWT------',
      '-----BEGIN USER NKEY SEED-----',
      'SUAONCE123',
      '------END USER NKEY SEED------',
    ].join('\r\n')

    let receivedSignal: AbortSignalLike | undefined
    const provider: NKeySeedProvider = {
      fromSeed(seed) {
        return {
          getPublicKey: () => `PUB_${new TextDecoder().decode(seed)}`,
          sign: async (_input, signal) => {
            receivedSignal = signal
            return new Uint8Array([1, 2, 3])
          },
        }
      },
    }

    const credsAuth = credsAuthenticator(() => {
      calls += 1
      return credsText
    }, provider)
    const ac = createAbortController()
    const res = await credsAuth('nonce-1', ac.signal)
    expect(calls).toBe(1)
    expect(receivedSignal).toBe(ac.signal)
    expect(res).toEqual({
      jwt: 'jwt.once.value',
      nkey: 'PUB_SUAONCE123',
      sig: base64UrlEncode(new Uint8Array([1, 2, 3])),
    })

    let nkSignal: AbortSignalLike | undefined
    const nkAuth = nkeyAuthenticator({
      getPublicKey: () => 'UKEY',
      sign: (_input, signal) => {
        nkSignal = signal
        return 'sig-ok'
      },
    })
    expect(nkAuth('nonce-2', ac.signal)).toEqual({ nkey: 'UKEY', sig: 'sig-ok' })
    expect(nkSignal).toBe(ac.signal)
  })
})
