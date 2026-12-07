import { decodeUtf8, Empty, encodeUtf8 } from './binary'
import { InvalidArgumentError } from './errors'
import { Match, type MsgHdrs } from './types'

const HEADER_VERSION = 'NATS/1.0'
const CR_LF = '\r\n'

export function canonicalMIMEHeaderKey(k: string): string {
  return k
    .toLowerCase()
    .split('-')
    .map((part) => (part.length > 0 ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
    .join('-')
}

function normalizeKey(k: string, match: Match = Match.CanonicalMIME): string {
  switch (match) {
    case Match.Exact:
      return k
    case Match.IgnoreCase:
      return k.toLowerCase()
    case Match.CanonicalMIME:
    default:
      return canonicalMIMEHeaderKey(k)
  }
}

function validateHeaderToken(key: string): void {
  if (!key || /[:\r\n\s]/.test(key)) {
    throw new InvalidArgumentError(`invalid header key '${key}'`)
  }
}

function sanitizeHeaderValue(value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new InvalidArgumentError('header values cannot contain CR or LF')
  }
  return value
}

/**
 * 标准 NATS/1.0 消息头实现，对齐 @nats-io/nats-core MsgHdrs 接口与语义。
 */
export class MsgHdrsImpl implements MsgHdrs {
  code = 0
  status = ''
  description = ''
  private readonly entries = new Map<string, string[]>()

  constructor(code?: number, description?: string) {
    if (code !== undefined) {
      this.code = code
      this.description = description || ''
      this.status = this.description ? `${code} ${this.description}` : String(code)
    }
  }

  get hasError(): boolean {
    return this.code >= 300
  }

  private findKeys(k: string, match: Match = Match.CanonicalMIME): string[] {
    if (match === Match.Exact) {
      return this.entries.has(k) ? [k] : []
    }
    const target = normalizeKey(k, match)
    const matched: string[] = []
    for (const key of this.entries.keys()) {
      if (normalizeKey(key, match) === target) {
        matched.push(key)
      }
    }
    return matched
  }

  get(k: string, match: Match = Match.CanonicalMIME): string {
    const vals = this.values(k, match)
    return vals.length > 0 ? vals[0]! : ''
  }

  last(k: string, match: Match = Match.CanonicalMIME): string {
    const vals = this.values(k, match)
    return vals.length > 0 ? vals[vals.length - 1]! : ''
  }

  set(k: string, v: string, match: Match = Match.CanonicalMIME): void {
    validateHeaderToken(k)
    const val = sanitizeHeaderValue(v)
    this.delete(k, match)
    const storedKey = match === Match.Exact ? k : canonicalMIMEHeaderKey(k)
    this.entries.set(storedKey, [val])
  }

  append(k: string, v: string, match: Match = Match.CanonicalMIME): void {
    validateHeaderToken(k)
    const val = sanitizeHeaderValue(v)
    const keys = this.findKeys(k, match)
    if (keys.length > 0) {
      this.entries.get(keys[0]!)!.push(val)
    } else {
      const storedKey = match === Match.Exact ? k : canonicalMIMEHeaderKey(k)
      this.entries.set(storedKey, [val])
    }
  }

  has(k: string, match: Match = Match.CanonicalMIME): boolean {
    return this.findKeys(k, match).length > 0
  }

  keys(): string[] {
    return Array.from(this.entries.keys())
  }

  values(k: string, match: Match = Match.CanonicalMIME): string[] {
    const keys = this.findKeys(k, match)
    const out: string[] = []
    for (const key of keys) {
      const list = this.entries.get(key)
      if (list) out.push(...list)
    }
    return out
  }

  delete(k: string, match: Match = Match.CanonicalMIME): void {
    const keys = this.findKeys(k, match)
    for (const key of keys) {
      this.entries.delete(key)
    }
  }

  size(): number {
    return this.entries.size
  }

  [Symbol.iterator](): Iterator<[string, string[]]> {
    return this.entries.entries()
  }
}

export function headers(code?: number, description?: string): MsgHdrs {
  return new MsgHdrsImpl(code, description)
}

export function encodeHeaders(hdrs?: MsgHdrs): Uint8Array {
  if (!hdrs) return Empty
  const statusLine = hdrs.status ? `${HEADER_VERSION} ${hdrs.status}` : HEADER_VERSION
  const lines: string[] = [statusLine]
  for (const [k, vals] of hdrs) {
    for (const v of vals) {
      lines.push(`${k}: ${v}`)
    }
  }
  if (lines.length === 1 && !hdrs.status) {
    return Empty
  }
  return encodeUtf8(`${lines.join(CR_LF)}${CR_LF}${CR_LF}`)
}

export function decodeHeaders(bytes: Uint8Array): MsgHdrs {
  const hdrs = new MsgHdrsImpl()
  if (bytes.byteLength === 0) return hdrs

  const text = decodeUtf8(bytes)
  const lines = text.split(CR_LF)
  const first = (lines[0] || '').trim()
  if (!first.startsWith(HEADER_VERSION)) {
    return hdrs
  }

  const statusPart = first.slice(HEADER_VERSION.length).trim()
  if (statusPart) {
    hdrs.status = statusPart
    const sp = statusPart.indexOf(' ')
    if (sp > 0) {
      hdrs.code = Number(statusPart.slice(0, sp)) || 0
      hdrs.description = statusPart.slice(sp + 1).trim()
    } else {
      hdrs.code = Number(statusPart) || 0
    }
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const value = line.slice(colon + 1).trim()
    if (key) {
      hdrs.append(key, value, Match.Exact)
    }
  }

  return hdrs
}
