export type Payload = Uint8Array | string

export type MsgCallback<T = Msg> = (err: Error | null, msg: T) => void | Promise<void>

export interface ServerInfo {
  auth_required?: boolean
  client_id: number
  client_ip?: string
  cluster?: string
  connect_urls?: string[]
  git_commit?: string
  go: string
  headers?: boolean
  host: string
  jetstream?: boolean
  ldm?: boolean
  max_payload: number
  nonce?: string
  port: number
  proto: number
  server_id: string
  server_name: string
  tls_available?: boolean
  tls_required?: boolean
  tls_verify?: boolean
  version: string
  api_lvl?: number
}

export interface Stats {
  inBytes: number
  outBytes: number
  inMsgs: number
  outMsgs: number
}

export type DisconnectStatus = { type: 'disconnect'; server: string }
export type ReconnectStatus = { type: 'reconnect'; server: string }
export type ReconnectingStatus = { type: 'reconnecting' }
export type ClusterUpdateStatus = { type: 'update'; added?: string[]; deleted?: string[] }
export type LDMStatus = { type: 'ldm'; server: string }
export type ServerErrorStatus = { type: 'error'; error: Error }
export type ClientPingStatus = { type: 'ping'; pendingPings: number }
export type StaleConnectionStatus = { type: 'staleConnection' }
export type ForceReconnectStatus = { type: 'forceReconnect' }
export type CloseStatus = { type: 'close' }

export type Status =
  | DisconnectStatus
  | ReconnectStatus
  | ReconnectingStatus
  | ClusterUpdateStatus
  | LDMStatus
  | ServerErrorStatus
  | ClientPingStatus
  | StaleConnectionStatus
  | ForceReconnectStatus
  | CloseStatus

export const Match = {
  Exact: 'exact',
  CanonicalMIME: 'canonical',
  IgnoreCase: 'insensitive',
} as const
export type Match = (typeof Match)[keyof typeof Match]

export interface MsgHdrs extends Iterable<[string, string[]]> {
  hasError: boolean
  status: string
  code: number
  description: string
  get(k: string, match?: Match): string
  set(k: string, v: string, match?: Match): void
  append(k: string, v: string, match?: Match): void
  has(k: string, match?: Match): boolean
  keys(): string[]
  values(k: string, match?: Match): string[]
  delete(k: string, match?: Match): void
  last(k: string, match?: Match): string
}

export interface PublishOptions {
  reply?: string
  headers?: MsgHdrs
}

export interface Msg {
  subject: string
  sid: number
  reply?: string
  data: Uint8Array
  headers?: MsgHdrs
  respond(data?: Payload, opts?: PublishOptions): boolean
  json<T = unknown>(): T
  string(): string
}

export interface SubscriptionOptions {
  queue?: string
  max?: number
  timeout?: number
  callback?: MsgCallback<Msg>
}

export interface Subscription extends AsyncIterable<Msg> {
  unsubscribe(max?: number): void
  drain(): Promise<void>
  isDraining(): boolean
  isClosed(): boolean
  getSubject(): string
  getMax(): number | undefined
  getReceived(): number
  getProcessed(): number
  getPending(): number
  getID(): number
  readonly closed: Promise<void | Error>
}

export interface RequestOptions {
  timeout?: number
  headers?: MsgHdrs
  noMux?: boolean
  reply?: string
}

export type Authenticator =
  | { auth_token?: string; user?: string; pass?: string; jwt?: string }
  | ((nonce?: string) => { auth_token?: string; user?: string; pass?: string; jwt?: string } | Promise<{ auth_token?: string; user?: string; pass?: string; jwt?: string }>)

export interface ConnectionOptions {
  servers?: string[] | string
  name?: string
  token?: string
  user?: string
  pass?: string
  authenticator?: Authenticator
  echo?: boolean
  noEcho?: boolean
  pedantic?: boolean
  verbose?: boolean
  headers?: boolean
  timeout?: number
  pingInterval?: number
  maxPingOut?: number
  reconnect?: boolean
  maxReconnectAttempts?: number
  reconnectTimeWait?: number
  reconnectJitter?: number
  waitOnFirstConnect?: boolean
  ignoreClusterUpdates?: boolean
  inboxPrefix?: string
  debug?: boolean
}

export interface NatsConnection {
  info?: ServerInfo
  closed(): Promise<void | Error>
  close(): Promise<void>
  publish(subject: string, payload?: Payload, options?: PublishOptions): void
  subscribe(subject: string, opts?: SubscriptionOptions): Subscription
  request(subject: string, payload?: Payload, opts?: RequestOptions): Promise<Msg>
  flush(): Promise<void>
  drain(): Promise<void>
  isClosed(): boolean
  isDraining(): boolean
  getServer(): string
  status(): AsyncIterable<Status>
  stats(): Stats
  rtt(): Promise<number>
  reconnect(): Promise<void>
}

export interface SocketOpenEvent {
  header?: Record<string, string>
}

export interface SocketMessageEvent {
  data: ArrayBuffer | Uint8Array | string
}

export interface SocketCloseEvent {
  code?: number
  reason?: string
  wasClean?: boolean
}

export interface SocketErrorEvent {
  message?: string
  errMsg?: string
  error?: unknown
}

/**
 * 面向多端统一抽象的底层 Socket 任务句柄。
 */
export interface SocketTaskLike {
  send(data: ArrayBuffer): Promise<void> | void
  close(code?: number, reason?: string): void
  onOpen(listener: (event: SocketOpenEvent) => void): void
  onMessage(listener: (event: SocketMessageEvent) => void): void
  onClose(listener: (event: SocketCloseEvent) => void): void
  onError(listener: (event: SocketErrorEvent) => void): void
}

export interface SocketConnectOptions {
  url: string
  protocols?: string[]
  headers?: Record<string, string>
  timeout?: number
}

/**
 * 平台 Socket 适配器契约，隔离 H5 / uni-app / 微信小程序差异。
 */
export interface SocketAdapter {
  readonly name: string
  connect(options: SocketConnectOptions): SocketTaskLike
}

/**
 * 平台密码学安全随机字节源（例如微信小程序 `wx.getRandomValues`）。
 */
export type RandomBytesSource = (length: number) => Promise<ArrayBuffer | Uint8Array>

export interface UniNatsConnectionOptions extends ConnectionOptions {
  /** 自定义 Socket 适配器（优先级高于自动环境检测） */
  adapter?: SocketAdapter
  /** WebSocket 握手请求头（仅支持该能力的小程序/自定义适配器生效） */
  socketHeaders?: Record<string, string>
  /** WebSocket 子协议列表 */
  socketProtocols?: string[]
  /** 底层 Socket 建连超时（毫秒） */
  socketTimeout?: number
  /**
   * `true`: 强制所有服务端走 wss；
   * `null`: 强制所有服务端走 ws；
   * 未设置: 按各服务端 URL 协议决定（裸主机默认 wss）。
   */
  wssOnly?: boolean | null
}
