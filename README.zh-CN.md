# nats-uni

[English](./README.md)

面向 **H5 (Web)**、**uni-app** 与 **微信小程序** 的标准 NATS 跨端客户端，直接基于 NATS 官方 [`@nats-io/nats-core`](https://github.com/nats-io/nats.js) v3 协议引擎构建。

> 本项目为基于 `@nats-io/nats-core` 构建的社区开源 SDK。通过实现官方 `Transport` 传输层契约对外返回原生的 `NatsConnection`，不重造线协议解析器。

---

## 核心特性

- **复用官方 `@nats-io/nats-core` v3 引擎**：完整支持 `subscribe`、`publish`、`request`、`headers`、`flush`、`drain`、心跳保活、断线重连、Token/JWT/NKey 鉴权，并可无缝配合 `@nats-io/jetstream` 与 `@nats-io/kv` 等官方扩展库。
- **标准优先、拒绝静默兜底**：
  - 当运行环境缺失必要标准能力时显式抛出结构化 `NatsUniError`，不吞错、不做模糊降级。
  - 在微信小程序端通过 `wx.getRandomValues` 预热硬件安全随机熵池来提供标准 W3C `crypto.getRandomValues`，**绝不静默降级为 `Math.random()`**。
- **多入口按需打包**：提供 `nats-uni`（自动路由）、`nats-uni/web`、`nats-uni/uni`、`nats-uni/wx` 四个子入口，最大化减小小程序产物体积。
- **双形态发布**：同时提供标准 npm 包（`nats-uni` ESM/CJS + `.d.ts`）以及可直接放入 HBuilderX 使用的 DCloud `uni_modules/zsh-nats-uni` 自包含插件。
- **二进制帧精确切片**：发送 `Uint8Array` 时严格按 `byteOffset` 与 `byteLength` 切片生成 `ArrayBuffer`，避免底层共享缓冲区脏字节破坏 NATS 协议帧。

---

## 安装方式

### 方式一：npm 安装（推荐用于 Vite / CLI / 现代前端工程）

```bash
npm install nats-uni
```

### 方式二：DCloud `uni_modules`（适用于 HBuilderX 工程）

在仓库根目录执行插件构建脚本：

```bash
npm run build:uni-module
```

将生成的 `uni_modules/zsh-nats-uni/` 目录复制到你的 uni-app 项目的 `uni_modules/` 目录中（或后续直接从 DCloud 插件市场引入 `zsh-nats-uni`）。

---

## 快速使用

### 1. 统一自动路由入口（`nats-uni`）

```ts
import { connect, headers } from 'nats-uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  // token: 'your-auth-token', // 无鉴权时请勿传空字符串，省略即可
})

// 订阅主题（标准 NATS 点分主题与通配符 * / >）
const sub = nc.subscribe('room.101.*')
;(async () => {
  for await (const msg of sub) {
    console.log(msg.subject, msg.string(), msg.headers?.get('x-trace-id'))
  }
})()

// 发布带 Headers 的消息
const hdrs = headers()
hdrs.set('x-trace-id', 'req-001')
nc.publish('room.101.status', JSON.stringify({ state: 'playing' }), { headers: hdrs })

// 请求-响应（自动触发 @nats-io/nuid 生成安全 Inbox）
const reply = await nc.request('service.ping', 'hello', { timeout: 3000 })
console.log('收到回复:', reply.string())

// 优雅排空并关闭
await nc.drain()
```

### 2. 按平台显式导入（推荐，产物体积最小）

```ts
// H5 / Web 端（零额外封装，直接委托官方 wsconnect）
import { connect } from 'nats-uni/web'

// uni-app 跨端（基于 uni.connectSocket，覆盖 H5 / 小程序 / App）
import { connect } from 'nats-uni/uni'

// 原生微信小程序 / Taro（基于 wx.connectSocket + wx.getRandomValues）
import { connect } from 'nats-uni/wx'
```

### 3. DCloud `uni_modules/zsh-nats-uni` 引入示例

```ts
import { connect } from '@/uni_modules/zsh-nats-uni/js_sdk/uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## 平台兼容矩阵与基础库要求

| 入口 | 目标运行环境 | 底层连接实现 | 运行时要求与说明 |
| :--- | :--- | :--- | :--- |
| `nats-uni/web` | 浏览器 / H5 | 原生 `WebSocket` | 现代浏览器原生支持，直通官方 `wsconnect` |
| `nats-uni/uni` | uni-app（H5 / 小程序 / App） | `uni.connectSocket` | 自动传入 `complete: () => {}` 确保返回 `SocketTask`；在微信小程序端自动检测并预热 `wx.getRandomValues` |
| `nats-uni/wx` | 微信小程序 | `wx.connectSocket` | 推荐微信基础库 **`>= 3.0.0`**（原生支持 `URL`、`TextEncoder`、`TextDecoder`），随机熵池通过 `wx.getRandomValues` 预取 |

### 关于微信小程序 `crypto.getRandomValues` 适配说明

`@nats-io/nats-core` 依赖 `@nats-io/nuid` 生成 `_INBOX.<nuid>` 等唯一标识，其依赖标准同步接口 `globalThis.crypto.getRandomValues(typedArray)`。由于微信小程序仅提供异步的 `wx.getRandomValues({ length })`：

1. `nats-uni/wx`（及运行在微信端的 `nats-uni/uni`）在 `connect()` 建连前会先通过 `wx.getRandomValues` 预热一块密码学安全熵池（默认 256 字节，低于 64 字节自动后台补充），并挂载符合 W3C 签名的 `globalThis.crypto.getRandomValues`；
2. 若运行环境既无原生 `crypto.getRandomValues` 又无 `wx.getRandomValues`，或熵池耗尽，SDK 会直接抛出 `NatsUniError`（`CRYPTO_UNAVAILABLE` / `CRYPTO_POOL_EXHAUSTED`），绝不静默退化成 `Math.random()`。

---

## NATS 服务端配置注意事项

浏览器和微信小程序不支持原始 TCP 连接（`nats://host:4222`），必须在 `nats-server.conf` 中启用 `websocket` 监听：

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

- **连接地址 vs 订阅主题**：`servers` 中使用 `wss://`（本地调试可用 `ws://`）；`subscribe` / `publish` 依然使用标准 NATS 主题语法（如 `soslink.user.123`、`room.>`）。
- **微信小程序合法域名**：需在微信公众平台配置 `wss://` 域名到 **socket 合法域名**。
- **H5 跨域 Origin 校验**：微信小程序不发浏览器 `Origin` 头，而 H5 浏览器必定发送 `Origin`，切记将 H5 域名加入服务端 `allowed_origins`（或确认 `same_origin` 配置）。

---

## 配合 `@nats-io/jetstream` / `@nats-io/kv` 使用

由于 `connect()` 返回的是官方原生的 `NatsConnection`，可以直接配合官方上层扩展库使用：

```ts
import { connect } from 'nats-uni/uni'
import { jetstream } from '@nats-io/jetstream'

const nc = await connect({ servers: 'wss://your-nats-ws-server:8443' })
const js = jetstream(nc)
await js.publish('orders.created', JSON.stringify({ orderId: 42 }))
```

---

## 自定义 `SocketAdapter`

如需接入支付宝小程序、抖音小程序、自定义 WebView 桥接或编写单元测试，可自行实现 `SocketAdapter`：

```ts
import { connectWithAdapter, type SocketAdapter } from 'nats-uni'

const customAdapter: SocketAdapter = {
  name: 'custom-runtime',
  connect(options) {
    // 返回实现 send / close / onOpen / onMessage / onClose / onError 的 SocketTaskLike
    ...
  },
}

const nc = await connectWithAdapter(customAdapter, {
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## 本地开发与验证

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

## License

[MIT](./LICENSE)
