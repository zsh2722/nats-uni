# nats-uni

[中文文档](./README.zh-CN.md)

**Zero-dependency**, standard NATS Core client for **H5 (Web)**, **uni-app**, and **WeChat Mini Programs**, following the official NATS wire protocol and `@nats-io/nats-core` v3 API conventions.

---

## Features

- **Zero Runtime Dependencies (~60 KB unminified / < 15 KB gzipped)**: Pure TypeScript implementation of the official NATS Core wire protocol (`INFO`, `CONNECT`, `PING`/`PONG`, `SUB`/`UNSUB`, `PUB`/`HPUB`, `MSG`/`HMSG`, `+OK`, `-ERR`).
- **Native Mini Program Sandbox Compatibility**:
  - Zero reliance on `URL`, `AbortController`, `queueMicrotask`, `BigInt`, `**` exponentiation, or Node built-ins (`crypto`, `Buffer`).
  - **Cross-Realm Safe**: Uses `Object.prototype.toString` and `ArrayBuffer.isView` instead of `instanceof ArrayBuffer`, making it 100% compatible with WeChat `WAServiceMainContext` / `WASubContext` cross-realm buffers.
  - Pre-warms `nuid` entropy via `wx.getRandomValues` on WeChat Mini Programs without blocking `connect()`.
- **Official NATS v3 API Alignment**: Drop-in familiar ergonomics for `connect`, `wsconnect`, `subscribe` (callback & `for await`), `publish`, `request` (muxed `_INBOX` + `503 NoRespondersError`), `headers()` (`NATS/1.0`), `flush`, `drain`, `status()`, `rtt()`, `stats()`, heartbeats, and automatic reconnect with resubscription.
- **Multi-Entry & Dual Distribution**: Published as an ESM/CJS npm package (`nats-uni`, `nats-uni/web`, `nats-uni/uni`, `nats-uni/wx`) and as a self-contained DCloud `uni_modules/zsh-nats-uni` plugin.

---

## Installation

### Option 1: npm

```bash
npm install nats-uni
```

### Option 2: DCloud `uni_modules` (HBuilderX)

Build the plugin locally:

```bash
npm run build:uni-module
```

Copy `uni_modules/zsh-nats-uni/` into your uni-app project's `uni_modules/` directory.

---

## Usage

### 1. Unified Entry (`nats-uni`)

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

const reply = await nc.request('service.ping', 'hello', { timeout: 3000 })
console.log('Reply:', reply.string())

await nc.drain()
```

### 2. Platform-Specific Entries

```ts
// H5 / Web / Node 22+
import { connect } from 'nats-uni/web'

// uni-app (H5 / Mini Program / App via uni.connectSocket)
import { connect } from 'nats-uni/uni'

// Native WeChat Mini Program / Taro (via wx.connectSocket + wx.getRandomValues)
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

## Platform Matrix

| Entry | Target Runtime | Underlying Socket | Sandbox / Cross-Realm Safety |
| :--- | :--- | :--- | :--- |
| `nats-uni/web` | Browsers / H5 / Node 22+ | Native `WebSocket` | Standard `WebSocket` binary frames (`arraybuffer`) |
| `nats-uni/uni` | uni-app (H5 / MP / App) | `uni.connectSocket` | Lexical `uni` detection, `complete: () => {}`, auto `wx.getRandomValues` entropy feeding |
| `nats-uni/wx` | WeChat Mini Program | `wx.connectSocket` | Lexical `wx` detection, cross-realm safe `ArrayBuffer` handling, no `URL`/`BigInt`/`AbortController` dependencies |

---

## NATS Server WebSocket Configuration

```hcl
websocket {
  port: 8443
  tls {
    cert_file: "/path/to/fullchain.pem"
    key_file: "/path/to/privkey.pem"
  }

  # Required when connecting from H5 browsers (browsers send Origin):
  same_origin: false
  allowed_origins: [
    "https://your-h5-domain.com"
  ]
}
```

- **WeChat Mini Program**: Add `wss://your-nats-domain.com` to **Request / Socket Legal Domains** in WeChat MP Admin.
- **Connection URL vs Subject**: Always use `wss://` (or `ws://` for local dev) in `servers`; subjects and wildcards (`*`, `>`) remain standard NATS subjects.

---

## Development & Testing

```bash
npm install
npm run typecheck
npm run lint
npm run build
npm test
# Optional real NATS server E2E:
NATS_E2E_URL=wss://demo.nats.io:8443 npm run test:e2e
```

## License

[MIT](./LICENSE)
