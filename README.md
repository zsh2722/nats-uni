# nats-uni

[![CI](https://github.com/zsh2722/nats-uni/actions/workflows/ci.yml/badge.svg)](https://github.com/zsh2722/nats-uni/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/nats-uni)](https://www.npmjs.com/package/nats-uni)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

[中文文档](./README.zh-CN.md) · [Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

**Zero-runtime-dependency**, standard NATS Core client SDK for **H5 (Web)**, **uni-app**, and **WeChat Mini Programs**, designed and implemented strictly against the official stable **`@nats-io/nats-core@3.5.0`** specification and the NATS wire protocol.

> **Independent Project & Trademark Notice**: `nats-uni` is an independent third-party community open-source project and is not affiliated with, endorsed by, or sponsored by NATS, CNCF, or The Linux Foundation. NATS is a registered trademark of The Linux Foundation.

---

## 1. Purpose & Scope (What This Library Does)

`nats-uni` brings standard, spec-compliant NATS Core capabilities directly to browsers, uni-app multi-target apps, and WeChat Mini Programs without relying on runtime polyfill hacks:

- **Consistent Cross-Platform NATS Core Client**: Provides identical `@nats-io/nats-core@3.5.0` ergonomics over WebSocket (`ws://` / `wss://`) across Browsers / Node 22+ / uni-app (H5, MP-Weixin, App-Vue) / native WeChat Mini Programs.
- **Dual Distribution**: Ships both as a multi-entry npm package (`nats-uni`, `nats-uni/web`, `nats-uni/uni`, `nats-uni/wx`) and as a standalone DCloud `uni_modules/zsh-nats-uni` plugin.
- **Complete NATS Core Feature Set**: Pub/Sub (callback and `for await` async iterator), Request-Reply (muxed `_INBOX`, `noMux`, and streaming `requestMany`), `NATS/1.0` headers, heartbeats, automatic failover/reconnect with resubscription and outbound buffering, two-phase `drain`, and multi-consumer `status()` notifications.

---

## 2. Origin & Design Basis

### Origin & Authoritative Reference
`nats-uni` is an independent, zero-runtime-dependency re-implementation modeled directly after **`@nats-io/nats-core@3.5.0`** in [nats-io/nats.js](https://github.com/nats-io/nats.js) (Apache-2.0 License) and the official NATS Client Protocol (`protocol: 1`), adapted with cross-realm primitives and transport layers for H5, uni-app, and WeChat Mini Programs (see [NOTICE](./NOTICE) and [LICENSE](./LICENSE) for attribution and modifications).

Rather than inventing custom shortcuts or partial wrappers, `nats-uni` uses two strict reference baselines:
- **API, Types & State Machine Baseline**: Official stable **`@nats-io/nats-core@3.5.0`** (public API signatures, option validation, all 14 official error classes, all 12 `Status` events, and modular architecture across `ProtocolHandler`, `Servers`, `Heartbeat`, `QueuedIterator`, `MuxSubscription`, etc.).
- **Wire Protocol Baseline**: Official **NATS Client Protocol (`protocol: 1`)** over **RFC 6455 WebSocket** binary frames.

### Why Zero-Dependency Implementation Instead of Wrapping `@nats-io/nats-core`
Real-world testing inside WeChat Mini Program runtimes revealed four hard platform incompatibilities in upstream dependencies that runtime shims cannot cleanly fix:
1. **`BigInt **` ES5 Transpilation Crash**: WeChat DevTools enables ES6-to-ES5 transpilation by default, compiling top-level `BigInt ** BigInt` in `@nats-io/nuid` into `Math.pow(BigInt, BigInt)` and causing a startup white-screen `TypeError`.
2. **Lexical Shadowing of Web APIs**: WeChat `WASubContext` shadows `URL`, `AbortController`, `queueMicrotask`, and `WebSocket` as `undefined` function parameters, bypassing `globalThis` polyfills on bare calls.
3. **Cross-Realm `instanceof` Failure**: `wx.*` APIs execute in `WAServiceMainContext` and return cross-realm `ArrayBuffer` instances to `WASubContext`, causing `instanceof ArrayBuffer` and `instanceof Uint8Array` to always evaluate to `false`.
4. **Lexical Globals & Async Entropy**: `wx` and `uni` may exist only as lexical bindings rather than properties on `globalThis`, and Mini Programs provide asynchronous `wx.getRandomValues` instead of synchronous Web Crypto.

`nats-uni` therefore maintains **zero external runtime dependencies (`dependencies: {}`)**, implementing the exact `@nats-io/nats-core@3.5.0` protocol engine while isolating all platform constraints into a thin adapter/runtime boundary.

---

## 3. Core Architecture & Internals (How It Works)

```text
+-------------------------------------------------------------------+
| Public Entry Layer (Aligned with @nats-io/nats-core@3.5.0)        |
|  index.ts / web.ts / uni.ts / wx.ts / exports.ts / nats.ts        |
+-------------------------------------------------------------------+
                                 |
                                 v
+-------------------------------------------------------------------+
| Core Protocol Engine (Zero-Dependency 1:1 State Machine)          |
|  protocol.ts (ProtocolHandler, SubscriptionImpl, Subscriptions)   |
|  parser.ts | headers.ts | msg.ts | databuffer.ts | servers.ts     |
|  heartbeats.ts | muxsubscription.ts | request.ts | errors.ts      |
|  authenticator.ts | options.ts | queued_iterator.ts               |
+-------------------------------------------------------------------+
                                 |
                                 v
+-------------------------------------------------------------------+
| Transport Boundary & Cross-Realm Primitives                       |
|  transport.ts (SocketAdapterTransport) | ws_connect.ts            |
|  adapters/{web,uni,wx}.ts | runtime.ts | url.ts | nuid.ts         |
+-------------------------------------------------------------------+
```

Key internal mechanisms:

1. **Incremental Byte-Level Protocol State Machine ([parser.ts](./src/core/parser.ts))**: Consumes binary chunks byte-by-byte across `ControlLine` and `Payload` states using exact CRLF and byte-length boundaries—immune to half-frames, coalesced frames, multi-byte UTF-8 boundary splits, and large cluster `INFO` lines (> 64 KB).
2. **Cross-Realm Safe Binary & Sandbox Primitives ([runtime.ts](./src/core/runtime.ts), [url.ts](./src/core/url.ts))**: Identifies buffers via `Object.prototype.toString` and `ArrayBuffer.isView`, slices outbound frames via exact `byteOffset`/`byteLength`, guards global lookups via `getGlobalObject()`, schedules microtasks via resolved Promises, provides `MiniAbortController` fallback, parses URLs/userinfo purely via RFC 3986 regex, and lazily initializes `TextEncoder`/`TextDecoder` with a full pure-JS UTF-8 fallback.
3. **Zero-`BigInt` 22-Char NUID & Async Entropy Pool ([nuid.ts](./src/core/nuid.ts))**: Splits $62^{10}$ into 32-bit high/low integers (`MAX_HI = 195414611`, `MAX_LO = 2462778368`), pre-warms entropy once from `wx.getRandomValues` on WeChat Mini Programs, and refreshes weak prefixes automatically when cryptographic entropy arrives.
4. **Resilient State Machine ([protocol.ts](./src/core/protocol.ts), [servers.ts](./src/core/servers.ts), [heartbeats.ts](./src/core/heartbeats.ts))**: Coalesces outbound commands in `DataBuffer` while preserving queued `PUB`/`HPUB` frames across reconnects; resets per-session `pongs`, `parser`, and pending async auth aborts on each dial attempt; isolates non-fatal `PermissionViolationError` to the offending subscription/request; runs two-phase `drain()` so `msg.respond()` works while in-flight handlers finish; fans out `status()` per consumer with zero idle queue growth; and treats async `task.send` failures as disconnects.
5. **Zero-Dependency Signer Injection ([authenticator.ts](./src/core/authenticator.ts))**: Supports `NKeySigner` (sync/async custom signing via WebCrypto, hardware keys, or backend endpoints with pure-JS `base64UrlEncode`) and `NKeySeedProvider` (duck-typed for `@nats-io/nkeys` when parsing raw seeds or `.creds` files), plus official `authenticatorPending` diagnostic status emission if an async authenticator exceeds server `auth_timeout`.

---

## 4. Standards & Explicit Boundaries

| Dimension | Enforced Standard & Boundary |
| :--- | :--- |
| **Wire Protocol** | NATS Client Protocol (`protocol: 1`: `INFO`, `CONNECT`, `PING`/`PONG`, `SUB`/`UNSUB`, `PUB`/`HPUB`, `MSG`/`HMSG`, `+OK`, `-ERR`); `NATS/1.0` Headers (RFC 822 validation, `503 No Responders`); RFC 6455 WebSocket binary frames. |
| **API & Semantics** | Strictly aligned with **`@nats-io/nats-core@3.5.0`**: method signatures, types, all 14 error classes (`Object.setPrototypeOf` + `cause` safe under ES5), all 12 `Status` types, default `Match.Exact`, cumulative `sub.unsubscribe(max)`, `requestMany` strategies, `headers: false` server protection, and `connect`/`wsconnect` parity across all four entry points. |
| **Bundle Compliance** | ES2018 target free of `BigInt`, `**` exponentiation, `instanceof ArrayBuffer`/`Uint8Array`, bare `URL` / `AbortController` / `queueMicrotask` / `globalThis`, or module-top-level `TextEncoder`. |
| **Platform Constraints** | 1. WebSocket transport does not accept custom client `tls` options.<br>2. WeChat Mini Program production builds require `wss://` with configured socket legal domains.<br>3. `uni-app x` (UTS native Kotlin/Swift) is not supported.<br>4. Raw NKey seeds and `.creds` require injecting `NKeySigner` or `NKeySeedProvider` (Bearer JWT works out of the box). |

### Known Differences & Fixes Relative to `@nats-io/nats-core@3.5.0`

`nats-uni` treats `@nats-io/nats-core@3.5.0` as its sole behavioral baseline. All intentional differences fall into the categories below and are documented inline in source comments:

| Category | Module / Behavior | Upstream Behavior | `nats-uni` Handling & Rationale |
| :--- | :--- | :--- | :--- |
| **Upstream Bug Fix** | `ProtocolHandler.close()` ([protocol.ts](./src/core/protocol.ts)) | Does not reject remaining `pongs`, so in-flight `nc.flush()` can stay pending indefinitely after close | Rejects remaining `pongs` in `close()` `finally` (after `connectError`) with `err ?? new ClosedConnectionError()` so `flush()` and `sub.drain()` settle cleanly |
| **Upstream Bug Fix** | `ProtocolHandler.drain()` ([protocol.ts](./src/core/protocol.ts)) | Calling `nc.drain()` while disconnected/reconnecting waits on an unreachable `UNSUB + PING/PONG` round-trip and can hang | Short-circuits to `noMorePublishing = true` and `close()` when no active transport is open, while still draining locally queued iterator messages |
| **Offline Buffering** | `ProtocolHandler.resetOutbound()` ([protocol.ts](./src/core/protocol.ts)) | Calls `this.outbound.reset()` to clear the entire buffer | Preserves queued `PUB`/`HPUB` frames across reconnects while discarding `SUB`/`UNSUB` and `PING_CMD` by object reference (`controlFrames` Set) to avoid ghost subscriptions without risking binary payload corruption |
| **Zero-Dep Signing** | Auth & signing ([authenticator.ts](./src/core/authenticator.ts)) | Can pair directly with `@nats-io/nkeys` | Bundles no Ed25519 dependency; Bearer JWT works out of the box, while raw NKey seeds and `.creds` accept injected `NKeySigner` (with optional `AbortSignal`) or `NKeySeedProvider`, using pure-JS `base64UrlEncode` |
| **Sandbox Primitives** | Runtime layer ([runtime.ts](./src/core/runtime.ts), [url.ts](./src/core/url.ts), [nuid.ts](./src/core/nuid.ts)) | Relies on standard Web APIs, `instanceof`, `BigInt **`, and sync Web Crypto | Uses `getGlobalObject()`, `Promise.resolve().then`, `MiniAbortController`, pure-regex RFC 3986 URL parsing, cross-realm buffer checks and exact slicing, lazy UTF-8 codecs with pure-JS fallback, static `Uint8Array` protocol literals, 32-bit split `Nuid`, and async `wx.getRandomValues` entropy pre-warming |
| **Runtime & Errors** | Transport & errors ([errors.ts](./src/core/errors.ts), [adapters/](./src/adapters)) | Requires Node `>= 22`, includes TCP/DNS transports | Adds structured `NatsUniError` for runtime/adapter errors; declares `node >= 18` (Node 18/20 supported via `customWebSocket` or `opts.wsFactory`); adds `complete`/`fail` callbacks for `uni`/`wx` sockets and prefers native `WebSocket` on browser H5 (including WeChat H5 with `jweixin`) |

### Authoring & Maintenance Rules

To keep the SDK faithful to upstream semantics and safe across restricted runtimes, all changes follow four mandatory rules:

1. **Upstream Logic & Naming Parity**: Module boundaries, class/method/error/status names, and established semantics (including `respondMessage`, `headers()` validation, `wsUrlParseFn` preserving explicit `:443`/`:80` ports for `hostPort` and cluster gossip deduplication, and `nkeyAuthenticator` behavior without a `nonce`) must match `@nats-io/nats-core@3.5.0`. Any behavioral change must first be verified against upstream source to confirm a genuine discrepancy—never improvise ad-hoc divergences.
2. **Zero Runtime Dependencies**: `dependencies` in `package.json` must remain `{}`; cryptographic key/seed handling stays decoupled via `NKeySigner` / `NKeySeedProvider`.
3. **Cross-Realm & ES5 Bundle Red Lines**: Target `es2018` with zero `BigInt`, `**`, `instanceof ArrayBuffer`/`Uint8Array`, bare `URL`/`AbortController`/`queueMicrotask`/`globalThis`, or top-level `TextEncoder`/`TextDecoder` instantiation (fixed ASCII protocol constants must use static `Uint8Array` literals, and lazy runtime initialization must guard `new` with `try/catch` + pure-JS UTF-8 fallback); `uni`/`wx` socket calls must pass `complete`/`fail` callbacks.
4. **Strict Verification Gates**: Every change must pass TypeScript strict typechecking, `eslint --max-warnings 0`, full protocol/state-machine unit tests, real TCP WebSocket loopback tests, and WeChat dual-realm bundle compliance checks.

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
import { connect, headers, Match } from 'nats-uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  // token: 'your-auth-token',
})

const sub = nc.subscribe('room.101.*')
;(async () => {
  for await (const msg of sub) {
    console.log(msg.subject, msg.string(), msg.headers?.get('x-trace-id', Match.CanonicalMIME))
  }
})()

const hdrs = headers()
hdrs.set('X-Trace-Id', 'req-001')
nc.publish('room.101.status', JSON.stringify({ state: 'playing' }), { headers: hdrs })

const reply = await nc.request('service.ping', 'hello', { timeout: 3000 })
console.log('Reply:', reply.string())

await nc.drain()
```

### 2. Zero-Dependency Custom Signing Injection (`NKey` / `JWT` / `.creds`)

```ts
import {
  connect,
  credsAuthenticator,
  jwtAuthenticator,
  nkeyAuthenticator,
  type NKeySigner,
} from 'nats-uni'

// Approach A: Custom NKeySigner (WebCrypto, hardware key, or remote signing service; supports optional AbortSignal)
const customSigner: NKeySigner = {
  getPublicKey: () => 'UA...',
  sign: async (nonceBytes, signal) => {
    // Return raw signature bytes (auto base64url-encoded) or pre-encoded string
    return await signNonceRemotely(nonceBytes, signal)
  },
}

const nc1 = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  authenticator: jwtAuthenticator('eyJ0eXAiOiJKV1Qi...', customSigner),
})

