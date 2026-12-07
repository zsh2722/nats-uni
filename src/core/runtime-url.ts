const DEFAULT_PORTS: Record<string, string> = {
  'http:': '80',
  'ws:': '80',
  'https:': '443',
  'wss:': '443',
  'ftp:': '21',
}

const URL_RE =
  /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(?:([^:@/?#]+)(?::([^@/?#]*))?@)?(\[[^\]]*\]|[^:/?#[\]]+)(?::(\d*))?([^?#]*)(\?[^#]*)?(#.*)?$/

function resolveDefaultPort(protocol: string): string | undefined {
  return DEFAULT_PORTS[protocol]
}

function normalizePortValue(protocol: string, rawPort: string): string {
  const trimmed = rawPort.trim()
  if (!trimmed) return ''
  if (!/^\d+$/.test(trimmed)) return ''
  const num = Number(trimmed)
  if (!Number.isInteger(num) || num < 0 || num > 65535) return ''
  const normalized = String(num)
  return resolveDefaultPort(protocol) === normalized ? '' : normalized
}

/**
 * 面向微信小程序等缺失全局 WHATWG `URL` 构造器的运行时提供的轻量标准实现。
 * 对齐 @nats-io/nats-core 中 `new URL(...)`、`url.port = ...`、`url.host`、`url.hostname` 等读写语义。
 */
export class MiniAppURL {
  readonly protocol: string
  readonly username: string
  readonly password: string
  readonly hostname: string
  readonly pathname: string
  readonly search: string
  readonly hash: string
  private _port: string

  constructor(input: string, base?: string | MiniAppURL) {
    let raw = String(input).trim()
    if (!raw) {
      throw new TypeError(`Invalid URL: ${input}`)
    }

    if (base !== undefined && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
      const baseUrl = base instanceof MiniAppURL ? base : new MiniAppURL(String(base))
      if (raw.startsWith('/')) {
        raw = `${baseUrl.origin}${raw}`
      } else {
        raw = `${baseUrl.origin}/${raw}`
      }
    }

    const match = URL_RE.exec(raw)
    if (!match) {
      throw new TypeError(`Invalid URL: ${input}`)
    }

    const [, scheme, user = '', pass = '', hostPart = '', rawPort = '', pathPart = '', search = '', hash = ''] =
      match

    this.protocol = `${scheme!.toLowerCase()}:`
    this.username = user
    this.password = pass

    if (hostPart.startsWith('[')) {
      if (!hostPart.endsWith(']') || hostPart.length <= 2) {
        throw new TypeError(`Invalid URL host: ${input}`)
      }
    } else if (!hostPart) {
      throw new TypeError(`Invalid URL host: ${input}`)
    }

    this.hostname = hostPart.toLowerCase()
    this._port = normalizePortValue(this.protocol, rawPort)
    this.pathname = pathPart ? (pathPart.startsWith('/') ? pathPart : `/${pathPart}`) : '/'
    this.search = search
    this.hash = hash
  }

  get port(): string {
    return this._port
  }

  set port(value: string) {
    this._port = normalizePortValue(this.protocol, String(value))
  }

  get host(): string {
    return this._port ? `${this.hostname}:${this._port}` : this.hostname
  }

  get origin(): string {
    return `${this.protocol}//${this.host}`
  }

  get href(): string {
    const auth = this.username
      ? `${this.username}${this.password ? `:${this.password}` : ''}@`
      : ''
    return `${this.protocol}//${auth}${this.host}${this.pathname}${this.search}${this.hash}`
  }

  toString(): string {
    return this.href
  }
}

/**
 * 若运行环境缺少全局 `URL` 构造器（如微信小程序），挂载标准 WHATWG `MiniAppURL`；
 * 若已原生存在（如 H5 / Node），零侵入直接返回。
 */
export function ensureStandardUrl(target: typeof globalThis = globalThis): void {
  const holder = target as { URL?: unknown }
  if (typeof holder.URL === 'function') {
    return
  }
  holder.URL = MiniAppURL
}
