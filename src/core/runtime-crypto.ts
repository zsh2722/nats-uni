import { ensureStandardUrl } from './runtime-url'
import { NatsUniError, type RandomBytesSource } from './types'

export interface CryptoEntropyOptions {
  /** 熵池总容量（字节），默认 256 */
  poolSize?: number
  /** 低于该水位时触发后台异步补充（字节），默认 64 */
  refillThreshold?: number
}

const DEFAULT_POOL_SIZE = 256
const DEFAULT_REFILL_THRESHOLD = 64

function isIntegerTypedArray(view: unknown): view is ArrayBufferView {
  if (!ArrayBuffer.isView(view) || view instanceof DataView) {
    return false
  }
  if (view instanceof Float32Array || view instanceof Float64Array) {
    return false
  }
  // 排除可能存在的 Float16Array（ES2025+）
  const maybeFloat16 = (globalThis as { Float16Array?: new (...args: never[]) => object }).Float16Array
  if (typeof maybeFloat16 === 'function' && view instanceof maybeFloat16) {
    return false
  }
  return true
}

function toUint8Array(raw: ArrayBuffer | Uint8Array): Uint8Array {
  if (raw instanceof Uint8Array) {
    return raw
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw)
  }
  throw new NatsUniError(
    'CRYPTO_UNAVAILABLE',
    'RandomBytesSource must resolve with an ArrayBuffer or Uint8Array.'
  )
}

/**
 * 校验当前运行时是否具备必要的 Web 标准接口（TextEncoder / TextDecoder / URL）。
 * 若运行环境缺少全局 `URL`（如微信小程序），先注入标准 `MiniAppURL`；仍缺失关键能力时直接抛出明确错误。
 */
export function assertStandardRuntime(): void {
  ensureStandardUrl()

  const missing: string[] = []
  if (typeof TextEncoder !== 'function') missing.push('TextEncoder')
  if (typeof TextDecoder !== 'function') missing.push('TextDecoder')
  if (typeof URL !== 'function') missing.push('URL')

  if (missing.length > 0) {
    throw new NatsUniError(
      'UNSUPPORTED_RUNTIME',
      `Missing standard Web API(s): ${missing.join(', ')}. Please upgrade your Mini Program base library (>= 3.0.0) or runtime environment.`
    )
  }
}

export function hasNativeGetRandomValues(target: typeof globalThis = globalThis): boolean {
  const cryptoObj = (target as { crypto?: { getRandomValues?: unknown } }).crypto
  return Boolean(cryptoObj && typeof cryptoObj.getRandomValues === 'function')
}

interface PoolState {
  buffer: Uint8Array
  available: number
  poolSize: number
  refillThreshold: number
  refillPromise: Promise<void> | null
  source: RandomBytesSource
}

const installedPools = new WeakMap<object, PoolState>()

/**
 * 在缺失原生同步 `crypto.getRandomValues` 的运行时（如微信小程序）中，
 * 从异步硬件安全随机源（如 `wx.getRandomValues`）预取熵池，并挂载符合 W3C 签名的同步接口。
 *
 * 注意：绝不降级为 `Math.random()`；若熵池耗尽将显式抛出 `CRYPTO_POOL_EXHAUSTED`。
 */
export async function prepareCryptoEntropy(
  source: RandomBytesSource,
  options: CryptoEntropyOptions = {},
  target: typeof globalThis = globalThis
): Promise<void> {
  if (hasNativeGetRandomValues(target)) {
    const existingPool = installedPools.get(target)
    if (!existingPool) {
      return
    }
    // 若已是我们安装的熵池且字节充足，确保至少达到阈值
    if (existingPool.available >= existingPool.refillThreshold) {
      return
    }
    await refillPool(existingPool)
    return
  }

  const poolSize = options.poolSize ?? DEFAULT_POOL_SIZE
  const refillThreshold = options.refillThreshold ?? DEFAULT_REFILL_THRESHOLD

  if (!Number.isInteger(poolSize) || poolSize < 16) {
    throw new NatsUniError('INVALID_OPTION', 'cryptoPoolSize must be an integer >= 16.')
  }

  const state: PoolState = {
    buffer: new Uint8Array(poolSize),
    available: 0,
    poolSize,
    refillThreshold: Math.min(refillThreshold, poolSize),
    refillPromise: null,
    source,
  }

  await refillPool(state)

  const targetAny = target as { crypto?: Partial<Crypto> }
  if (!targetAny.crypto || typeof targetAny.crypto !== 'object') {
    targetAny.crypto = {}
  }

  targetAny.crypto.getRandomValues = function getRandomValues<T extends ArrayBufferView>(array: T): T {
    if (!isIntegerTypedArray(array)) {
      throw new TypeError(
        "Failed to execute 'getRandomValues' on 'Crypto': The provided value is not an integer TypedArray."
      )
    }

    const needed = array.byteLength
    if (needed === 0) {
      return array
    }
    if (needed > state.available) {
      throw new NatsUniError(
        'CRYPTO_POOL_EXHAUSTED',
        `Cryptographic entropy pool exhausted (requested ${needed} bytes, available ${state.available} bytes). Call prepareCryptoEntropy() or connect() to replenish.`
      )
    }

    const start = state.available - needed
    const dest = new Uint8Array(array.buffer, array.byteOffset, needed)
    dest.set(state.buffer.subarray(start, state.available))
    // 清除已消费的随机字节，防止熵泄漏
    state.buffer.fill(0, start, state.available)
    state.available = start

    if (state.available < state.refillThreshold) {
      void refillPool(state).catch(() => {
        // 后台异步补充失败不在此处产生未捕获拒绝；若耗尽，下次同步消费会显式抛出 CRYPTO_POOL_EXHAUSTED
      })
    }

    return array
  }

  installedPools.set(target, state)
}

async function refillPool(state: PoolState): Promise<void> {
  if (state.refillPromise) {
    return state.refillPromise
  }

  const missing = state.poolSize - state.available
  if (missing <= 0) {
    return
  }

  state.refillPromise = (async () => {
    try {
      const raw = await state.source(missing)
      const bytes = toUint8Array(raw)
      if (bytes.byteLength < missing) {
        throw new NatsUniError(
          'CRYPTO_UNAVAILABLE',
          `RandomBytesSource returned ${bytes.byteLength} bytes, expected at least ${missing} bytes.`
        )
      }
      state.buffer.set(bytes.subarray(0, missing), state.available)
      state.available += missing
    } finally {
      state.refillPromise = null
    }
  })()

  return state.refillPromise
}
