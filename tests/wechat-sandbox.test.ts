import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.resolve(__dirname, '../dist')
const distCjsPath = path.join(distDir, 'index.cjs')
const uniModuleJsPath = path.resolve(__dirname, '../uni_modules/zsh-nats-uni/js_sdk/uni.js')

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

function assertBundleCompliance(code: string, label: string): void {
  const withoutComments = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  expect(withoutComments, `${label}: 禁止 BigInt()`).not.toMatch(/BigInt\s*\(/)
  expect(withoutComments, `${label}: 禁止 BigInt 字面量`).not.toMatch(/\b\d+n\b/)
  expect(withoutComments, `${label}: 禁止 ** 幂运算`).not.toMatch(/\*\*/)
  expect(withoutComments, `${label}: 禁止 instanceof ArrayBuffer`).not.toMatch(/instanceof\s+ArrayBuffer/)
  expect(withoutComments, `${label}: 禁止 instanceof Uint8Array`).not.toMatch(/instanceof\s+Uint8Array/)
  expect(withoutComments, `${label}: 禁止裸 new URL(`).not.toMatch(/\bnew URL\s*\(/)
  expect(withoutComments, `${label}: 禁止裸 new AbortController(`).not.toMatch(/\bnew AbortController\s*\(/)
  expect(withoutComments, `${label}: 禁止裸 queueMicrotask(`).not.toMatch(/\bqueueMicrotask\s*\(/)
  expect(withoutComments, `${label}: 禁止 Node crypto 模块`).not.toMatch(/require\(["']crypto["']\)/)

  // 验证产物中所有 globalThis 访问均被 typeof globalThis 保护，不存在裸引用
  const stripped = withoutComments
    .replace(
      /if\s*\(\s*typeof\s+globalThis\s*!==?\s*["']undefined["']\s*\)\s*\{\s*return\s+globalThis\s*;?\s*\}/g,
      ''
    )
    .replace(/typeof\s+globalThis\s*!==?\s*["']undefined["']\s*\?\s*globalThis/g, '')
  expect(stripped, `${label}: 存在未经 typeof 保护的裸 globalThis`).not.toMatch(/\bglobalThis\b/)
}

/**
 * 严格双 Realm 微信小程序沙箱测试：
 * - mainContext (模拟 WAServiceMainContext): 生成跨 Realm 的 ArrayBuffer（对 subContext 而言 instanceof ArrayBuffer === false）
 * - subContext (模拟 WASubContext): 缺少 URL/AbortController/queueMicrotask/WebSocket/crypto/window/document/process/Buffer/BigInt/globalThis，
 *   且包装函数形参也显式将上述符号全部遮蔽为 undefined；仅词法作用域提供 uni 和 wx。
 */
describe('微信小程序双 Realm 严格沙箱产物级实测', () => {
  it('所有 dist 与 uni_modules 产物均满足微信小程序/ES5/老 WebView 静态合规红线', () => {
    const entries = ['index.mjs', 'index.cjs', 'web.mjs', 'web.cjs', 'uni.mjs', 'uni.cjs', 'wx.mjs', 'wx.cjs']
    for (const file of entries) {
      const full = path.join(distDir, file)
      if (!fs.existsSync(full)) {
        throw new Error(`Missing build output at ${full}. Run "npm run build" before testing.`)
      }
      assertBundleCompliance(fs.readFileSync(full, 'utf8'), `dist/${file}`)
    }
    if (fs.existsSync(uniModuleJsPath)) {
      assertBundleCompliance(fs.readFileSync(uniModuleJsPath, 'utf8'), 'uni_modules/uni.js')
    }
  })

  it('dist/index.cjs 在双 Realm 跨上下文且遮蔽 globalThis 与 Web API 下完整跑通连接、中文 JSON、Headers、request 与 drain', async () => {
    if (!fs.existsSync(distCjsPath)) {
      throw new Error(`Missing build output at ${distCjsPath}. Run "npm run build" before testing.`)
    }

    const bundleCode = fs.readFileSync(distCjsPath, 'utf8')

    // 独立创建 WAServiceMainContext Realm，用于制造真实跨 Realm 的 ArrayBuffer
    const mainRealm = vm.createContext({ Uint8Array })
    const toForeignArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
      const ctor = vm.runInContext(
        '(arr) => { const u = new Uint8Array(arr.length); for (let i = 0; i < arr.length; i++) u[i] = arr[i]; return u.buffer; }',
        mainRealm
      ) as (arr: Uint8Array) => ArrayBuffer
      return ctor(bytes)
    }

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
          onMessageCb?.({ data: toForeignArrayBuffer(te.encode(text)) })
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
              const parts = line.split(' ')
              const subject = parts[1]
              const sid = parts[parts.length - 1]
              if (subject && sid) subs.set(sid, subject)
            } else if (line.startsWith('UNSUB ')) {
              const sid = line.split(' ')[1]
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
        const foreignBuf = toForeignArrayBuffer(new Uint8Array(randomBytes(opts.length)))
        queueMicrotask(() => opts.success?.({ randomValues: foreignBuf }))
      },
    }

    let textEncoderInitCount = 0
    let textDecoderInitCount = 0
    class CountingTextEncoder {
      private readonly inner = new TextEncoder()
      constructor() {
        textEncoderInitCount += 1
      }
      encode(s: string) {
        return this.inner.encode(s)
      }
    }
    class CountingTextDecoder {
      private readonly inner = new TextDecoder()
      constructor() {
        textDecoderInitCount += 1
      }
      decode(b: Uint8Array) {
        return this.inner.decode(b)
      }
    }

    const sandboxGlobal: Record<string, unknown> = {
      TextEncoder: CountingTextEncoder,
      TextDecoder: CountingTextDecoder,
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

    const mod = { exports: {} as Record<string, unknown> }
    // 注意：通过形参将 globalThis 也显式遮蔽为 undefined！
    const wrapped = `
      (function(module, exports, uni, wx, URL, AbortController, queueMicrotask, WebSocket, window, document, process, Buffer, BigInt, globalThis) {
        ${bundleCode}
      })
    `

    const subContext = vm.createContext(sandboxGlobal)
    const runner = vm.runInContext(wrapped, subContext) as (
      m: typeof mod,
      e: typeof mod.exports,
      u: typeof uniLexical,
      w: typeof wxLexical,
      ...shadowed: undefined[]
    ) => void

    runner(mod, mod.exports, uniLexical, wxLexical)
    expect(textEncoderInitCount).toBe(0)
    expect(textDecoderInitCount).toBe(0)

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

    const reply = await nc.request('echo.wx', '你好双Realm微信沙箱', { timeout: 2000 })
    expect(reply.string()).toBe('wx-reply:你好双Realm微信沙箱')

    await nc.drain()
    expect(nc.isClosed()).toBe(true)
  })

  it('dist/index.cjs 在 TextEncoder/TextDecoder 构造抛错时自动降级到纯 JS UTF-8 编解码', () => {
    if (!fs.existsSync(distCjsPath)) {
      throw new Error(`Missing build output at ${distCjsPath}. Run "npm run build" before testing.`)
    }
    const bundleCode = fs.readFileSync(distCjsPath, 'utf8')
    const ThrowingEncoder = function () {
      throw new Error('TextEncoder disabled')
    }
    const ThrowingDecoder = function () {
      throw new Error('TextDecoder disabled')
    }
    const mod = { exports: {} as Record<string, unknown> }
    const wrapped = `
      (function(module, exports, URL, AbortController, queueMicrotask, WebSocket, window, document, process, Buffer, BigInt, globalThis) {
        ${bundleCode}
      })
    `
    const ctx = vm.createContext({
      TextEncoder: ThrowingEncoder,
      TextDecoder: ThrowingDecoder,
      Uint8Array,
      ArrayBuffer,
      Promise,
      Error,
      TypeError,
      Object,
      Array,
      Map,
      Set,
      Symbol,
      Number,
      String,
      Boolean,
      Math,
      JSON,
      Date,
      RegExp,
      console,
      setTimeout,
      clearTimeout,
      parseInt,
      isNaN,
      isFinite,
      decodeURIComponent,
    })
    const runner = vm.runInContext(wrapped, ctx) as (m: typeof mod, e: typeof mod.exports) => void
    runner(mod, mod.exports)

    const api = mod.exports as {
      encodeUtf8: (s: string) => Uint8Array
      decodeUtf8: (b: Uint8Array) => string
    }
    const sample = '你好nats-uni🎤'
    const encoded = api.encodeUtf8(sample)
    expect(api.decodeUtf8(encoded)).toBe(sample)
  })
})
