/**
 * 标准错误基类，对齐 NATS.js v3 错误体系。
 */
export class NatsError extends Error {
  readonly code: string

  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'NatsError'
    this.code = code
  }
}

export class ConnectionError extends NatsError {
  constructor(message = 'connection error', options?: ErrorOptions) {
    super(message, 'CONNECTION_REFUSED', options)
    this.name = 'ConnectionError'
  }
}

export class TimeoutError extends NatsError {
  constructor(message = 'timeout') {
    super(message, 'TIMEOUT')
    this.name = 'TimeoutError'
  }
}

export class NoRespondersError extends NatsError {
  constructor(subject?: string) {
    super(subject ? `no responders available for '${subject}'` : 'no responders', '503')
    this.name = 'NoRespondersError'
  }
}

export class AuthorizationError extends NatsError {
  constructor(message = 'authorization violation') {
    super(message, 'AUTHORIZATION_VIOLATION')
    this.name = 'AuthorizationError'
  }
}

export class PermissionViolationError extends NatsError {
  constructor(message = 'permissions violation') {
    super(message, 'PERMISSIONS_VIOLATION')
    this.name = 'PermissionViolationError'
  }
}

export class ProtocolError extends NatsError {
  constructor(message = 'protocol error') {
    super(message, 'PROTOCOL_ERROR')
    this.name = 'ProtocolError'
  }
}

export class ClosedConnectionError extends NatsError {
  constructor(message = 'connection closed') {
    super(message, 'CONNECTION_CLOSED')
    this.name = 'ClosedConnectionError'
  }
}

export class DrainingConnectionError extends NatsError {
  constructor(message = 'connection draining') {
    super(message, 'CONNECTION_DRAINING')
    this.name = 'DrainingConnectionError'
  }
}

export class InvalidSubjectError extends NatsError {
  constructor(subject = '') {
    super(`invalid subject '${subject}'`, 'BAD_SUBJECT')
    this.name = 'InvalidSubjectError'
  }
}

export class InvalidArgumentError extends NatsError {
  constructor(message: string) {
    super(message, 'INVALID_ARGUMENT')
    this.name = 'InvalidArgumentError'
  }
}

export class InvalidOperationError extends NatsError {
  constructor(message: string) {
    super(message, 'INVALID_OPERATION')
    this.name = 'InvalidOperationError'
  }
}

export type NatsUniErrorCode =
  | 'UNSUPPORTED_RUNTIME'
  | 'SOCKET_CONNECT_FAILED'
  | 'INVALID_URL'
  | 'INVALID_OPTION'
  | 'INVALID_ARGUMENT'
  | 'CRYPTO_UNAVAILABLE'

/**
 * nats-uni 跨端运行时与参数校验结构化异常。
 */
export class NatsUniError extends NatsError {
  override readonly code: NatsUniErrorCode

  constructor(code: NatsUniErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'NatsUniError'
    this.code = code
  }
}
