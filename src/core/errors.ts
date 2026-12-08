function initError(instance: Error, proto: object, options?: ErrorOptions): void {
  Object.setPrototypeOf(instance, proto)
  if (options && options.cause !== undefined && !('cause' in instance)) {
    Object.defineProperty(instance, 'cause', {
      value: options.cause,
      writable: true,
      enumerable: false,
      configurable: true,
    })
  }
}

export class InvalidSubjectError extends Error {
  constructor(subject: string, options?: ErrorOptions) {
    super(`illegal subject: '${subject}'`, options)
    this.name = 'InvalidSubjectError'
    initError(this, new.target.prototype, options)
  }
}

export class InvalidArgumentError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'InvalidArgumentError'
    initError(this, new.target.prototype, options)
  }

  static format(
    property: string | string[],
    message: string | string[],
    options?: ErrorOptions
  ): InvalidArgumentError {
    if (Array.isArray(message) && message.length > 1) {
      message = message[0]!
    }
    const prop = Array.isArray(property)
      ? property.map((n) => `'${n}'`).join(',')
      : `'${property}'`
    return new InvalidArgumentError(`${prop} ${message}`, options)
  }
}

export class InvalidOperationError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'InvalidOperationError'
    initError(this, new.target.prototype, options)
  }
}

export class UserAuthenticationExpiredError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'UserAuthenticationExpiredError'
    initError(this, new.target.prototype, options)
  }

  static parse(s: string): UserAuthenticationExpiredError | null {
    const ss = s.toLowerCase()
    if (ss.indexOf('user authentication expired') !== -1) {
      return new UserAuthenticationExpiredError(s)
    }
    return null
  }
}

export class AuthorizationError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AuthorizationError'
    initError(this, new.target.prototype, options)
  }

  static parse(s: string): AuthorizationError | null {
    const messages = [
      'authorization violation',
      'account authentication expired',
      'authentication timeout',
    ]
    const ss = s.toLowerCase()
    for (let i = 0; i < messages.length; i++) {
      if (ss.indexOf(messages[i]!) !== -1) {
        return new AuthorizationError(s)
      }
    }
    return null
  }
}

export class ClosedConnectionError extends Error {
  constructor() {
    super('closed connection')
    this.name = 'ClosedConnectionError'
    initError(this, new.target.prototype)
  }
}

export class DrainingConnectionError extends Error {
  constructor() {
    super('connection draining')
    this.name = 'DrainingConnectionError'
    initError(this, new.target.prototype)
  }
}

export class ConnectionError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ConnectionError'
    initError(this, new.target.prototype, options)
  }
}

export class ProtocolError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProtocolError'
    initError(this, new.target.prototype, options)
  }
}

export class RequestError extends Error {
  constructor(message = '', options?: ErrorOptions) {
    super(message, options)
    this.name = 'RequestError'
    initError(this, new.target.prototype, options)
  }

  isNoResponders(): boolean {
    return this.cause instanceof NoRespondersError
  }
}

export class TimeoutError extends Error {
  constructor(options?: ErrorOptions) {
    super('timeout', options)
    this.name = 'TimeoutError'
    initError(this, new.target.prototype, options)
  }
}

export class NoRespondersError extends Error {
  subject: string

  constructor(subject: string, options?: ErrorOptions) {
    super(`no responders: '${subject}'`, options)
    this.subject = subject
    this.name = 'NoResponders'
    initError(this, new.target.prototype, options)
  }
}

export class PermissionViolationError extends Error {
  operation: 'publish' | 'subscription'
  subject: string
  queue?: string

  constructor(
    message: string,
    operation: 'publish' | 'subscription',
    subject: string,
    queue?: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'PermissionViolationError'
    this.operation = operation
    this.subject = subject
    this.queue = queue
    initError(this, new.target.prototype, options)
  }

  static parse(s: string): PermissionViolationError | null {
    const t = s ? s.toLowerCase() : ''
    if (t.indexOf('permissions violation') === -1) {
      return null
    }
    let operation: 'publish' | 'subscription' = 'publish'
    let subject = ''
    let queue: string | undefined = undefined
    const m = s.match(/(Publish|Subscription) to "(\S+)"/)
    if (m) {
      operation = m[1]!.toLowerCase() as 'publish' | 'subscription'
      subject = m[2]!
      if (operation === 'subscription') {
        const qm = s.match(/using queue "(\S+)"/)
        if (qm) {
          queue = qm[1]
        }
      }
    }
    return new PermissionViolationError(s, operation, subject, queue)
  }
}

function describeThrown(v: unknown): string {
  try {
    if (v instanceof Error) {
      return `${v.name}: ${v.message}`
    }
    return typeof v === 'string' ? JSON.stringify(v) : String(v)
  } catch {
    return 'an unprintable value'
  }
}

export class UnhandledCallbackError extends Error {
  constructor(where: string, cause: unknown) {
    super(`${where} threw ${describeThrown(cause)}`, { cause })
    this.name = 'UnhandledCallbackError'
    initError(this, new.target.prototype, { cause })
  }
}

export function ensureError(where: string, err: unknown): Error {
  return err instanceof Error ? err : new UnhandledCallbackError(where, err)
}

export function reportCallbackError(where: string, err: unknown): void {
  console.error(new UnhandledCallbackError(where, err))
}

export const errors = {
  AuthorizationError,
  ClosedConnectionError,
  ConnectionError,
  DrainingConnectionError,
  InvalidArgumentError,
  InvalidOperationError,
  InvalidSubjectError,
  NoRespondersError,
  PermissionViolationError,
  ProtocolError,
  RequestError,
  TimeoutError,
  UnhandledCallbackError,
  UserAuthenticationExpiredError,
}

export type NatsUniErrorCode =
  | 'UNSUPPORTED_RUNTIME'
  | 'SOCKET_CONNECT_FAILED'
  | 'INVALID_URL'
  | 'INVALID_OPTION'
  | 'INVALID_ARGUMENT'
  | 'CRYPTO_UNAVAILABLE'

/**
 * nats-uni 跨端运行时与平台适配结构化异常。
 */
export class NatsUniError extends Error {
  readonly code: NatsUniErrorCode

  constructor(code: NatsUniErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'NatsUniError'
    this.code = code
    initError(this, new.target.prototype, options)
  }
}
