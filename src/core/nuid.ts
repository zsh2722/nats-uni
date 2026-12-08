import { getGlobalObject, isArrayBuffer } from './runtime'

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const BASE = 62
const PRE_LEN = 12
const SEQ_LEN = 10
const MIN_INC = 33
const MAX_INC = 333
const TOTAL_LEN = PRE_LEN + SEQ_LEN

const DIGIT_CODES = new Uint8Array(BASE)
for (let i = 0; i < BASE; i++) {
  DIGIT_CODES[i] = DIGITS.charCodeAt(i)
}

// 62^10 = 839299365868340224 = 195414611 * 2^32 + 2462778368（零 BigInt、零 ** 运算符）
const TWO32 = 4294967296
const MAX_HI = 195414611
const MAX_LO = 2462778368

const entropyQueue: number[] = []
const MAX_ENTROPY_BYTES = 512

let fallbackCounter = 1
let hasCryptoEntropy = false

function hasNativeCrypto(): boolean {
  const g = getGlobalObject() as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }
  return Boolean(g.crypto && typeof g.crypto.getRandomValues === 'function')
}

export function hasEnoughEntropy(minBytes = 64): boolean {
  return hasNativeCrypto() || entropyQueue.length >= minBytes
}

function fillRandomBytes(dest: Uint8Array): boolean {
  const g = getGlobalObject() as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }
  if (g.crypto && typeof g.crypto.getRandomValues === 'function') {
    g.crypto.getRandomValues(dest)
    return true
  }

  let usedQueue = entropyQueue.length >= dest.length
  const now = Date.now()
  for (let i = 0; i < dest.length; i++) {
    if (entropyQueue.length > 0) {
      dest[i] = entropyQueue.shift()!
    } else {
      usedQueue = false
      fallbackCounter = (fallbackCounter * 1664525 + 1013904223) >>> 0
      const mixed =
        (Math.floor(Math.random() * 256) ^
          ((now >>> (i * 3)) & 0xff) ^
          (fallbackCounter >>> 16)) &
        0xff
      dest[i] = mixed
    }
  }
  return usedQueue
}

/**
 * 标准 22 位 Base62 NATS 唯一标识符生成器，与 Go nats-io/nuid 格式完全一致。
 */
export class Nuid {
  private readonly buf = new Uint8Array(TOTAL_LEN)
  private readonly cbuf = new Uint8Array(PRE_LEN)
  private seqHi = 0
  private seqLo = 0
  private inc = MIN_INC
  private inited = false
  private strongPrefix = false

  private init(): void {
    this.inited = true
    this.setPre()
    this.initSeqAndInc()
    this.fillSeq()
  }

  private initSeqAndInc(): void {
    let tries = 0
    do {
      this.seqHi = Math.floor(Math.random() * (MAX_HI + 1))
      this.seqLo = Math.floor(Math.random() * TWO32)
    } while (tries++ < 8 && this.seqHi === MAX_HI && this.seqLo >= MAX_LO)

    if (this.seqHi === MAX_HI && this.seqLo >= MAX_LO) {
      this.seqLo = 0
    }
    this.inc = Math.floor(Math.random() * (MAX_INC - MIN_INC)) + MIN_INC
  }

  private setPre(): void {
    this.strongPrefix = fillRandomBytes(this.cbuf)
    for (let i = 0; i < PRE_LEN; i++) {
      this.buf[i] = DIGIT_CODES[this.cbuf[i]! % BASE]!
    }
  }

  private fillSeq(): void {
    let hi = this.seqHi
    let lo = this.seqLo
    for (let i = TOTAL_LEN - 1; i >= PRE_LEN; i--) {
      const hiQ = Math.floor(hi / BASE)
      const hiR = hi - hiQ * BASE
      const combined = hiR * TWO32 + lo
      const loQ = Math.floor(combined / BASE)
      const rem = combined - loQ * BASE
      this.buf[i] = DIGIT_CODES[rem]!
      hi = hiQ
      lo = loQ
    }
  }

  next(): string {
    if (!this.inited) {
      this.init()
    }
    this.seqLo += this.inc
    if (this.seqLo >= TWO32) {
      this.seqLo -= TWO32
      this.seqHi += 1
    }
    if (this.seqHi > MAX_HI || (this.seqHi === MAX_HI && this.seqLo >= MAX_LO)) {
      this.setPre()
      this.initSeqAndInc()
    }
    this.fillSeq()
    let out = ''
    for (let i = 0; i < TOTAL_LEN; i++) {
      out += String.fromCharCode(this.buf[i]!)
    }
    return out
  }

  reset(): void {
    this.init()
  }

  /**
   * 当全局单例早期在无加密熵源下初始化时，注入密码学随机字节后自动刷新前缀。
   */
  _refreshIfWeak(): void {
    if (this.inited && !this.strongPrefix) {
      this.reset()
    }
  }
}

export const nuid = new Nuid()

/**
 * 允许微信等异步硬件随机源（wx.getRandomValues）将安全字节预先注入 NUID 熵池。
 */
export function feedEntropy(raw: ArrayBuffer | Uint8Array): void {
  let bytes: Uint8Array
  if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  } else if (isArrayBuffer(raw)) {
    bytes = new Uint8Array(raw)
  } else {
    return
  }

  for (let i = 0; i < bytes.byteLength && entropyQueue.length < MAX_ENTROPY_BYTES; i++) {
    entropyQueue.push(bytes[i]!)
  }

  if (!hasCryptoEntropy && entropyQueue.length >= PRE_LEN) {
    hasCryptoEntropy = true
    nuid._refreshIfWeak()
  }
}
