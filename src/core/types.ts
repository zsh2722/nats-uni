import type { ConnectionOptions } from '@nats-io/nats-core'

/**
 * 标准化的结构错误码，便于调用方精准定位运行环境或适配器问题。
 */
export type NatsUniErrorCode =
  | 'UNSUPPORTED_RUNTIME'
  | 'CRYPTO_UNAVAILABLE'
  | 'CRYPTO_POOL_EXHAUSTED'
  | 'SOCKET_CONNECT_FAILED'
  | 'INVALID_URL'
  | 'INVALID_OPTION'

/**
 * nats-uni 抛出的显式异常，不静默吞错或隐式降级。
 */
export class NatsUniError extends Error {
  readonly code: NatsUniErrorCode

  constructor(code: NatsUniErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'NatsUniError'
    this.code = code
  }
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
 * 平台密码学安全随机字节源（用于非标准环境填充 W3C crypto 熵池）。
 */
export type RandomBytesSource = (length: number) => Promise<ArrayBuffer | Uint8Array>

/**
 * nats-uni 连接参数，完全兼容 @nats-io/nats-core ConnectionOptions。
 */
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
  /** 微信小程序等非标准环境预热安全随机熵池大小（字节，默认 256） */
  cryptoPoolSize?: number
}
