# nats-uni

[English](./README.md)

面向 **H5 (Web)**、**uni-app** 与 **微信小程序** 的**零依赖标准 NATS Core 客户端**，严格遵循 NATS 官方线协议与 `@nats-io/nats-core` v3 API 命名规范。

---

## 核心特性

- **零外部运行时依赖（未压缩 ~60 KB / gzip < 15 KB）**：纯 TypeScript 实现官方 NATS Core 线协议（`INFO`、`CONNECT`、`PING`/`PONG`、`SUB`/`UNSUB`、`PUB`/`HPUB`、`MSG`/`HMSG`、`+OK`、`-ERR`）。
- **彻底原生兼容微信小程序沙箱**：
  - **零黑魔法**：不依赖 `URL`、`AbortController`、`queueMicrotask`、`BigInt`、`**` 幂运算或 Node 内置模块（`crypto` / `Buffer`），无需关闭微信开发者工具 ES5 编译。
  - **跨 Realm 安全**：统一采用 `Object.prototype.toString` 与 `ArrayBuffer.isView` 处理二进制数据，避免 `instanceof ArrayBuffer` 在微信 `WAServiceMainContext` 与 `WASubContext` 跨上下文失效。
  - 在微信小程序端自动通过 `wx.getRandomValues` 预热 `nuid` 安全熵池（不阻断建连）。
- **官方 NATS v3 对齐 API**：支持 `connect`、`wsconnect`、`subscribe`（回调与 `for await`）、`publish`、`request`（共享 Mux `_INBOX` 与 `503 NoRespondersError`）、`headers()`（`NATS/1.0`）、`flush`、`drain`、`status()`、`rtt()`、`stats()`、心跳保活与断线自动重连重订阅。
- **双形态发布**：同时支持 npm 多入口包（`nats-uni`、`nats-uni/web`、`nats-uni/uni`、`nats-uni/wx`）与 DCloud `uni_modules/zsh-nats-uni` 插件。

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
import { connect, headers } from 'nats-uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
  // token: 'your-auth-token', // 无鉴权时请省略，勿传空字符串
})

// 订阅主题（支持 * / > 通配符）
const sub = nc.subscribe('room.101.*')
;(async () => {
  for await (const msg of sub) {
    console.log(msg.subject, msg.string(), msg.headers?.get('x-trace-id'))
  }
})()

// 发布带 NATS/1.0 Headers 的消息
const hdrs = headers()
hdrs.set('x-trace-id', 'req-001')
nc.publish('room.101.status', JSON.stringify({ state: 'playing' }), { headers: hdrs })

// 请求-响应
const reply = await nc.request('service.ping', 'hello', { timeout: 3000 })
console.log('收到回复:', reply.string())

// 优雅排空并关闭
await nc.drain()
```

### 2. 按平台显式导入

```ts
// H5 / Web / Node 22+
import { connect } from 'nats-uni/web'

// uni-app 跨端（基于 uni.connectSocket）
import { connect } from 'nats-uni/uni'

// 原生微信小程序 / Taro（基于 wx.connectSocket + wx.getRandomValues）
import { connect } from 'nats-uni/wx'
```

### 3. DCloud `uni_modules/zsh-nats-uni` 示例

```ts
import { connect } from '@/uni_modules/zsh-nats-uni/js_sdk/uni'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
})
```

---

## 平台兼容矩阵

| 入口 | 目标运行环境 | 底层实现 | 兼容与安全特性 |
| :--- | :--- | :--- | :--- |
| `nats-uni/web` | 浏览器 / H5 / Node 22+ | 原生 `WebSocket` | `arraybuffer` 二进制帧传输 |
| `nats-uni/uni` | uni-app（H5 / 小程序 / App） | `uni.connectSocket` | 词法全局 `uni` 检测、`complete: () => {}`、微信端自动注入 `wx.getRandomValues` 熵池 |
| `nats-uni/wx` | 微信小程序 | `wx.connectSocket` | 词法全局 `wx` 检测、跨 Realm 安全二进制处理、零 `URL`/`BigInt`/`AbortController` 依赖 |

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

## License

[MIT](./LICENSE)
