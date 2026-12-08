import { InvalidArgumentError, TimeoutError } from './errors'
import { nuid } from './nuid'
import { decodeUtf8 } from './runtime'
import type {
  Backoff,
  ConnectionOptions,
  Deferred,
  Delay,
  SyncIterator,
  Timeout,
} from './types'

export const DEFAULT_PORT = 4222
export const DEFAULT_HOST = '127.0.0.1'

export function extend<T extends object>(a: T, ...b: Array<Record<string, unknown> | object>): T {
  const target = a as Record<string, unknown>
  for (let i = 0; i < b.length; i++) {
    const o = b[i] as Record<string, unknown>
    if (!o) continue
    Object.keys(o).forEach((k) => {
      target[k] = o[k]
    })
  }
  return a
}

export function render(frame: Uint8Array): string {
  const cr = '␍'
  const lf = '␊'
  return decodeUtf8(frame).replace(/\n/g, lf).replace(/\r/g, cr)
}

export function debugFrame(
  opts: Pick<ConnectionOptions, 'debug'>,
  direction: '>' | '<',
  frame: Uint8Array,
  err?: unknown
): void {
  const fn = opts.debug
  if (!fn) {
    return
  }
  if (typeof fn !== 'function') {
    if (err) {
      console.error(`!!! ${render(frame)}: ${err}`)
    } else {
      console.info(`${direction} ${render(frame)}`)
    }
    return
  }
  try {
    const copy = new Uint8Array(frame)
    let normalizedErr: Error | undefined
    if (err !== undefined) {
      normalizedErr = err instanceof Error ? err : new Error(String(err))
    }
    fn(direction, copy, normalizedErr)
  } catch (e) {
    opts.debug = false
    console.error(new Error('the debug function threw - debug is now off', { cause: e }))
  }
}

export function deferred<T = void>(): Deferred<T> {
  let methods!: {
    resolve: (value: T | PromiseLike<T>) => void
    reject: (reason?: unknown) => void
  }
  const p = new Promise<T>((resolve, reject) => {
    methods = { resolve, reject }
  })
  return Object.assign(p, methods)
}

export function timeout<T = never>(ms: number, asyncTraces = true): Timeout<T> {
  const err = asyncTraces ? new TimeoutError() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  let methods!: { cancel: () => void }
  const p = new Promise<T>((_resolve, reject) => {
    const cancel = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    methods = { cancel }
    timer = setTimeout(() => {
      timer = undefined
      if (err === null) {
        reject(new TimeoutError())
      } else {
        reject(err)
      }
    }, ms)
  })
  return Object.assign(p, methods)
}

export function delay(ms = 0): Delay {
  let methods!: { cancel: () => void }
  const p = new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      timer = undefined
      resolve()
    }, ms)
    const cancel = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
        resolve()
      }
    }
    methods = { cancel }
  })
  return Object.assign(p, methods)
}

export async function deadline<T>(p: Promise<T>, millis = 1000): Promise<T> {
  const d = deferred<T>()
  const timer = setTimeout(() => {
    d.reject(new TimeoutError())
  }, millis)
  try {
    return await Promise.race([p, d])
  } finally {
    clearTimeout(timer)
  }
}

export function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = a[i]!
    a[i] = a[j]!
    a[j] = tmp
  }
  return a
}

export function jitter(n: number): number {
  if (n === 0) {
    return 0
  }
  return Math.floor(n / 2 + Math.random() * n)
}

export function backoff(policy: number[] = [0, 250, 250, 500, 500, 3000, 5000]): Backoff {
  if (!Array.isArray(policy)) {
    policy = [0, 250, 250, 500, 500, 3000, 5000]
  }
  const max = policy.length - 1
  return {
    backoff(attempt: number): number {
      const idx = attempt > max ? max : attempt
      return jitter(policy[idx]!)
    },
  }
}

export function nanos(ms: number): number {
  return ms * 1000000
}

export function millis(ns: number): number {
  return Math.floor(ns / 1000000)
}

const tokenDigits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const tokenDigitCodes = new Uint8Array(62)
for (let i = 0; i < 62; i++) {
  tokenDigitCodes[i] = tokenDigits.charCodeAt(i)
}
// 62^8 = 218,340,105,584,896（安全落在 JS Number.MAX_SAFE_INTEGER 之内）
const tokenSpace = 218340105584896

export function randomToken(): string {
  let n = Math.floor(Math.random() * tokenSpace)
  let d = n % 62
  const c0 = tokenDigitCodes[d]!
  n = (n - d) / 62
  d = n % 62
  const c1 = tokenDigitCodes[d]!
  n = (n - d) / 62
  d = n % 62
  const c2 = tokenDigitCodes[d]!
  n = (n - d) / 62
  d = n % 62
  const c3 = tokenDigitCodes[d]!
  n = (n - d) / 62
  d = n % 62
  const c4 = tokenDigitCodes[d]!
  n = (n - d) / 62
  d = n % 62
  const c5 = tokenDigitCodes[d]!
  n = (n - d) / 62
  d = n % 62
  const c6 = tokenDigitCodes[d]!
  n = (n - d) / 62
  const c7 = tokenDigitCodes[n]!
  return String.fromCharCode(c0, c1, c2, c3, c4, c5, c6, c7)
}

export function createInbox(prefix = ''): string {
  prefix = prefix || '_INBOX'
  if (typeof prefix !== 'string') {
    throw new TypeError('prefix must be a string')
  }
  prefix.split('.').forEach((v) => {
    if (v === '*' || v === '>') {
      throw InvalidArgumentError.format('prefix', `cannot have wildcards ('${prefix}')`)
    }
  })
  return `${prefix}.${nuid.next()}`
}

export function syncIterator<T>(src: AsyncIterable<T>): SyncIterator<T> {
  const iter = src[Symbol.asyncIterator]()
  return {
    async next(): Promise<T | null> {
      const m = await iter.next()
      if (m.done) {
        return null
      }
      return m.value
    },
  }
}