// Approach B: Inject @nats-io/nkeys as NKeySeedProvider when using raw seed or .creds
// import { fromSeed, encode } from '@nats-io/nkeys'
// const nc2 = await connect({
//   servers: 'wss://your-nats-ws-server:8443',
//   authenticator: credsAuthenticator(credsText, { fromSeed, encode }),
// })
```

### 3. Platform-Specific Entries

```ts
// H5 / Web / Node 22+
import { connect, wsconnect } from 'nats-uni/web'

// uni-app (H5 / Mini Program / App via uni.connectSocket)
import { connect, wsconnect } from 'nats-uni/uni'

// Native WeChat Mini Program / Taro (via wx.connectSocket + wx.getRandomValues)
import { connect, wsconnect } from 'nats-uni/wx'
```

### 4. DCloud `uni_modules/zsh-nats-uni`

```ts
import { connect } from '@/uni_modules/zsh-nats-uni/js_sdk/uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## Compatibility Matrix

| Entry | Target Runtime | Underlying Socket | Compatibility Status |
| :--- | :--- | :--- | :--- |
| `nats-uni/web` | Modern Browsers / H5 / Node 22+ / Deno / Bun | Native `WebSocket` | Full support (`binaryType = 'arraybuffer'`); Node 18/20 can pass `ws` constructor |
| `nats-uni/uni` | uni-app (H5 / MP-Weixin / App-Vue) | `uni.connectSocket` | Full support on MP-Weixin & H5; App-Vue compatible (not device-tested) |
| `nats-uni/wx` | WeChat Mini Program (>= 2.15.0) / Taro | `wx.connectSocket` | Full support (`WAServiceMainContext` / `WASubContext` cross-realm safe, ES5 safe) |
| — | `uni-app x` (UTS) | — | Not supported (UTS compiles to native Kotlin/Swift, not JS SDK) |

> Note: When using the unified `nats-uni` entry inside pure browser H5 (where both `uni` and standard `WebSocket` exist without `wx.connectSocket` or `plus`, compatible with `jweixin` in WeChat browser H5), it automatically prefers the native `WebSocket` adapter for guaranteed `arraybuffer` frame control.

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

## License & Community

[Apache-2.0](./LICENSE) · [NOTICE](./NOTICE) · [Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Security Policy](./SECURITY.md) · [Code of Conduct](./CODE_OF_CONDUCT.md)

The public API contracts, error classifications, status event semantics, and protocol state machine architecture of `nats-uni` are designed and adapted with reference to `@nats-io/nats-core` by [The NATS Authors](https://github.com/nats-io/nats.js) (Apache-2.0 License). `nats-uni` is an independent third-party open-source project and is not affiliated with, endorsed by, or sponsored by NATS, CNCF, or The Linux Foundation.
