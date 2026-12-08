import { describe, expect, it } from 'vitest'
import {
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
  errors,
} from '../src/core/errors'

describe('官方 @nats-io/nats-core 3.5.0 错误体系对齐测试', () => {
  it('全部 14 个官方错误类具备正确的 name、message 与原型链', () => {
    expect(new InvalidSubjectError('a b').message).toBe("illegal subject: 'a b'")
    expect(InvalidArgumentError.format('timeout', 'must be positive').message).toBe(
      "'timeout' must be positive"
    )
    expect(InvalidArgumentError.format(['servers', 'port'], ['are mutually exclusive']).message).toBe(
      "'servers','port' are mutually exclusive"
    )
    expect(new InvalidOperationError('bad').name).toBe('InvalidOperationError')
    expect(new ClosedConnectionError().message).toBe('closed connection')
    expect(new DrainingConnectionError().message).toBe('connection draining')
    expect(new ConnectionError('refused').name).toBe('ConnectionError')
    expect(new ProtocolError('proto').name).toBe('ProtocolError')
    expect(new TimeoutError().message).toBe('timeout')

    const noResp = new NoRespondersError('svc.echo')
    expect(noResp.name).toBe('NoResponders')
    expect(noResp.subject).toBe('svc.echo')
    const reqErr = new RequestError(noResp.message, { cause: noResp })
    expect(reqErr.isNoResponders()).toBe(true)
    expect(new RequestError('cancelled').isNoResponders()).toBe(false)

    const unhandled = new UnhandledCallbackError('sub', 'boom')
    expect(unhandled.cause).toBe('boom')
    expect(Object.keys(errors)).toHaveLength(14)
  })

  it('AuthorizationError / UserAuthenticationExpiredError / PermissionViolationError.parse 精确解析', () => {
    expect(AuthorizationError.parse('Authorization Violation')).toBeInstanceOf(AuthorizationError)
    expect(AuthorizationError.parse('Account Authentication Expired')).toBeInstanceOf(
      AuthorizationError
    )
    expect(AuthorizationError.parse('Authentication Timeout')).toBeInstanceOf(AuthorizationError)
    expect(AuthorizationError.parse('something else')).toBeNull()

    expect(UserAuthenticationExpiredError.parse('User Authentication Expired')).toBeInstanceOf(
      UserAuthenticationExpiredError
    )
    expect(UserAuthenticationExpiredError.parse('nope')).toBeNull()

    const pubPerm = PermissionViolationError.parse('Permissions Violation for Publish to "foo.bar"')
    expect(pubPerm).toBeInstanceOf(PermissionViolationError)
    expect(pubPerm?.operation).toBe('publish')
    expect(pubPerm?.subject).toBe('foo.bar')

    const subPerm = PermissionViolationError.parse(
      'Permissions Violation for Subscription to "sec.>" using queue "workers"'
    )
    expect(subPerm).toBeInstanceOf(PermissionViolationError)
    expect(subPerm?.operation).toBe('subscription')
    expect(subPerm?.subject).toBe('sec.>')
    expect(subPerm?.queue).toBe('workers')
  })
})
