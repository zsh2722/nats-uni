import { InvalidArgumentError } from './errors'
import { decodeUtf8, encodeUtf8 } from './runtime'
import { Match, type MsgHdrs } from './types'

const HEADER = 'NATS/1.0'

/**
 * 将 header key 转换为规范 MIME 格式，并按 RFC 822 校验（可打印 ASCII 33..126 且不含冒号）。
 */
export function canonicalMIMEHeaderKey(k: string): string {
  const a = 97
  const A = 65
  const Z = 90
  const z = 122
  const dash = 45
  const colon = 58
  const start = 33
  const end = 126
  const toLower = a - A
  let upper = true
  const buf = new Array<number>(k.length)
  for (let i = 0; i < k.length; i++) {
    let c = k.charCodeAt(i)
    if (c === colon || c < start || c > end) {
      throw InvalidArgumentError.format('header', `'${k[i]}' is not a valid character in a header name`)
    }
    if (upper && a <= c && c <= z) {
      c -= toLower
    } else if (!upper && A <= c && c <= Z) {
      c += toLower
    }
    buf[i] = c
    upper = c === dash
  }
  return String.fromCharCode(...buf)
}

export function headers(code = 0, description = ''): MsgHdrs {
  if (code === 0 && description !== '') {
    throw InvalidArgumentError.format('code', 'is required')
  } else if (code > 0 && description === '') {
    throw InvalidArgumentError.format('description', 'is required')
  }
  return new MsgHdrsImpl(code, description)
}

/**
 * 标准 NATS/1.0 消息头实现，1:1 对齐 @nats-io/nats-core 3.5.0。
 */
export class MsgHdrsImpl implements MsgHdrs {
  _code: number
  headers: Map<string, string[]>
  _description: string

  constructor(code = 0, description = '') {
    this._code = code
    this._description = description
    this.headers = new Map()
  }

  [Symbol.iterator](): Iterator<[string, string[]]> {
    return this.headers.entries()
  }

  size(): number {
    return this.headers.size
  }

  equals(mh?: MsgHdrsImpl): boolean {
    if (mh && this.headers.size === mh.headers.size && this._code === mh._code) {
      for (const [k, v] of this.headers) {
        const a = mh.values(k)
        if (v.length !== a.length) {
          return false
        }
        const vv = [...v].sort()
        const aa = [...a].sort()
        for (let i = 0; i < vv.length; i++) {
          if (vv[i] !== aa[i]) {
            return false
          }
        }
      }
      return true
    }
    return false
  }

  static decode(a: Uint8Array): MsgHdrsImpl {
    const mh = new MsgHdrsImpl()
    if (a.byteLength === 0) return mh
    const s = decodeUtf8(a)
    const lines = s.split('\r\n')
    const h = lines[0] || ''
    if (h !== HEADER) {
      let str = h.replace(HEADER, '').trim()
      if (str.length > 0) {
        mh._code = parseInt(str, 10)
        if (isNaN(mh._code)) {
          mh._code = 0
        }
        const scode = mh._code.toString()
        str = str.replace(scode, '')
        mh._description = str.trim()
      }
    }
    if (lines.length >= 1) {
      lines.slice(1).forEach((line) => {
        if (line) {
          const idx = line.indexOf(':')
          if (idx > -1) {
            const k = line.slice(0, idx)
            const v = line.slice(idx + 1).trim()
            mh.append(k, v)
          }
        }
      })
    }
    return mh
  }

  toString(): string {
    if (this.headers.size === 0 && this._code === 0) {
      return ''
    }
    let s = HEADER
    if (this._code > 0) {
      s += this._description !== '' ? ` ${this._code} ${this._description}` : ` ${this._code}`
    }
    for (const [k, v] of this.headers) {
      for (let i = 0; i < v.length; i++) {
        s = `${s}\r\n${k}: ${v[i]}`
      }
    }
    return `${s}\r\n\r\n`
  }

  encode(): Uint8Array {
    return encodeUtf8(this.toString())
  }

