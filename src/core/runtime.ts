import { NatsUniError } from './errors'

export const Empty = new Uint8Array(0)

const objToString = Object.prototype.toString

/**
 * 安全获取当前环境全局对象，兼容缺少 globalThis 的老旧 WebView / JSCore / 微信沙箱。
 */
export function getGlobalObject(): Record<string, unknown> {
  if (typeof globalThis !== 'undefined') {
    return globalThis as unknown as Record<string, unknown>
  }
  if (typeof self !== 'undefined') {
    return self as unknown as Record<string, unknown>
  }
  if (typeof window !== 'undefined') {
    return window as unknown as Record<string, unknown>
  }
  if (typeof global !== 'undefined') {
    return global as unknown as Record<string, unknown>
  }
  return {}
}

/**
 * 调度微任务，避免裸调用在部分微信小程序沙箱中被遮蔽为 undefined 的全局 queueMicrotask。
 */
export function scheduleMicrotask(fn: () => void): void {
  void Promise.resolve().then(fn)
}

export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(
    type: 'abort',
    listener: () => void,
    options?: { once?: boolean }
  ): void
  removeEventListener(type: 'abort', listener: () => void): void
}

export interface AbortControllerLike {
  readonly signal: AbortSignalLike
  abort(reason?: unknown): void
}

class MiniAbortSignal implements AbortSignalLike {
  aborted = false
  reason: unknown = undefined
  private readonly listeners: Array<{ fn: () => void; once: boolean }> = []

  addEventListener(
    type: 'abort',
    listener: () => void,
    options?: { once?: boolean }
  ): void {
    if (type !== 'abort') return
    if (this.aborted) {
      listener()
      return
    }
    this.listeners.push({ fn: listener, once: Boolean(options?.once) })
  }

  removeEventListener(type: 'abort', listener: () => void): void {
    if (type !== 'abort') return
    for (let i = this.listeners.length - 1; i >= 0; i--) {
      if (this.listeners[i]!.fn === listener) {
        this.listeners.splice(i, 1)
      }
    }
  }

  _dispatchAbort(reason?: unknown): void {
    if (this.aborted) return
    this.aborted = true
    this.reason = reason
    const snapshot = this.listeners.slice()
    for (let i = this.listeners.length - 1; i >= 0; i--) {
      if (this.listeners[i]!.once) {
        this.listeners.splice(i, 1)
      }
    }
    for (let i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i]!.fn()
      } catch {
        // 忽略监听器内部异常
      }
    }
  }
}

class MiniAbortController implements AbortControllerLike {
  readonly signal = new MiniAbortSignal()

  abort(reason?: unknown): void {
    this.signal._dispatchAbort(reason)
  }
}

/**
 * 创建跨端兼容的 AbortController（免疫微信小程序沙箱遮蔽全局 AbortController）。
 */
export function createAbortController(): AbortControllerLike {
  const g = getGlobalObject()
  const Ctor = g.AbortController as (new () => AbortControllerLike) | undefined
  if (typeof Ctor === 'function') {
    return new Ctor()
  }
  return new MiniAbortController()
}

/**
 * 安全获取 Symbol.asyncDispose（ES2018 等不支持显式资源管理的环境返回 undefined）。
 */
export function getAsyncDisposeSymbol(): symbol | undefined {
  if (typeof Symbol === 'function' && 'asyncDispose' in Symbol) {
    return (Symbol as unknown as { asyncDispose?: symbol }).asyncDispose
  }
  return undefined
}

/**
 * 跨 Realm 安全检测 ArrayBuffer（兼容微信小程序 WAServiceMainContext 与 WASubContext 跨上下文返回值）。
 */
export function isArrayBuffer(value: unknown): value is ArrayBuffer {
  if (!value || typeof value !== 'object') return false
  const tag = objToString.call(value)
  return tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]'
}

/**
 * 跨 Realm 安全检测 Uint8Array。
 */
export function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && objToString.call(value) === '[object Uint8Array]'
}

export const isUint8ArrayLike = isUint8Array

let cachedEncoder: TextEncoder | null | undefined
let cachedDecoder: TextDecoder | null | undefined

function encodeUtf8Fallback(str: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000
        i++
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        )
      } else {
        out.push(0xef, 0xbf, 0xbd)
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd)
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return new Uint8Array(out)
}

