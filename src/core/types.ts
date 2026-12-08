import type { AbortSignalLike } from './runtime'

export type Payload = Uint8Array | string

export type MsgCallback<T = Msg> = (err: Error | null, msg: T) => void | Promise<never> | Promise<void>

export type CallbackFn = () => void

export type CallbackOptionalErrorFn = (err: Error | void) => void

export interface ConnectionClosedListener {
  connectionClosedCallback: CallbackOptionalErrorFn
}

export interface Deferred<T> extends Promise<T> {
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

export interface Timeout<T> extends Promise<T> {
  cancel(): void
}

export interface Delay extends Promise<void> {
  cancel(): void
}

export interface Backoff {
  backoff(attempt: number): number
}

export interface SemVer {
  major: number
  minor: number
  micro: number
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
export type SlowConsumerStatus = { type: 'slowConsumer'; sub: Subscription; pending: number }
export type CloseStatus = { type: 'close' }
export type AuthenticatorPendingStatus = {
  type: 'authenticatorPending'
  server: string
  pending: number
}

export type Status =
  | DisconnectStatus
  | ReconnectStatus
  | ReconnectingStatus
  | ClusterUpdateStatus
  | LDMStatus
  | ServerErrorStatus
  | ClientPingStatus
  | StaleConnectionStatus
  | SlowConsumerStatus
  | ForceReconnectStatus
  | CloseStatus
  | AuthenticatorPendingStatus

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

export interface Server {
  readonly hostname: string
  readonly port: number
  readonly listen: string
  readonly src: string
  readonly tlsName: string
  readonly reconnects: number
  readonly lastConnect: number
  readonly gossiped: boolean
  readonly didConnect: boolean
}

export type ReconnectToServerHandler = (
  pool: ReadonlyArray<Server>,
  info: ServerInfo | null
) => Server | { server: Server; delay: number } | null

export type FirstConnectFn = (failure: {
  server: string
  error: Error
  attempts: number
}) => boolean

export interface ServersChanged {
  readonly added: string[]
  readonly deleted: string[]
}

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

export interface TraceOptions {
  traceDestination?: string
  traceOnly?: boolean
}

export interface PublishOptions extends TraceOptions {
  reply?: string
  headers?: MsgHdrs
}

export interface RequestOptions extends TraceOptions {
  timeout: number
  headers?: MsgHdrs
  noMux?: boolean
  reply?: string
}

export type RequestStrategy = 'timer' | 'count' | 'stall' | 'sentinel'

export type SentinelFn = (msg: Msg) => boolean | Error

export interface RequestManyOptions extends TraceOptions {
  strategy: RequestStrategy | SentinelFn | SentinelFn[]
  maxWait: number
  timeout?: number
  headers?: MsgHdrs
  maxMessages?: number
  noMux?: boolean
  stall?: number
}

export interface Stats {
  inBytes: number
  outBytes: number
  inMsgs: number
  outMsgs: number
}

export interface ContextPermission {
  deny?: string[]
  allow?: string[]
}

export interface ContextResponsePermission {
  max: number
  ttl: number
}

export interface ContextServer {
  name: string
  host: string
  id: string
  version: string
  tags: string[]
  jetstream: boolean
  flags: number
  seq: number
  time: Date
}

export interface ContextUser {
  user: string
  account: string
  permissions?: {
    publish?: ContextPermission
    subscribe?: ContextPermission
    responses?: ContextResponsePermission
  }
}

export interface Context {
  server: ContextServer
  data: ContextUser
}

export interface RequestInfo {
  acc: string
  rtt: number
  start?: Date
  host?: string
  id?: string
  svc?: string
  user?: string
  name?: string
  lang?: string
  ver?: string
  server?: string
  cluster?: string
  alts?: string[]
  stop?: Date
  jwt?: string
  issuer_key?: string
  name_tag?: string
  tags?: string[]
  client_type?: string
  client_id?: string
  nonce?: string
}

export type ReviverFn = (key: string, value: unknown) => unknown

export interface Msg {
  subject: string
  sid: number
  reply?: string
  data: Uint8Array
  headers?: MsgHdrs
  respond(payload?: Payload, opts?: PublishOptions): boolean
  respondRequest(
    payload?: Payload,
    opts?: Partial<Omit<RequestOptions, 'noMux' | 'reply'>>
  ): Promise<Msg>
  json<T = unknown>(reviver?: ReviverFn): T
  string(): string
  size(): number
  requestInfo(): RequestInfo | null
}

export interface SubOpts<T> {
  queue?: string
  max?: number
  timeout?: number
  callback?: MsgCallback<T>
  slow?: number
}

export type SubscriptionOptions = SubOpts<Msg>

export interface Subscription extends AsyncIterable<Msg> {
  closed: Promise<void | Error>
  unsubscribe(max?: number): void
  drain(): Promise<void>
  [Symbol.asyncDispose]?(): Promise<void>
  isDraining(): boolean
  isClosed(): boolean
  callback: MsgCallback<Msg>
  getSubject(): string
  getReceived(): number
  getProcessed(): number
  getPending(): number
  getID(): number
  getMax(): number | undefined
}

export interface QueuedIterator<T> {
  [Symbol.asyncIterator](): AsyncIterator<T>
  stop(err?: Error): void
  getProcessed(): number
  getPending(): number
  getReceived(): number
}

export interface SyncIterator<T> {
  next(): Promise<T | null>
}

export interface Dispatcher<T> {
  push(v: T | CallbackFn): void
}

export interface Publisher {
  publish(subject: string, data?: Payload, options?: PublishOptions): void
}

export interface Replier extends Publisher {
  pubRequest(
    subject: string,
    data: Payload,
    opts: { timeout: number; headers?: MsgHdrs } & TraceOptions
  ): Promise<Msg>
}

export interface Request {
  token: string
  requestSubject: string
  received: number
  resolver(err: Error | null, msg: Msg): void
  cancel(err?: Error): void
}

export type NoAuth = void

export interface TokenAuth {
  auth_token: string
}

export interface UserPass {
  user: string
  pass?: string
}

export interface NKeyAuth {
  nkey: string
  sig: string
}

export interface JwtAuth {
  jwt: string
  nkey?: string
  sig?: string
}

export type Auth = NoAuth | TokenAuth | UserPass | NKeyAuth | JwtAuth

export interface Authenticator {
  (nonce?: string, signal?: AbortSignalLike): Auth | Promise<Auth>
}

/**
 * 零依赖 NKey 签名器注入接口，支持用户注入本地私钥签名器、WebCrypto 或远程签名服务。
 */
export interface NKeySigner {
  getPublicKey(): string
  sign(
    input: Uint8Array,
    signal?: AbortSignalLike
  ): Uint8Array | string | Promise<Uint8Array | string>
}

/**
 * 兼容 @nats-io/nkeys 形状的种子解析器接口（用于 nkeyAuthenticator / credsAuthenticator 零依赖注入）。
 */
export interface NKeySeedProvider {
  fromSeed(seed: Uint8Array): NKeySigner
  encode?(sig: Uint8Array): string
}

export type DebugFn = (direction: '>' | '<', frame: Uint8Array, err?: Error) => void | undefined

export interface TlsOptions {
  handshakeFirst?: boolean
  certFile?: string
  cert?: string
  caFile?: string
  ca?: string
  keyFile?: string
  key?: string
}

export interface DnsResolveFn {
  (h: string): Promise<string[]>
}

export interface URLParseFn {
  (u: string, encrypted?: boolean): string
}

export type WsSocketFactory = (
  u: string,
  opts: ConnectionOptions
) => Promise<{ socket: WebSocket }>

export interface ConnectionOptions {
  authenticator?: Authenticator | Authenticator[]
  debug?: boolean | DebugFn
  maxPingOut?: number
  maxReconnectAttempts?: number
  name?: string
  echo?: boolean
  noEcho?: boolean
  noRandomize?: boolean
  pass?: string
  pedantic?: boolean
  pingInterval?: number
  port?: number
  reconnect?: boolean
  reconnectDelayHandler?: () => number
  reconnectJitter?: number
  reconnectJitterTLS?: number
  reconnectTimeWait?: number
  servers?: Array<string> | string
  timeout?: number
  tls?: TlsOptions | null
  token?: string
  user?: string
  verbose?: boolean
  waitOnFirstConnect?: boolean | FirstConnectFn
  ignoreClusterUpdates?: boolean
  inboxPrefix?: string
  ignoreAuthErrorAbort?: boolean
  noAsyncTraces?: boolean
  resolve?: boolean
  reconnectToServer?: ReconnectToServerHandler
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

export interface SocketAdapter {
  readonly name: string
  connect(options: SocketConnectOptions): SocketTaskLike
}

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
  /** W3C 自定义 WebSocket 工厂（对齐 @nats-io/nats-core WsConnectionOptions） */
  wsFactory?: WsSocketFactory
  /**
   * `true`: 强制所有服务端走 wss；
   * `null`: 强制所有服务端走 ws；
   * 未设置: 按各服务端 URL 协议决定（裸主机默认 wss）。
   */
  wssOnly?: boolean | null
}

export type WsConnectionOptions = UniNatsConnectionOptions

export interface NatsConnection {
  info?: ServerInfo
  closed(): Promise<void | Error>
  close(): Promise<void>
  publish(subject: string, payload?: Payload, options?: PublishOptions): void
  publishMessage(msg: Msg): void
  respondMessage(msg: Msg): boolean
  subscribe(subject: string, opts?: SubscriptionOptions): Subscription
  request(subject: string, payload?: Payload, opts?: Partial<RequestOptions>): Promise<Msg>
  requestMany(
    subject: string,
    payload?: Payload,
    opts?: Partial<RequestManyOptions>
  ): Promise<AsyncIterable<Msg>>
  flush(): Promise<void>
  drain(): Promise<void>
  [Symbol.asyncDispose]?(): Promise<void>
  isClosed(): boolean
  isDraining(): boolean
  getServer(): string
  setServers(servers: string[]): void
  getServers(): ReadonlyArray<Server>
  status(): AsyncIterable<Status>
  stats(): Stats
  rtt(): Promise<number>
  reconnect(): Promise<void>
  context(): Promise<Context>
  getServerVersion(): SemVer | undefined
}
