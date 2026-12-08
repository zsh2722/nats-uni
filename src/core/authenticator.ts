import { InvalidArgumentError } from './errors'
import { base64UrlEncode, decodeUtf8, encodeUtf8, isArrayBuffer, isUint8Array } from './runtime'
import type {
  Auth,
  Authenticator,
  JwtAuth,
  NKeyAuth,
  NKeySeedProvider,
  NKeySigner,
  TokenAuth,
  UserPass,
} from './types'

export function isAsyncAuth(a: unknown): a is Promise<Auth> {
  return Boolean(a && typeof (a as { then?: unknown }).then === 'function')
}

export function multiAuthenticator(authenticators: Authenticator[]): Authenticator {
  return (nonce, signal) => {
    const results: Array<Auth | Promise<Auth>> = []
    try {
      authenticators.forEach((a) => results.push(a(nonce, signal)))
    } catch (err) {
      results.filter(isAsyncAuth).forEach((p) => p.catch(() => {}))
      throw err
    }

    const merge = (all: Auth[]): Auth => {
      let auth: Record<string, unknown> = {}
      all.forEach((args) => {
        if (args) {
          auth = Object.assign(auth, args)
        }
      })
      return auth as unknown as Auth
    }

    return results.some(isAsyncAuth)
      ? Promise.all(results).then(merge)
      : merge(results as Auth[])
  }
}

export function noAuthFn(): Authenticator {
  return () => {
    return
  }
}

export function usernamePasswordAuthenticator(
  user: string | (() => string),
  pass?: string | (() => string)
): Authenticator {
  return (): UserPass => {
    const u = typeof user === 'function' ? user() : user
    const p = typeof pass === 'function' ? pass() : pass
    return { user: u, pass: p }
  }
}

export function tokenAuthenticator(token: string | (() => string)): Authenticator {
  return (): TokenAuth => {
    const auth_token = typeof token === 'function' ? token() : token
    return { auth_token }
  }
}

function isNKeySigner(v: unknown): v is NKeySigner {
  return Boolean(
    v &&
      typeof v === 'object' &&
      typeof (v as NKeySigner).getPublicKey === 'function' &&
      typeof (v as NKeySigner).sign === 'function'
  )
}

function encodeSignature(
  rawSig: Uint8Array | string,
  provider?: NKeySeedProvider
): string {
  if (typeof rawSig === 'string') {
    return rawSig
  }
  if (provider && typeof provider.encode === 'function') {
    return provider.encode(rawSig)
  }
  return base64UrlEncode(rawSig)
}

function assertSignerOrProvider(
  signerOrSeed:
    | NKeySigner
    | Uint8Array
    | (() => NKeySigner | Uint8Array | Promise<NKeySigner>),
  provider?: NKeySeedProvider
): void {
  if (typeof signerOrSeed !== 'function' && !isNKeySigner(signerOrSeed) && !provider) {
    throw InvalidArgumentError.format(
      'provider',
      'is required in zero-dependency mode when signing with a raw NKey seed; pass an NKeySigner or NKeySeedProvider (such as @nats-io/nkeys)'
    )
  }
}

/**
 * 零依赖 NKey 挑战签名认证器：
 * 1. 支持直接传入自定义 NKeySigner（或同步/异步返回 NKeySigner 的工厂函数），兼容 WebCrypto 或远程签名服务；
 * 2. 支持传入种子字节 + NKeySeedProvider（兼容 @nats-io/nkeys 鸭子类型接口）。
 */
export function nkeyAuthenticator(
  signerOrSeed:
    | NKeySigner
    | Uint8Array
    | (() => NKeySigner | Uint8Array | Promise<NKeySigner>),
  provider?: NKeySeedProvider
): Authenticator {
  assertSignerOrProvider(signerOrSeed, provider)

  const resolveSigner = (
    raw: NKeySigner | Uint8Array
  ): NKeySigner => {
    if (isNKeySigner(raw)) {
      return raw
    }
    if (!provider || typeof provider.fromSeed !== 'function') {
      throw InvalidArgumentError.format(
        'provider',
        'is required in zero-dependency mode when signing with a raw NKey seed; pass an NKeySigner or NKeySeedProvider (such as @nats-io/nkeys)'
      )
    }
    return provider.fromSeed(raw)
  }

  return (nonce, signal): NKeyAuth | Promise<NKeyAuth> => {
    const resolved = typeof signerOrSeed === 'function' ? signerOrSeed() : signerOrSeed
    const signWith = (kp: NKeySigner): NKeyAuth | Promise<NKeyAuth> => {
      const nkey = kp.getPublicKey()
      if (!nonce) {
        return { nkey, sig: '' }
      }
      const sigResult = kp.sign(encodeUtf8(nonce), signal)
      if (sigResult && typeof (sigResult as Promise<Uint8Array | string>).then === 'function') {
        return (sigResult as Promise<Uint8Array | string>).then((s) => ({
          nkey,
          sig: encodeSignature(s, provider),
        }))
      }
      return {
        nkey,
        sig: encodeSignature(sigResult as Uint8Array | string, provider),
      }
    }

    if (resolved && typeof (resolved as Promise<NKeySigner>).then === 'function') {
      return (resolved as Promise<NKeySigner>).then((kp) => signWith(resolveSigner(kp)))
    }
    return signWith(resolveSigner(resolved as NKeySigner | Uint8Array))
  }
}

