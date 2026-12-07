# nats-uni

[中文文档](./README.zh-CN.md)

Universal NATS client for **H5 (Web)**, **uni-app**, and **WeChat Mini Programs**, built directly on the official [`@nats-io/nats-core`](https://github.com/nats-io/nats.js) v3 protocol engine.

> Community-maintained SDK powered by `@nats-io/nats-core`. It implements a standard `Transport` adapter layer and returns a genuine `NatsConnection` instance without re-implementing NATS wire parsing.

---

## Features

- **Official `@nats-io/nats-core` Engine**: Full v3 support for `subscribe`, `publish`, `request`, `headers`, `flush`, `drain`, heartbeats, reconnects, JWT / NKey / token authentication, and ecosystem extensions like `@nats-io/jetstream` & `@nats-io/kv`.
- **Standard-First, Zero Silent Fallbacks**:
  - Returns explicit `NatsUniError` errors when required runtime capabilities are missing instead of swallowing errors or silently degrading.
  - On WeChat Mini Programs, `crypto.getRandomValues` is backed by a pre-warmed hardware entropy pool via `wx.getRandomValues` — **never** falls back to `Math.random()`.
- **Multi-Entry Tree-Shaking**: Dedicated entry points for `nats-uni` (auto-detect), `nats-uni/web`, `nats-uni/uni`, and `nats-uni/wx`.
- **Dual Distribution**: Published as a standard ESM/CJS npm package (`nats-uni`) and buildable as a self-contained DCloud `uni_modules/zsh-nats-uni` plugin.
- **Exact Binary Frame Slicing**: Slices `Uint8Array` views strictly by `byteOffset` and `byteLength` before passing `ArrayBuffer` payloads to `uni.connectSocket` / `wx.connectSocket`.

---

## Installation

### Option 1: npm (Recommended for Vite / CLI / Node projects)

```bash
npm install nats-uni
```

### Option 2: DCloud `uni_modules` (For HBuilderX projects)

Build the self-contained plugin locally:

```bash
npm run build:uni-module
```

Copy the generated `uni_modules/zsh-nats-uni/` directory into your uni-app project's `uni_modules/` folder (or install `zsh-nats-uni` from the DCloud Plugin Market).

---

## Usage

### 1. Auto-detect Entry (`nats-uni`)

```ts
import { connect, headers } from 'nats-uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  // token: 'your-auth-token',
})

const sub = nc.subscribe('room.101.*')
;(async () => {
  for await (const msg of sub) {
    console.log(msg.subject, msg.string(), msg.headers?.get('x-trace-id'))
  }
})()

const hdrs = headers()
hdrs.set('x-trace-id', 'req-001')
nc.publish('room.101.status', JSON.stringify({ state: 'playing' }), { headers: hdrs })

// Request-Reply (uses @nats-io/nuid backed by secure entropy)
const reply = await nc.request('service.ping', 'hello', { timeout: 3000 })
console.log('Reply:', reply.string())

await nc.drain()
```

### 2. Platform-Specific Entries (Smallest Bundle Size)

```ts
// H5 / Web (delegates directly to official wsconnect with zero wrapper overhead)
import { connect } from 'nats-uni/web'

// uni-app (uses uni.connectSocket across H5 / Mini Program / App)
import { connect } from 'nats-uni/uni'

// Native WeChat Mini Program / Taro (uses wx.connectSocket + wx.getRandomValues)
import { connect } from 'nats-uni/wx'
```

### 3. DCloud `uni_modules/zsh-nats-uni`

```ts
import { connect } from '@/uni_modules/zsh-nats-uni/js_sdk/uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## Platform Matrix & Requirements

| Entry | Target Runtime | Underlying Socket | Standard Web APIs | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `nats-uni/web` | Browsers / H5 | Native `WebSocket` | Native `URL`, `TextEncoder`, `TextDecoder`, `crypto` | Zero overhead via `wsconnect` |
| `nats-uni/uni` | uni-app (H5 / MP / App) | `uni.connectSocket` | Native + auto `wx.getRandomValues` on MP-Weixin | Passes `complete: () => {}` so `SocketTask` is returned synchronously |
| `nats-uni/wx` | WeChat Mini Program | `wx.connectSocket` | Native (`Base Lib >= 3.0.0`) + `wx.getRandomValues` entropy pool | Throws `UNSUPPORTED_RUNTIME` or `CRYPTO_UNAVAILABLE` if base library is too old |

### About WeChat Mini Program `crypto.getRandomValues`

`@nats-io/nats-core` depends on `@nats-io/nuid` for generating unique inbox subjects (`_INBOX.<nuid>`), which requires synchronous `globalThis.crypto.getRandomValues(typedArray)`. Because WeChat Mini Programs only provide the asynchronous `wx.getRandomValues({ length })`, `nats-uni/wx` (and `nats-uni/uni` on WeChat) pre-warms an in-memory entropy pool (default 256 bytes, async refill below 64 bytes) before connecting and exposes a W3C-compliant `globalThis.crypto.getRandomValues` without falling back to `Math.random()`.

WeChat Mini Program **Base Library `>= 3.0.0`** is recommended so that `URL`, `TextEncoder`, and `TextDecoder` are natively available.

---

## NATS Server WebSocket Configuration

Browsers and Mini Programs cannot connect over raw TCP (`nats://host:4222`). Enable the `websocket` block in `nats-server.conf`:

```hcl
websocket {
  port: 8443
  tls {
    cert_file: "/path/to/fullchain.pem"
    key_file: "/path/to/privkey.pem"
  }

  # Important for H5 browsers (browsers always send the Origin header):
  same_origin: false
  allowed_origins: [
    "https://your-h5-domain.com"
  ]
}
```

- **WeChat Mini Program**: Add `wss://your-nats-domain.com` to **Request / Socket Legal Domains** in WeChat MP Admin.
- **H5**: Ensure `allowed_origins` includes your H5 origin (or configure `same_origin: false` with proper auth).
- **Connection URL vs Subject**: Always use `wss://` (or `ws://` for local dev) in `servers`; subjects and wildcards (`*`, `>`) remain standard NATS subjects.

---

## Using with `@nats-io/jetstream` or `@nats-io/kv`

Because `connect()` returns a standard `NatsConnection`, official NATS v3 extension packages work out of the box:

```ts
import { connect } from 'nats-uni/uni'
import { jetstream } from '@nats-io/jetstream'

const nc = await connect({ servers: 'wss://your-nats-ws-server:8443' })
const js = jetstream(nc)
await js.publish('orders.created', JSON.stringify({ orderId: 42 }))
```

---

## Custom `SocketAdapter`

You can support additional runtimes (Alipay/Douyin Mini Programs, custom WebViews, or test harnesses) by implementing `SocketAdapter`:

```ts
import { connectWithAdapter, type SocketAdapter } from 'nats-uni'

const customAdapter: SocketAdapter = {
  name: 'custom-runtime',
  connect(options) {
    // Return a SocketTaskLike implementing send / close / onOpen / onMessage / onClose / onError
    ...
  },
}

const nc = await connectWithAdapter(customAdapter, {
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## Development

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

## License

[MIT](./LICENSE)
