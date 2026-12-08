import { InvalidArgumentError } from './errors'
import { isIP } from './ipparser'
import type { Server, ServerInfo, ServersChanged, URLParseFn } from './types'
import { hostPort } from './url'
import { shuffle } from './util'

function isBareHostPort(u: string): boolean {
  return !/[/?#]/.test(u)
}

export function checkConnectUrls(urls: unknown): void {
  if (urls !== undefined && urls !== null && !Array.isArray(urls)) {
    throw new Error(`connect_urls is not an array: ${JSON.stringify(urls)}`)
  }
}

export class ServerImpl implements Server {
  src: string
  listen: string
  hostname: string
  port: number
  didConnect: boolean
  reconnects: number
  lastConnect: number
  gossiped: boolean
  tlsName: string

  constructor(u: string, gossiped = false) {
    this.src = u
    this.tlsName = ''
    const v = hostPort(u)
    this.listen = v.listen
    this.hostname = v.hostname
    this.port = v.port
    this.didConnect = false
    this.reconnects = 0
    this.lastConnect = 0
    this.gossiped = gossiped
  }

  toString(): string {
    return this.listen
  }

  async resolve(): Promise<ServerImpl[]> {
    return [this]
  }
}

/**
 * 标准 NATS 服务器池管理，1:1 对齐 @nats-io/nats-core 3.5.0 Servers。
 */
export class Servers {
  private servers: ServerImpl[] = []
  private currentServer: ServerImpl | undefined
  private readonly randomize: boolean
  private readonly urlParseFn: URLParseFn | undefined

  constructor(opts: { randomize?: boolean; urlParseFn?: URLParseFn } = {}) {
    this.randomize = opts.randomize || false
    this.urlParseFn = opts.urlParseFn
  }

  setServers(listens: string[]): void {
    if (!Array.isArray(listens) || listens.length === 0) {
      throw InvalidArgumentError.format('servers', 'cannot be empty')
    }
    const urlParseFn = this.urlParseFn
    const existing = new Map<string, ServerImpl>()
    for (const s of this.servers) {
      existing.set(s.listen, s)
    }
    const merged: ServerImpl[] = []
    for (const entry of listens) {
      const hp = urlParseFn ? urlParseFn(entry) : entry
      const { listen } = hostPort(hp)
      const surviving = existing.get(listen)
      const same =
        surviving && (!urlParseFn || isBareHostPort(entry) || surviving.src === hp)
      if (surviving && same) {
        surviving.gossiped = false
        surviving.tlsName = ''
        merged.push(surviving)
      } else {
        merged.push(new ServerImpl(hp))
      }
    }
    if (this.randomize) {
      shuffle(merged)
    }
    this.servers = merged
    if (this.currentServer === undefined || !merged.includes(this.currentServer)) {
      this.currentServer = merged[0]
    }
  }

  clear(): void {
    this.servers.length = 0
  }

  private inheritTLSName(s: ServerImpl): void {
    const cs = this.currentServer
    if (!cs || !isIP(s.hostname)) {
      return
    }
    const name = cs.tlsName || (isIP(cs.hostname) ? '' : cs.hostname)
    if (name) {
      s.tlsName = name
    }
  }

  getCurrentServer(): ServerImpl | undefined {
    return this.currentServer
  }

  addServer(u: string, implicit = false): void {
    const urlParseFn = this.urlParseFn
    u = urlParseFn ? urlParseFn(u) : u
    const s = new ServerImpl(u, implicit)
    if (implicit) {
      this.inheritTLSName(s)
    }
    this.servers.push(s)
  }

  selectServer(): ServerImpl | undefined {
    const t = this.servers.shift()
    if (t) {
      this.servers.push(t)
      this.currentServer = t
    }
    return t
  }

  removeCurrentServer(): void {
    this.removeServer(this.currentServer)
  }

  removeServer(server: ServerImpl | undefined): void {
    if (server) {
      const index = this.servers.indexOf(server)
      if (index > -1) {
        this.servers.splice(index, 1)
      }
    }
  }

  snapshot(): ReadonlyArray<Server> {
    return Servers.freezeAll(this.servers)
  }

  snapshotForHandler(): ReadonlyArray<Server> {
    const cur = this.currentServer
    if (!cur) return this.snapshot()
    const idx = this.servers.indexOf(cur)
    if (idx <= 0) return this.snapshot()
    return Servers.freezeAll([
      cur,
      ...this.servers.slice(0, idx),
      ...this.servers.slice(idx + 1),
    ])
  }

  static freezeAll(arr: ServerImpl[]): ReadonlyArray<Server> {
    return arr.map((s) =>
      Object.freeze({
        hostname: s.hostname,
        port: s.port,
        listen: s.listen,
        src: s.src,
        tlsName: s.tlsName,
        reconnects: s.reconnects,
        lastConnect: s.lastConnect,
        gossiped: s.gossiped,
        didConnect: s.didConnect,
      })
    )
  }

  find(server: Server): ServerImpl | undefined {
    return this.servers.find((s) => s.listen === server.listen)
  }

  setCurrent(server: ServerImpl): void {
    this.currentServer = server
  }

  length(): number {
    return this.servers.length
  }

  next(): ServerImpl | undefined {
    return this.servers.length ? this.servers[0] : undefined
  }

  getServers(): ServerImpl[] {
    return this.servers
  }

  update(info: ServerInfo, encrypted: boolean): ServersChanged {
    checkConnectUrls(info.connect_urls)
    const added: string[] = []
    let deleted: string[] = []
    const urlParseFn = this.urlParseFn
    const discovered = new Map<string, ServerImpl>()

    ;(info.connect_urls ?? []).forEach((u) => {
      if (typeof u !== 'string') {
        return
      }
      try {
        const hp = urlParseFn ? urlParseFn(u, encrypted) : u
        const s = new ServerImpl(hp, true)
        discovered.set(s.listen, s)
      } catch {
        // 忽略无效的集群地址条目
      }
    })

    const toDelete: number[] = []
    this.servers.forEach((s, index) => {
      const u = s.listen
      const reported = discovered.get(u)
      if (s.gossiped && this.currentServer?.listen !== u && reported === undefined) {
        toDelete.push(index)
      }
      if (
        reported &&
        s.gossiped &&
        s.src.startsWith('ws://') &&
        reported.src.startsWith('wss://')
      ) {
        s.src = reported.src
        s.reconnects = 0
        s.didConnect = false
        s.lastConnect = 0
      }
      discovered.delete(u)
    })

    toDelete.reverse()
    toDelete.forEach((index) => {
      const removed = this.servers.splice(index, 1)
      if (removed[0]) {
        deleted = deleted.concat(removed[0].listen)
      }
    })

    discovered.forEach((v, k) => {
      if (encrypted === true) {
        this.inheritTLSName(v)
      }
      this.servers.push(v)
      added.push(k)
    })

    if (this.randomize && added.length > 0) {
      const cur = this.currentServer
      const others = this.servers.filter((s) => s !== cur)
      shuffle(others)
      this.servers = cur ? [cur, ...others] : others
    }

    return { added, deleted }
  }
}
