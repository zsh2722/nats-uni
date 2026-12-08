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
import { base64UrlEncode, encodeUtf8 } from '../src/core/runtime'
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
})
