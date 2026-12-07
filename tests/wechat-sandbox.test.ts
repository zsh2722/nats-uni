import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distCjsPath = path.resolve(__dirname, '../dist/index.cjs')

function matchSubject(pattern: string, subject: string): boolean {
  if (pattern === subject) return true
  const pParts = pattern.split('.')
  const sParts = subject.split('.')
  for (let i = 0; i < pParts.length; i++) {
    const tok = pParts[i]
    if (tok === '>') return true
    if (i >= sParts.length) return false
    if (tok !== '*' && tok !== sParts[i]) return false
  }
  return pParts.length === sParts.length
}

/**
 * 在节点隔离沙箱中精确复刻微信小程序 WASubContext 运行时：
 * - 全局不含 URL / AbortController / queueMicrotask / WebSocket / crypto / window / document / process / Buffer
 * - 函数包装形参也将 URL / AbortController / queueMicrotask / WebSocket / window / document 显式遮蔽为 undefined
 * - 仅在词法作用域注入 uni（connectSocket）和 wx（异步 getRandomValues），且不挂在 globalThis 上
 */
describe('微信小程序 WASubContext 遮蔽沙箱产物级实测', () => {
  it('dist/index.cjs 在严格遮蔽沙箱内完整跑通 connect / subscribe / publish / request(nuid) / drain', async () => {
    if (!fs.existsSync(distCjsPath)) {
      throw new Error(`Missing build output at ${distCjsPath}. Run "npm run build" before testing.`)
    }

    const bundleCode = fs.readFileSync(distCjsPath, 'utf8')

    // 确认构建产物中不包含 ES5 转译会炸的 BigInt 幂运算或未屏蔽的 Node crypto 引用
    expect(bundleCode).not.toMatch(/BigInt\(base\)/)
    expect(bundleCode).not.toMatch(/1n << 32n/)

    const te = new TextEncoder()
    const td = new TextDecoder()
    const subs = new Map<string, string>()
    let receivedStream = ''

    const uniLexical = {
      connectSocket(opts: { url: string; complete?: () => void }) {
        expect(opts.url).toBe('wss://soslink.ktvsky.com:7222/')
        expect(typeof opts.complete).toBe('function')

        let onOpenCb: ((res: Record<string, never>) => void) | undefined
        let onMessageCb: ((res: { data: ArrayBuffer }) => void) | undefined
        let onCloseCb: ((res: { code: number; reason: string }) => void) | undefined

        const emitServer = (text: string) => {
          onMessageCb?.({ data: te.encode(text).buffer })
        }

        const processClientData = () => {
          while (receivedStream.length > 0) {
            const idx = receivedStream.indexOf('\r\n')
            if (idx === -1) return
            const line = receivedStream.slice(0, idx)

            if (line.startsWith('PUB ')) {
              const parts = line.split(' ')
              const subject = parts[1]!
              const reply = parts.length === 4 ? parts[2]! : ''
              const byteLen = Number(parts.length === 4 ? parts[3] : parts[2])
              const restBytes = Buffer.from(receivedStream.slice(idx + 2), 'utf8')
              if (restBytes.byteLength < byteLen + 2) return

              const payloadText = restBytes.subarray(0, byteLen).toString('utf8')
              receivedStream = restBytes.subarray(byteLen + 2).toString('utf8')

              if (subject === 'echo.wx' && reply) {
                const resp = `wx-reply:${payloadText}`
                const respBytes = Buffer.byteLength(resp, 'utf8')
                for (const [sid, pat] of subs.entries()) {
                  if (matchSubject(pat, reply)) {
                    emitServer(`MSG ${reply} ${sid} ${respBytes}\r\n${resp}\r\n`)
                  }
                }
              }

              for (const [sid, pat] of subs.entries()) {
                if (matchSubject(pat, subject)) {
                  const replySeg = reply ? ` ${reply}` : ''
                  emitServer(`MSG ${subject} ${sid}${replySeg} ${byteLen}\r\n${payloadText}\r\n`)
                }
              }
              continue
            }

            receivedStream = receivedStream.slice(idx + 2)
            if (line === 'PING') {
              emitServer('PONG\r\n')
            } else if (line.startsWith('SUB ')) {
              const [, subject, sid] = line.split(' ')
              if (subject && sid) subs.set(sid, subject)
            } else if (line.startsWith('UNSUB ')) {
              const [, sid] = line.split(' ')
              if (sid) subs.delete(sid)
            }
          }
        }

        return {
          send(sendOpts: { data: ArrayBuffer; success?: () => void }) {
            receivedStream += td.decode(new Uint8Array(sendOpts.data))
            processClientData()
            sendOpts.success?.()
          },
          close() {
            queueMicrotask(() => onCloseCb?.({ code: 1000, reason: '' }))
          },
          onOpen(fn: (res: Record<string, never>) => void) {
            onOpenCb = fn
            queueMicrotask(() => {
              onOpenCb?.({})
              emitServer(
                'INFO {"server_id":"WX1","version":"2.15.3","proto":1,"go":"1.27.4","host":"0.0.0.0","port":7222,"headers":true,"max_payload":1048576}\r\n'
              )
            })
          },
          onMessage(fn: (res: { data: ArrayBuffer }) => void) {
            onMessageCb = fn
          },
          onClose(fn: (res: { code: number; reason: string }) => void) {
            onCloseCb = fn
          },
          onError() {},
        }
      },
    }

    const wxLexical = {
      getRandomValues(opts: {
        length: number
        success?: (res: { randomValues: ArrayBuffer }) => void
      }) {
        const bytes = new Uint8Array(randomBytes(opts.length))
        queueMicrotask(() => opts.success?.({ randomValues: bytes.buffer }))
      },
    }

    const sandboxGlobal: Record<string, unknown> = {
      TextEncoder,
      TextDecoder,
      Uint8Array,
      Uint16Array,
      Uint32Array,
      Int8Array,
      Int16Array,
      Int32Array,
      Float32Array,
      Float64Array,
      ArrayBuffer,
      DataView,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      console,
      Promise,
      Error,
      TypeError,
      RangeError,
      SyntaxError,
      Math,
      JSON,
      Object,
      Array,
      Map,
      Set,
      WeakMap,
      WeakSet,
      Symbol,
      Number,
      String,
      Boolean,
      RegExp,
      Date,
      Reflect,
      Proxy,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
      encodeURIComponent,
      decodeURIComponent,
    }
    sandboxGlobal['globalThis'] = sandboxGlobal

    const mod = { exports: {} as Record<string, unknown> }
    const wrapped = `
      (function(module, exports, uni, wx, URL, AbortController, queueMicrotask, WebSocket, window, document, process, Buffer) {
        ${bundleCode}
      })
    `

    const context = vm.createContext(sandboxGlobal)
    const runner = vm.runInContext(wrapped, context) as (
      m: typeof mod,
      e: typeof mod.exports,
      u: typeof uniLexical,
      w: typeof wxLexical,
      ...shadowed: undefined[]
    ) => void

    runner(mod, mod.exports, uniLexical, wxLexical)

    const natsUni = mod.exports as {
      connect: (opts: Record<string, unknown>) => Promise<{
        subscribe: (
          subject: string,
          opts?: { callback?: (err: Error | null, msg: { string: () => string }) => void }
        ) => { unsubscribe: () => void }
        publish: (subject: string, data: string) => void
        flush: () => Promise<void>
        request: (subject: string, data: string, opts?: { timeout?: number }) => Promise<{ string: () => string }>
        drain: () => Promise<void>
        isClosed: () => boolean
      }>
    }

    const nc = await natsUni.connect({
      servers: 'wss://soslink.ktvsky.com:7222',
      pingInterval: 15000,
      maxPingOut: 3,
      reconnect: false,
    })

    const received: string[] = []
    const sub = nc.subscribe('soslink.user.test', {
      callback: (_err, msg) => {
        received.push(msg.string())
      },
    })

    nc.publish('soslink.user.test', JSON.stringify({ command: '/media/status', title: '青花瓷' }))
    await nc.flush()
    expect(received).toEqual(['{"command":"/media/status","title":"青花瓷"}'])
    sub.unsubscribe()

    const reply = await nc.request('echo.wx', '你好微信沙箱', { timeout: 2000 })
    expect(reply.string()).toBe('wx-reply:你好微信沙箱')

    await nc.drain()
    expect(nc.isClosed()).toBe(true)
  })
})