/**
 * JWT 认证器：
 * - 仅传 jwt（Bearer JWT）时零依赖开箱即用；
 * - 若传入 signerOrSeed，则同时自动计算并附加 nkey 与 sig（支持同步与异步签名）。
 */
export function jwtAuthenticator(
  ajwt: string | (() => string | Promise<string>),
  signerOrSeed?:
    | NKeySigner
    | Uint8Array
    | (() => NKeySigner | Uint8Array | Promise<NKeySigner>),
  provider?: NKeySeedProvider
): Authenticator {
  const nkeyFn = signerOrSeed ? nkeyAuthenticator(signerOrSeed, provider) : undefined

  return (nonce, signal): JwtAuth | Promise<JwtAuth> => {
    const jwtRes = typeof ajwt === 'function' ? ajwt() : ajwt
    const nkeyRes = nkeyFn ? nkeyFn(nonce, signal) : undefined

    const jwtIsAsync = Boolean(jwtRes && typeof (jwtRes as Promise<string>).then === 'function')
    const nkeyIsAsync = isAsyncAuth(nkeyRes)

    if (jwtIsAsync || nkeyIsAsync) {
      return Promise.all([
        Promise.resolve(jwtRes),
        nkeyRes ? Promise.resolve(nkeyRes) : Promise.resolve(undefined),
      ]).then(([jwt, nk]) => {
        const nkAuth = nk as NKeyAuth | undefined
        return nkAuth ? { jwt, nkey: nkAuth.nkey, sig: nkAuth.sig } : { jwt }
      })
    }

    const jwt = jwtRes as string
    const nkAuth = nkeyRes as NKeyAuth | undefined
    return nkAuth ? { jwt, nkey: nkAuth.nkey, sig: nkAuth.sig } : { jwt }
  }
}

const CREDS_RE = /\s*(?:(?:[-]{3,}[^\r\n]*[-]{3,}\r?\n)([^\r\n]+)(?:\r?\n\s*[-]{3,}[^\r\n]*[-]{3,}))/gi

/**
 * 解析标准 NATS .creds 文本或字节流，提取用户 JWT 与 NKey 种子字节。
 */
export function parseCreds(creds: Uint8Array | string | ArrayBuffer): { jwt: string; seed: Uint8Array } {
  let text: string
  if (typeof creds === 'string') {
    text = creds
  } else if (isUint8Array(creds) || ArrayBuffer.isView(creds)) {
    text = decodeUtf8(new Uint8Array(creds.buffer, creds.byteOffset, creds.byteLength))
  } else if (isArrayBuffer(creds)) {
    text = decodeUtf8(new Uint8Array(creds))
  } else {
    throw new InvalidArgumentError('unable to parse credentials')
  }

  CREDS_RE.lastIndex = 0
  const jwtMatch = CREDS_RE.exec(text)
  if (!jwtMatch || !jwtMatch[1]) {
    throw new InvalidArgumentError('unable to parse credentials')
  }
  const jwt = jwtMatch[1].trim()

  const nkeyMatch = CREDS_RE.exec(text)
  if (!nkeyMatch || !nkeyMatch[1]) {
    throw new InvalidArgumentError('unable to parse credentials')
  }
  const seed = encodeUtf8(nkeyMatch[1].trim())
  return { jwt, seed }
}

/**
 * .creds 凭证认证器（需显式注入 NKeySeedProvider 以保持零依赖）。
 */
export function credsAuthenticator(
  creds: Uint8Array | string | (() => Uint8Array | string),
  provider: NKeySeedProvider
): Authenticator {
  if (!provider || typeof provider.fromSeed !== 'function') {
    throw InvalidArgumentError.format(
      'provider',
      'is required in zero-dependency mode for credsAuthenticator; pass an NKeySeedProvider (such as @nats-io/nkeys)'
    )
  }
  const fn = typeof creds !== 'function' ? () => creds : creds
  return (nonce, signal): JwtAuth | Promise<JwtAuth> => {
    const { jwt, seed } = parseCreds(fn())
    const kp = provider.fromSeed(seed)
    const nkey = kp.getPublicKey()
    if (!nonce) {
      return { jwt, nkey, sig: '' }
    }
    const sigResult = kp.sign(encodeUtf8(nonce), signal)
    if (sigResult && typeof (sigResult as Promise<Uint8Array | string>).then === 'function') {
      return (sigResult as Promise<Uint8Array | string>).then((s) => ({
        jwt,
        nkey,
        sig: encodeSignature(s, provider),
      }))
    }
    return {
      jwt,
      nkey,
      sig: encodeSignature(sigResult as Uint8Array | string, provider),
    }
  }
}
