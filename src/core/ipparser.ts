const IPv4LEN = 4
const IPv6LEN = 16
const ASCII0 = 48
const ASCII9 = 57
const ASCIIA = 65
const ASCIIF = 70
const ASCIIa = 97
const ASCIIf = 102
const BIG = 0xffffff

export function ipV4(a: number, b: number, c: number, d: number): Uint8Array {
  const ip = new Uint8Array(IPv6LEN)
  ip[10] = 0xff
  ip[11] = 0xff
  ip[12] = a
  ip[13] = b
  ip[14] = c
  ip[15] = d
  return ip
}

export function isIP(h: string): boolean {
  return parseIP(h) !== undefined
}

export function parseIP(h: string): Uint8Array | undefined {
  for (let i = 0; i < h.length; i++) {
    const ch = h[i]
    if (ch === '.') return parseIPv4(h)
    if (ch === ':') return parseIPv6(h)
  }
  return undefined
}

function parseIPv4(s: string): Uint8Array | undefined {
  const ip = new Uint8Array(IPv4LEN)
  for (let i = 0; i < IPv4LEN; i++) {
    if (s.length === 0) {
      return undefined
    }
    if (i > 0) {
      if (s[0] !== '.') {
        return undefined
      }
      s = s.substring(1)
    }
    const { n, c, ok } = dtoi(s)
    if (!ok || n > 0xff) {
      return undefined
    }
    s = s.substring(c)
    ip[i] = n
  }
  if (s.length !== 0) {
    return undefined
  }
  return ipV4(ip[0]!, ip[1]!, ip[2]!, ip[3]!)
}

function parseIPv6(s: string): Uint8Array | undefined {
  const ip = new Uint8Array(IPv6LEN)
  let ellipsis = -1
  if (s.length >= 2 && s[0] === ':' && s[1] === ':') {
    ellipsis = 0
    s = s.substring(2)
    if (s.length === 0) {
      return ip
    }
  }
  let i = 0
  while (i < IPv6LEN) {
    const { n, c, ok } = xtoi(s)
    if (!ok || n > 0xffff) {
      return undefined
    }
    if (c < s.length && s[c] === '.') {
      if (ellipsis < 0 && i !== IPv6LEN - IPv4LEN) {
        return undefined
      }
      if (i + IPv4LEN > IPv6LEN) {
        return undefined
      }
      const ip4 = parseIPv4(s)
      if (ip4 === undefined) {
        return undefined
      }
      ip[i] = ip4[12]!
      ip[i + 1] = ip4[13]!
      ip[i + 2] = ip4[14]!
      ip[i + 3] = ip4[15]!
      s = ''
      i += IPv4LEN
      break
    }
    ip[i] = n >> 8
    ip[i + 1] = n
    i += 2
    s = s.substring(c)
    if (s.length === 0) {
      break
    }
    if (s[0] !== ':' || s.length === 1) {
      return undefined
    }
    s = s.substring(1)
    if (s[0] === ':') {
      if (ellipsis >= 0) {
        return undefined
      }
      ellipsis = i
      s = s.substring(1)
      if (s.length === 0) {
        break
      }
    }
  }
  if (s.length !== 0) {
    return undefined
  }
  if (i < IPv6LEN) {
    if (ellipsis < 0) {
      return undefined
    }
    const n = IPv6LEN - i
    for (let j = i - 1; j >= ellipsis; j--) {
      ip[j + n] = ip[j]!
    }
    for (let j = ellipsis + n - 1; j >= ellipsis; j--) {
      ip[j] = 0
    }
  } else if (ellipsis >= 0) {
    return undefined
  }
  return ip
}

function dtoi(s: string): { n: number; c: number; ok: boolean } {
  let i = 0
  let n = 0
  for (i = 0; i < s.length && ASCII0 <= s.charCodeAt(i) && s.charCodeAt(i) <= ASCII9; i++) {
    n = n * 10 + (s.charCodeAt(i) - ASCII0)
    if (n >= BIG) {
      return { n: BIG, c: i, ok: false }
    }
  }
  if (i === 0) {
    return { n: 0, c: 0, ok: false }
  }
  return { n, c: i, ok: true }
}

function xtoi(s: string): { n: number; c: number; ok: boolean } {
  let n = 0
  let i = 0
  for (i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    if (ASCII0 <= ch && ch <= ASCII9) {
      n = n * 16 + (ch - ASCII0)
    } else if (ASCIIa <= ch && ch <= ASCIIf) {
      n = n * 16 + (ch - ASCIIa + 10)
    } else if (ASCIIA <= ch && ch <= ASCIIF) {
      n = n * 16 + (ch - ASCIIA + 10)
    } else {
      break
    }
    if (n >= BIG) {
      return { n: 0, c: i, ok: false }
    }
  }
  if (i === 0) {
    return { n: 0, c: i, ok: false }
  }
  return { n, c: i, ok: true }
}