function decodeUtf8Fallback(bytes: Uint8Array): string {
  const parts: string[] = []
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i]!
    if (b0 < 0x80) {
      parts.push(String.fromCharCode(b0))
      i += 1
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1]!
      if ((b1 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f)
        parts.push(cp >= 0x80 ? String.fromCharCode(cp) : '\ufffd')
        i += 2
      } else {
        parts.push('\ufffd')
        i += 1
      }
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1]!
      const b2 = bytes[i + 2]!
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
        parts.push(cp >= 0x800 && (cp < 0xd800 || cp > 0xdfff) ? String.fromCharCode(cp) : '\ufffd')
        i += 3
      } else {
        parts.push('\ufffd')
        i += 1
      }
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1]!
      const b2 = bytes[i + 2]!
      const b3 = bytes[i + 3]!
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)
        if (cp >= 0x10000 && cp <= 0x10ffff) {
          const offset = cp - 0x10000
          parts.push(String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff)))
        } else {
          parts.push('\ufffd')
        }
        i += 4
      } else {
        parts.push('\ufffd')
        i += 1
      }
    } else {
      parts.push('\ufffd')
      i += 1
    }
  }
  return parts.join('')
}

/**
 * 懒初始化 UTF-8 编码，不在模块加载顶层创建 TextEncoder 实列，确保兼容低版本小程序沙箱。
 */
export function encodeUtf8(str: string): Uint8Array {
  if (str.length === 0) return Empty
  if (cachedEncoder === undefined) {
    const Ctor = (getGlobalObject().TextEncoder ??
      (typeof TextEncoder === 'function' ? TextEncoder : undefined)) as
      | (new () => TextEncoder)
      | undefined
    if (typeof Ctor === 'function') {
      try {
        cachedEncoder = new Ctor()
      } catch {
        cachedEncoder = null
      }
    } else {
      cachedEncoder = null
    }
  }
  return cachedEncoder ? cachedEncoder.encode(str) : encodeUtf8Fallback(str)
}

/**
 * 懒初始化 UTF-8 解码，含 RFC 3629 纯 JS 兜底。
 */
export function decodeUtf8(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return ''
  if (cachedDecoder === undefined) {
    const Ctor = (getGlobalObject().TextDecoder ??
      (typeof TextDecoder === 'function' ? TextDecoder : undefined)) as
      | (new () => TextDecoder)
      | undefined
    if (typeof Ctor === 'function') {
      try {
        cachedDecoder = new Ctor()
      } catch {
        cachedDecoder = null
      }
    } else {
      cachedDecoder = null
    }
  }
  return cachedDecoder ? cachedDecoder.decode(bytes) : decodeUtf8Fallback(bytes)
}

/**
 * 跨 Realm 安全转换输入为当前 Realm 的 Uint8Array。
 */
export function toUint8Array(value: unknown): Uint8Array {
  if (typeof value === 'string') {
    return encodeUtf8(value)
  }
  if (isUint8Array(value)) {
    return value.constructor === Uint8Array
      ? value
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (isArrayBuffer(value)) {
    return new Uint8Array(value)
  }
  throw new NatsUniError(
    'INVALID_ARGUMENT',
    `Expected string, ArrayBuffer, or ArrayBufferView, received ${typeof value}`
  )
}

/**
 * 严格按 byteOffset 与 byteLength 切片，返回当前 Realm 下独立纯净的 ArrayBuffer。
 */
export function toExactArrayBuffer(frame: Uint8Array): ArrayBuffer {
  if (
    frame.buffer.constructor === ArrayBuffer &&
    frame.byteOffset === 0 &&
    frame.byteLength === frame.buffer.byteLength
  ) {
    return frame.buffer
  }
  const copy = new Uint8Array(frame.byteLength)
  copy.set(frame)
  return copy.buffer
}

export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (let i = 0; i < chunks.length; i++) {
    total += chunks[i]!.byteLength
  }
  if (total === 0) return Empty
  const out = new Uint8Array(total)
  let offset = 0
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/**
 * 纯 JS RFC 4648 URL-safe Base64 无填充编码（用于 NKey 签名值格式化，零 btoa/Buffer 依赖）。
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = ''
  const len = bytes.length
  let i = 0
  while (i < len) {
    const b0 = bytes[i++]!
    const hasB1 = i < len
    const b1 = hasB1 ? bytes[i++]! : 0
    const hasB2 = i < len
    const b2 = hasB2 ? bytes[i++]! : 0

    const c0 = b0 >> 2
    const c1 = ((b0 & 0x03) << 4) | (b1 >> 4)
    const c2 = ((b1 & 0x0f) << 2) | (b2 >> 6)
    const c3 = b2 & 0x3f

    out += BASE64URL_ALPHABET.charAt(c0)
    out += BASE64URL_ALPHABET.charAt(c1)
    if (hasB1) {
      out += BASE64URL_ALPHABET.charAt(c2)
    }
    if (hasB2) {
      out += BASE64URL_ALPHABET.charAt(c3)
    }
  }
  return out
}
