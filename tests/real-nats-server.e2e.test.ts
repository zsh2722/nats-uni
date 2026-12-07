import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createWebSocketAdapter } from '../src/adapters/web'
import { connectWithAdapter } from '../src/core/connection'
import { headers } from '../src/core/headers'
import type { NatsConnection } from '../src/core/types'
import { connect as webConnect } from '../src/web'

const e2eUrl = process.env.NATS_E2E_URL?.trim() || ''

function uniquePrefix(): string {
  return `nats_uni_e2e.${randomBytes(6).toString('hex')}`
}

async function runFullScenario(
  label: string,
  createConn: () => Promise<NatsConnection>
): Promise<void> {
  const nc = await createConn()
  try {
    expect(nc.info?.version).toBeTruthy()
    expect(nc.info?.go).toBeTruthy()
    console.info(`[E2E:${label}] Connected to nats-server`, {
      server: nc.getServer(),
      version: nc.info?.version,
      go: nc.info?.go,
      headers: nc.info?.headers,
    })

    const prefix = uniquePrefix()

    // 1. 基础发布/订阅（含中文与 Emoji UTF-8）及 Headers 校验
    const sub = nc.subscribe(`${prefix}.chat.*`)
    const received: Array<{ subject: string; body: string; trace: string }> = []
    const subDone = (async () => {
      for await (const msg of sub) {
        received.push({
          subject: msg.subject,
          body: msg.string(),
          trace: msg.headers?.get('x-e2e-trace') || '',
        })
        if (received.length === 1) {
          sub.unsubscribe()
        }
      }
    })()

    const hdrs = headers()
    hdrs.set('x-e2e-trace', 'real-nats-001')
    nc.publish(`${prefix}.chat.room1`, '你好 nats-uni 🎤🎵', { headers: hdrs })
    await nc.flush()
    await subDone

    expect(received).toEqual([
      {
        subject: `${prefix}.chat.room1`,
        body: '你好 nats-uni 🎤🎵',
        trace: 'real-nats-001',
      },
    ])

    // 2. 32KB 大消息收发完整性校验（验证长 WebSocket 帧与切片）
    const largePayload = 'KTV-CHUNK-'.repeat(3277) // ~32.7KB
    const largeSub = nc.subscribe(`${prefix}.large`)
    let receivedLarge = ''
    const largeDone = (async () => {
      for await (const msg of largeSub) {
        receivedLarge = msg.string()
        largeSub.unsubscribe()
      }
    })()

    nc.publish(`${prefix}.large`, largePayload)
    await nc.flush()
    await largeDone
    expect(receivedLarge.length).toBe(largePayload.length)
    expect(receivedLarge).toBe(largePayload)

    // 3. Request-Reply 往返校验（依赖真实 @nats-io/nuid 生成 Inbox）
    const serviceSub = nc.subscribe(`${prefix}.rpc.echo`, {
      callback: (_err, msg) => {
        if (msg.reply) {
          msg.respond(`pong:${msg.string()}`)
        }
      },
    })
    await nc.flush()

    const reply = await nc.request(`${prefix}.rpc.echo`, 'hello-server', { timeout: 5000 })
    expect(reply.string()).toBe('pong:hello-server')
    serviceSub.unsubscribe()
  } finally {
    await nc.drain()
    expect(nc.isClosed()).toBe(true)
  }
}

describe.skipIf(!e2eUrl)('真实 nats-server WebSocket E2E 联调测试', () => {
  it('nats-uni/web 直连真实 nats-server 完整流程', { timeout: 20000 }, async () => {
    await runFullScenario('web', () => webConnect({ servers: e2eUrl, reconnect: false }))
  })

  it('SocketAdapterTransport + createWebSocketAdapter 连接真实 nats-server 完整流程', { timeout: 20000 }, async () => {
    await runFullScenario('adapter', () =>
      connectWithAdapter(createWebSocketAdapter(), { servers: e2eUrl, reconnect: false })
    )
  })
})