  static validHeaderValue(k: string): string {
    const inv = /[\r\n]/
    if (inv.test(k)) {
      throw InvalidArgumentError.format('header', 'values cannot contain \\r or \\n')
    }
    return k.trim()
  }

  keys(): string[] {
    const keys: string[] = []
    for (const sk of this.headers.keys()) {
      keys.push(sk)
    }
    return keys
  }

  findKeys(k: string, match: Match = Match.Exact): string[] {
    const keys = this.keys()
    switch (match) {
      case Match.Exact:
        return keys.filter((v) => v === k)
      case Match.CanonicalMIME: {
        const ck = canonicalMIMEHeaderKey(k)
        return keys.filter((v) => v === ck)
      }
      default: {
        const lci = k.toLowerCase()
        return keys.filter((v) => lci === v.toLowerCase())
      }
    }
  }

  get(k: string, match: Match = Match.Exact): string {
    const keys = this.findKeys(k, match)
    if (keys.length) {
      const v = this.headers.get(keys[0]!)
      if (v && v.length > 0) {
        return v[0]!
      }
    }
    return ''
  }

  last(k: string, match: Match = Match.Exact): string {
    const keys = this.findKeys(k, match)
    if (keys.length) {
      const v = this.headers.get(keys[0]!)
      if (v && v.length > 0) {
        return v[v.length - 1]!
      }
    }
    return ''
  }

  has(k: string, match: Match = Match.Exact): boolean {
    return this.findKeys(k, match).length > 0
  }

  set(k: string, v: string, match: Match = Match.Exact): void {
    this.delete(k, match)
    this.append(k, v, match)
  }

  append(k: string, v: string, match: Match = Match.Exact): void {
    const ck = canonicalMIMEHeaderKey(k)
    if (match === Match.CanonicalMIME) {
      k = ck
    }
    const keys = this.findKeys(k, match)
    k = keys.length > 0 ? keys[0]! : k
    const value = MsgHdrsImpl.validHeaderValue(v)
    let a = this.headers.get(k)
    if (!a) {
      a = []
      this.headers.set(k, a)
    }
    a.push(value)
  }

  values(k: string, match: Match = Match.Exact): string[] {
    const buf: string[] = []
    const keys = this.findKeys(k, match)
    keys.forEach((v) => {
      const values = this.headers.get(v)
      if (values) {
        buf.push(...values)
      }
    })
    return buf
  }

  delete(k: string, match: Match = Match.Exact): void {
    const keys = this.findKeys(k, match)
    keys.forEach((v) => {
      this.headers.delete(v)
    })
  }

  get hasError(): boolean {
    return this._code >= 300
  }

  get status(): string {
    return `${this._code} ${this._description}`.trim()
  }

  toRecord(): Record<string, string[]> {
    const data: Record<string, string[]> = {}
    this.keys().forEach((v) => {
      data[v] = this.values(v)
    })
    return data
  }

  get code(): number {
    return this._code
  }

  get description(): string {
    return this._description
  }

  static fromRecord(r: Record<string, string | string[]>): MsgHdrsImpl {
    const h = new MsgHdrsImpl()
    for (const k in r) {
      const v = r[k]
      if (v === undefined) continue
      for (const e of Array.isArray(v) ? v : [v]) {
        h.append(k, `${e}`)
      }
    }
    return h
  }
}

export function encodeHeaders(hdrs?: MsgHdrs): Uint8Array {
  if (!hdrs) return encodeUtf8('')
  if (hdrs instanceof MsgHdrsImpl) {
    return hdrs.encode()
  }
  const mh = new MsgHdrsImpl(hdrs.code, hdrs.description)
  for (const [k, vals] of hdrs) {
    for (const v of vals) {
      mh.append(k, v)
    }
  }
  return mh.encode()
}

export function decodeHeaders(bytes: Uint8Array): MsgHdrs {
  return MsgHdrsImpl.decode(bytes)
}
