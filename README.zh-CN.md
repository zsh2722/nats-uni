# nats-uni

[![CI](https://github.com/zsh2722/nats-uni/actions/workflows/ci.yml/badge.svg)](https://github.com/zsh2722/nats-uni/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/nats-uni)](https://www.npmjs.com/package/nats-uni)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

[English](./README.md) · [更新日志](./CHANGELOG.md) · [贡献指南](./CONTRIBUTING.md) · [安全政策](./SECURITY.md)

面向 **H5 (Web)**、**uni-app** 与 **微信小程序** 的**零外部运行时依赖标准 NATS Core 客户端 SDK**，严格对标官方稳定版 **`@nats-io/nats-core@3.5.0`** 与 NATS 官方线协议规范设计实现。

> **独立项目与商标声明**：`nats-uni` 是独立的第三方社区开源项目，与 NATS、CNCF 或 The Linux Foundation 无官方隶属、赞助或背书关系；NATS 是 The Linux Foundation 的注册商标。

---

## 一、这个库是做什么的（定位与用途）

`nats-uni` 旨在解决标准 NATS Core 客户端在浏览器 H5、uni-app 多端和微信小程序中的无缝复用问题：

- **统一多端 NATS Core 接入**：用一套完全一致的 `@nats-io/nats-core@3.5.0` 用法，在浏览器 / Node 22+ / uni-app（H5、微信小程序、App-Vue）/ 原生微信小程序上通过 WebSocket（`ws://` / `wss://`）直连标准 `nats-server`。
- **双形态分发**：同时作为多入口 npm 包（`nats-uni`、`nats-uni/web`、`nats-uni/uni`、`nats-uni/wx`）与 DCloud `uni_modules/zsh-nats-uni` 插件分发，零额外配置即可集成。
- **开箱支持现代 NATS 核心特性**：支持发布/订阅（回调与 `for await` 异步迭代）、请求-响应（共享 Mux `_INBOX`、显式 `noMux` 与 `requestMany` 多响应流）、`NATS/1.0` Headers、心跳保活、自动重连与重订阅、优雅两阶段停机（`drain`）以及状态流监听（`status`）。

---

## 二、库来源与设计依托

### 1. 库的来源（上游蓝本与独立性）
`nats-uni` 来源于对官方 [nats-io/nats.js](https://github.com/nats-io/nats.js) 仓库中 **`@nats-io/nats-core@3.5.0`**（Apache-2.0 许可证）与 NATS 官方 Client Protocol（`protocol: 1`）的零外部运行时依赖独立重实现，面向 H5、uni-app 与微信小程序受限运行时做了跨端原语与传输层适配（上游归属与修改声明详见 [NOTICE](./NOTICE) 与 [LICENSE](./LICENSE)）。

本库不以简化或自创语法为目标，而是严格以以下官方规范作为唯一工程蓝本：
- **接口、类型与内部状态机蓝本**：官方稳定版 **`@nats-io/nats-core@3.5.0`**（含公开接口、选项校验、14 个官方错误类、12 种 `Status` 状态事件与内部 `ProtocolHandler` / `Servers` / `Heartbeat` / `QueuedIterator` / `MuxSubscription` 模块划分）。
- **网络线协议蓝本**：NATS 官方 **Client Protocol（`protocol: 1`）** 与 **RFC 6455 WebSocket** 二进制帧传输。

### 2. 为什么不直接包裹 `@nats-io/nats-core`，而是按其规范零依赖实现？
经在微信小程序真实环境实测，直接运行或包裹上游 `@nats-io/nats-core` 会遇到以下底层物理冲突，无法靠外层垫片彻底根治：
1. **ES5 转译与 `BigInt **` 冲突**：微信开发者工具默认开启“ES6 转 ES5”，Babel 会将 `@nats-io/nuid` 顶层的 `BigInt` 幂运算错误编译为 `Math.pow(BigInt, BigInt)`，导致启动直接抛 `TypeError` 白屏。
2. **沙箱词法遮蔽 Web API**：微信小程序 `WASubContext` 通过函数形参将 `URL`、`AbortController`、`queueMicrotask`、`WebSocket` 等遮蔽为局部 `undefined`，运行时给全局对象打补丁对裸调用无效。
3. **跨 Realm `instanceof` 失效**：微信基础库 API 运行在 `WAServiceMainContext`，回传到逻辑层 `WASubContext` 的 `ArrayBuffer` 属于不同 JS Realm，原生 `instanceof ArrayBuffer` 与 `instanceof Uint8Array` 恒为 `false`。
4. **词法全局与异步熵源差异**：`wx` / `uni` 可能仅存在于词法作用域而不在 `globalThis` 上，且小程序缺乏同步的 `crypto.getRandomValues`，只能通过异步 `wx.getRandomValues` 获取安全随机字节。

因此，我们选择**零外部运行时依赖（`dependencies: {}`）**，在严格复刻 `@nats-io/nats-core@3.5.0` 状态机与接口的前提下，将所有跨端差异隔离到底层适配与运行时原语模块中。

---

## 三、核心原理与三层架构（原理是什么）

本库采用清晰的三层解耦架构：

```text
+-------------------------------------------------------------------+
| 出口：标准 NATS API 层（对齐 @nats-io/nats-core@3.5.0）            |
|  index.ts / web.ts / uni.ts / wx.ts / exports.ts / nats.ts        |
+-------------------------------------------------------------------+
                                 |
                                 v
+-------------------------------------------------------------------+
| 中间：零依赖标准协议引擎（1:1 复刻官方模块职责）                    |
|  protocol.ts (ProtocolHandler, SubscriptionImpl, Subscriptions)   |
|  parser.ts (增量字节状态机) | headers.ts | msg.ts | databuffer.ts  |
|  servers.ts | heartbeats.ts | muxsubscription.ts | request.ts     |
|  authenticator.ts | options.ts | queued_iterator.ts | errors.ts   |
+-------------------------------------------------------------------+
                                 |
                                 v
+-------------------------------------------------------------------+
| 入口：平台传输契约与跨端安全原语层                                   |
|  transport.ts (SocketAdapterTransport) | ws_connect.ts            |
|  adapters/{web,uni,wx}.ts | runtime.ts | url.ts | nuid.ts         |
+-------------------------------------------------------------------+
```

关键核心原理如下：

1. **增量字节级协议解析（[parser.ts](./src/core/parser.ts)）**
   - 使用字节偏移与状态枚举（`ControlLine` / `Payload`）增量消费 WebSocket 二进制帧。
   - 严格按照 `CRLF`（`\r\n`）和消息头声明的字节数切割 `MSG` / `HMSG` 负载，免疫任意半包、粘包及多字节 UTF-8（中文/Emoji）跨帧拆分，并支持超 64KB 的大型集群 `INFO` 帧。

2. **跨 Realm 安全二进制与零黑魔法原语（[runtime.ts](./src/core/runtime.ts)、[url.ts](./src/core/url.ts)）**
   - 统一通过 `Object.prototype.toString` 与 `ArrayBuffer.isView` 检测跨上下文 `ArrayBuffer`/`Uint8Array`，写出前通过 `toExactArrayBuffer` 按 `byteOffset`/`byteLength` 精确切片。
   - 使用 `getGlobalObject()` 依次检查 `typeof globalThis !== 'undefined'` 等全局引用，以 `Promise.resolve().then` 替代 `queueMicrotask`，内置 `MiniAbortController` 兜底，纯 RFC 3986 正则实现 `wsUrlParseFn` / `hostPort` / 内嵌凭据提取，懒初始化 `TextEncoder`/`TextDecoder` 并附完整纯 JS UTF-8 编解码兜底。

3. **无 `BigInt` 高低 32 位拆分 NUID 与异步熵池（[nuid.ts](./src/core/nuid.ts)）**
   - 将 $62^{10}$ 拆分为 `MAX_HI = 195414611` 与 `MAX_LO = 2462778368` 双 32 位整数算术，生成完全符合 Go `nats-io/nuid` 标准的 22 位 Base62 ID，彻底零 `BigInt` 与零 `**`。
   - 微信小程序端首次建连时自动检测并在熵池不足 64 字节时通过 `wx.getRandomValues` 预热；若全局 `nuid` 早期曾用弱随机初始化，注入真随机熵后自动刷新前缀。

4. **多节点轮询、微任务合包与可靠状态机（[protocol.ts](./src/core/protocol.ts)、[servers.ts](./src/core/servers.ts)、[heartbeats.ts](./src/core/heartbeats.ts)）**
   - **合并与断线缓冲**：出站帧经 `DataBuffer` 缓冲并在微任务（或超 `32KB` 阈值立即）刷新；断线期间发送的业务 `PUB`/`HPUB` 帧安全保留，重连后先恢复订阅再有序 flush。
   - **会话隔离与故障恢复**：每次重连 `prepare()` 重置会话级 `pongs` 与 `parser`、中止废弃的异步认证请求，彻底杜绝握手断连引起的 `PONG` 错位；底层 `task.send` 异步失败时立即按断线处理而非静默假在线。
   - **非致命错误精准隔离**：收到 `-ERR 'Permissions Violation ...'` 仅关闭对应订阅或拒绝对应请求，不断开整条健康连接。
   - **两阶段优雅停机（`drain`）**：先通知各订阅 `UNSUB` 并允许在途回调继续调用 `msg.respond()`、等待在途处理完成后再置位 `noMorePublishing = true` 并 `flush()` 关闭。
   - **独立扇出 `status()`**：每次调用 `nc.status()` 分配独立 `QueuedIteratorImpl`，`break` 自动注销，无人消费时零内存堆积。

5. **零依赖自定义 NKey / JWT 签名注入原理（[authenticator.ts](./src/core/authenticator.ts)）**
   - 不捆绑庞大或不兼容小程序的第三方 Ed25519 库，而是通过标准接口解耦密码学实现：
     - **`NKeySigner`**：直接注入同步或异步签名器（如 WebCrypto、硬件密钥或服务端接口代签 `nonce`），返回值支持 `Uint8Array`（内部纯 JS `base64UrlEncode` 编码）或已编码字符串。
     - **`NKeySeedProvider`**：与 `@nats-io/nkeys` 鸭子类型兼容的种子解析器，供需要本地解析原始 seed 或 `.creds` 文件的场景按需注入。
   - 若服务端在异步签名未完成前返回 `AuthorizationError`（`auth_timeout`），客户端会自动通过 `status()` 派发官方 `{ type: 'authenticatorPending', server, pending }` 诊断事件，并触发 `AbortSignal` 通知取消在途请求。

---

## 四、遵循的标准与明确边界（标准是什么）

| 维度 | 遵循的标准规范与硬性要求 |
| :--- | :--- |
| **线协议标准** | NATS Client Protocol（`protocol: 1`）：`INFO`、`CONNECT`、`PING`/`PONG`、`SUB`/`UNSUB`、`PUB`/`HPUB`、`MSG`/`HMSG`、`+OK`、`-ERR`；`NATS/1.0` Headers（RFC 822 键校验、`503 No Responders`）；RFC 6455 WebSocket 二进制帧。 |
| **API 与行为标准** | 严格对齐 **`@nats-io/nats-core@3.5.0`**：方法名、参数类型、14 个官方错误类（ES5 安全的 `Object.setPrototypeOf` + `cause`）、12 种 `Status` 事件、`Match.Exact` 默认匹配、`sub.unsubscribe(max)` 累计总接收上限、`requestMany` 全策略、`publish()` 拒绝不支持 headers 的老服务端、四个入口统一导出 `connect` / `wsconnect`。 |
| **产物安全红线** | 构建目标 `es2018`，产出包零 `BigInt`、零 `**` 幂运算、零 `instanceof ArrayBuffer` / `instanceof Uint8Array`、零裸 `URL` / `AbortController` / `queueMicrotask` / `globalThis`、零模块顶层 `new TextEncoder()`。 |
| **明确平台边界** | 1. 基于 WebSocket 传输，不支持客户端自定义 `tls` 证书配置（传入显式报错）。<br>2. 微信小程序生产环境仅支持 `wss://` 且需配置 socket 合法域名。<br>3. 不支持编译为原生 Kotlin/Swift 的 `uni-app x (UTS)`。<br>4. 零依赖模式下，使用原始 NKey seed 或 `.creds` 需显式注入 `NKeySigner` 或 `NKeySeedProvider`（Bearer JWT 可零配置直接使用）。 |

### 与官方 `@nats-io/nats-core@3.5.0` 的差异与修复记录

本库以官方 `@nats-io/nats-core@3.5.0` 为唯一行为基线；所有已知差异均限定在以下两类，并在对应源码处附有说明注释：

| 类别 | 模块 / 行为 | 官方表现 | `nats-uni` 处理方式与原因 |
| :--- | :--- | :--- | :--- |
| **修正官方缺陷** | `ProtocolHandler.close()`（[protocol.ts](./src/core/protocol.ts)） | 未 reject 残留 `pongs`，关闭瞬间在途 `nc.flush()` 可能永久 pending | `close()` 的 `finally` 中（`connectError` 后）以 `err ?? new ClosedConnectionError()` reject 残留 `pongs`，防止 `flush()`/`sub.drain()` 挂起 |
| **修正官方缺陷** | `ProtocolHandler.drain()`（[protocol.ts](./src/core/protocol.ts)） | 断线重连态调用 `nc.drain()` 会等待不可达的 `UNSUB + PING/PONG` 往返导致挂起 | 无活跃传输层时置位 `noMorePublishing = true` 并直接进入 `close()` 收口，已入本地队列的迭代器消息仍可消费完毕 |
| **离线缓冲扩展** | `ProtocolHandler.resetOutbound()`（[protocol.ts](./src/core/protocol.ts)） | 直接调用 `this.outbound.reset()` 清空缓冲 | 保留重连前未发出的 `PUB`/`HPUB` 业务帧；通过私有 `controlFrames` 引用集合精准剔除 `SUB`/`UNSUB` 与 `PING_CMD`，既防幽灵订阅又避免误删二进制载荷 |
| **零依赖解耦** | 认证与签名（[authenticator.ts](./src/core/authenticator.ts)） | 可配合 `@nats-io/nkeys` | 不捆绑 Ed25519 依赖；Bearer JWT 零配置可用，NKey seed / `.creds` 通过 `NKeySigner`（透传可选 `AbortSignal`）或 `NKeySeedProvider` 注入，内部纯 JS `base64UrlEncode` |
| **跨端/沙箱适配** | 运行时原语（[runtime.ts](./src/core/runtime.ts)、[url.ts](./src/core/url.ts)、[nuid.ts](./src/core/nuid.ts)） | 依赖标准 Web API、`instanceof`、`BigInt **` 与同步 `crypto` | 使用 `getGlobalObject()`、`Promise.resolve().then`、`MiniAbortController`、纯正则 RFC 3986 URL 解析、跨 Realm 类型检测与精确切片、懒初始化 UTF-8 编解码兜底、静态 `Uint8Array` 常量、双 32 位 `Nuid` 与 `wx.getRandomValues` 异步熵池 |
| **异常与环境范围** | 传输与运行时（[errors.ts](./src/core/errors.ts)、[adapters/](./src/adapters)） | 要求 Node `>= 22`，含 TCP/DNS 传输 | 额外提供结构化 `NatsUniError`（6 种运行时错误码）；`package.json` 支持 Node `>= 18`（可通过 `customWebSocket` 或 `opts.wsFactory` 接入）；`uni`/`wx` 适配器补充 `complete`/`fail` 回调并在微信 H5 优先原生 `WebSocket` |

### 编写与维护规则

为保证 SDK 在后续迭代中不偏离上游规范并持续兼容多端沙箱环境，代码设计与维护必须遵守以下四条规则：

1. **上游逻辑与命名强一致规则**：与 `@nats-io/nats-core@3.5.0` 对应的模块划分、公开/内部类名、方法签名、错误类及 `Status` 语义必须保持一致；对原有行为（包括 `respondMessage`、`headers()` 参数校验、`wsUrlParseFn` 显式补全 `:443`/`:80` 以配合 `hostPort` 与集群 Gossip 去重、`nkeyAuthenticator` 无 `nonce` 返回 `{ nkey, sig: '' }` 等）进行任何调整前，必须先对照上游源码确认存在真逻辑差异，严禁私自改写导致不可预估偏差。
2. **零外部运行时依赖规则**：`package.json` 的 `dependencies` 恒保持 `{}`；密码学私钥与种子解析统一通过 `NKeySigner` / `NKeySeedProvider` 接口注入解耦。
3. **多端沙箱与 ES5 产物红线规则**：构建目标为 `es2018`，禁止 `BigInt`、`**`、`instanceof ArrayBuffer`/`Uint8Array`、裸调用 `URL`/`AbortController`/`queueMicrotask`/`globalThis`，以及在模块顶层直接或通过 `encodeUtf8` 等辅助函数间接触发 `new TextEncoder()`/`new TextDecoder()`（固定 ASCII 协议常量须使用静态 `Uint8Array` 字节数组，运行时懒初始化须带 `try/catch` 与纯 JS UTF-8 兜底）；`uni`/`wx` 底层 socket 调用须显式传递 `complete`/`fail` 回调。
4. **严格类型与契约验证门禁**：任何改动须满足 TypeScript 严格检查、`eslint --max-warnings 0`、全量协议/状态机单元测试、真实 WebSocket 环回测试以及微信双 Realm 产物级合规测试全量通过。

---

## 安装方式

### 方式一：npm 安装

```bash
npm install nats-uni
```

### 方式二：DCloud `uni_modules`（适用于 HBuilderX）

在仓库根目录执行构建命令：

```bash
npm run build:uni-module
```

将生成的 `uni_modules/zsh-nats-uni/` 复制到项目的 `uni_modules/` 目录中即可直接引入。

---

## 快速使用

### 1. 统一自动路由入口（`nats-uni`）

```ts
import { connect, headers, Match } from 'nats-uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  // token: 'your-auth-token', // 无鉴权时请省略，勿传空字符串
})

// 订阅主题（支持 * / > 通配符）
const sub = nc.subscribe('room.101.*')
;(async () => {
  for await (const msg of sub) {
    console.log(msg.subject, msg.string(), msg.headers?.get('x-trace-id', Match.CanonicalMIME))
  }
})()

// 发布带 NATS/1.0 Headers 的消息
const hdrs = headers()
hdrs.set('X-Trace-Id', 'req-001')
nc.publish('room.101.status', JSON.stringify({ state: 'playing' }), { headers: hdrs })

// 请求-响应
const reply = await nc.request('service.ping', 'hello', { timeout: 3000 })
console.log('收到回复:', reply.string())

// 两阶段优雅排空并关闭
await nc.drain()
```

### 2. 零依赖自定义签名注入（NKey / JWT / `.creds`）

```ts
import {
  connect,
  credsAuthenticator,
  jwtAuthenticator,
  nkeyAuthenticator,
  type NKeySigner,
} from 'nats-uni'

// 方式 A：注入自定义 NKeySigner（可接入 WebCrypto、小程序硬件/后端签名接口，支持可选 AbortSignal 透传）
const customSigner: NKeySigner = {
  getPublicKey: () => 'UA...',
  sign: async (nonceBytes, signal) => {
    // 返回签名原始字节（自动转为 URL-safe Base64）或已编码字符串均可
    return await signNonceRemotely(nonceBytes, signal)
  },
}

const nc1 = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  authenticator: jwtAuthenticator('eyJ0eXAiOiJKV1Qi...', customSigner),
})

// 方式 B：使用原始 seed 或 .creds 时，注入符合 NKeySeedProvider 契约的库（如 @nats-io/nkeys）
// import { fromSeed, encode } from '@nats-io/nkeys'
// const nc2 = await connect({
//   servers: 'wss://your-nats-ws-server:8443',
//   authenticator: credsAuthenticator(credsText, { fromSeed, encode }),
// })
```

### 3. 按平台显式导入

```ts
// H5 / Web / Node 22+
import { connect, wsconnect } from 'nats-uni/web'

// uni-app 跨端（基于 uni.connectSocket）
import { connect, wsconnect } from 'nats-uni/uni'

// 原生微信小程序 / Taro（基于 wx.connectSocket + wx.getRandomValues）
import { connect, wsconnect } from 'nats-uni/wx'
```

### 4. DCloud `uni_modules/zsh-nats-uni` 示例

```ts
import { connect } from '@/uni_modules/zsh-nats-uni/js_sdk/uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## 平台兼容矩阵

| 入口 | 目标运行环境 | 底层实现 | 兼容状态与说明 |
| :--- | :--- | :--- | :--- |
| `nats-uni/web` | 现代浏览器 / H5 / Node 22+ / Deno / Bun | 原生 `WebSocket` | 完整支持（强制 `arraybuffer`）；Node 18/20 可传入 `ws` 构造器 |
| `nats-uni/uni` | uni-app（H5 / 微信小程序 / App-Vue） | `uni.connectSocket` | 微信小程序与 H5 完整支持；App-Vue 兼容（未做真机实测） |
| `nats-uni/wx` | 原生微信小程序（>= 2.15.0） / Taro | `wx.connectSocket` | 完整支持（`WAServiceMainContext`/`WASubContext` 跨 Realm 安全，兼容 ES5 转译） |
| — | `uni-app x` (UTS) | — | 不支持（UTS 原生编译不直接运行 JS SDK） |

> 说明：在纯浏览器 H5 中若通过统一入口 `nats-uni` 调用 `connect()`（同时存在 `uni` 与原生 `WebSocket`，且无 `wx.connectSocket` / `plus`，兼容微信内置浏览器 H5 引入 `jweixin`），SDK 会自动优先选用原生 `WebSocket` 适配器，以保证二进制帧类型完全可控。

---

## NATS 服务端配置注意事项

```hcl
websocket {
  port: 8443
  tls {
    cert_file: "/path/to/fullchain.pem"
    key_file: "/path/to/privkey.pem"
  }

  # H5 浏览器请求会自动携带 Origin 头，请务必核对跨域配置：
  same_origin: false
  allowed_origins: [
    "https://your-h5-domain.com"
  ]
}
```

- **连接地址 vs 订阅主题**：`servers` 中填写 `wss://`（本地调试可用 `ws://`）；`subscribe` / `publish` 仍使用标准 NATS 点分主题。
- **微信小程序合法域名**：必须在微信公众平台配置 `wss://` 域名到 **socket 合法域名**。

---

## 本地开发与验证

```bash
npm install
npm run typecheck
npm run lint
npm run build
npm test
# 可选：直连真实 NATS 服务端 E2E 联调
NATS_E2E_URL=wss://demo.nats.io:8443 npm run test:e2e
```

## 开源协议与社区文档

[Apache-2.0](./LICENSE) · [NOTICE](./NOTICE) · [更新日志](./CHANGELOG.md) · [贡献指南](./CONTRIBUTING.md) · [安全政策](./SECURITY.md) · [行为准则](./CODE_OF_CONDUCT.md)

本项目的设计契约、错误分类、状态事件语义及协议状态机架构参考并适配自 [The NATS Authors](https://github.com/nats-io/nats.js) 发布的 `@nats-io/nats-core`（Apache-2.0 许可证）。`nats-uni` 为独立第三方开源实现，与 NATS、CNCF 或 The Linux Foundation 无官方隶属或背书关系。
