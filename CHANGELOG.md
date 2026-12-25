# 更新日志

本文件遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范，版本号遵循 [语义化版本（SemVer）](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.3.2] - 2026-12-25

### 修复

- `ProtocolHandler.resetOutbound()` 改为通过私有引用集合 `controlFrames` 精准剔除未刷新的 `SUB`/`UNSUB` 与 `PING_CMD` 控制帧（与官方直接 `outbound.reset()` 不同，本库保留重连前未发出的 `PUB`/`HPUB` 业务帧），消除重连时重复重放旧控制命令与幽灵订阅风险，同时避免误删任意二进制载荷。
- 修正官方在 `close()` 时未 reject 残留 `pongs` 以及断线重连态调用 `nc.drain()` 可能永久挂起的缺陷：`close()` 在 `finally` 中（`connectError(err)` 先行执行之后）以 `err ?? new ClosedConnectionError()` 清理并 reject 在途 `pongs`；`drain()` 在无活跃连接时直接进入 `close()` 收口并保留已入队列消息消费。
- 对齐官方 `WsConnectionOptions.wsFactory` 行为：在无全局 `WebSocket` / `uni` / `wx` 运行时下，`nats-uni` 与 `nats-uni/web` 通过内部占位适配器允许仅传 `opts.wsFactory` 正常建连。

### 文档

- 在中英双语 `README` 中新增与官方 `@nats-io/nats-core@3.5.0` 的差异分类汇总（区分“修正官方自身缺陷”与“零依赖/跨端适配扩展”）。

## [0.3.1] - 2026-12-09

### 修复

- 修复 `request({ noMux: true })` 在 `nc.close()` 时 Promise 永久挂起的问题，以及 `requestMany({ noMux: true })` 对 `NATS/1.0 503 No Responders` 的判定与错误终止路径一致性。
- 修复 `QueuedIteratorImpl` 消费内部回调后 `getPending()` 计数虚高及异步 `yield` 期间并发 `push + stop()` 丢弃尾部消息/事件的问题。
- 修复 `ProtocolHandler.flush()` 与 `resetOutbound()` 在握手窗口期的 `PING`/`pongs` 配对错位问题，并保障连接关闭前已收批次帧（含 `-ERR` 认证错误）完整解析且不将断线缓冲排空到已关闭传输层。
- 修复 `SubscriptionImpl.drain()` 未等待已启动的异步迭代器消费完队列、`resub()` 覆写 `max`、重连后 `sub.unsubscribe(max)` 未扣减旧连接已收条数以及重复发送 `UNSUB` 的问题。
- 修复单节点 `INFO` 误派发空 `update` 事件、`maxReconnectAttempts: 0` 仍重试 1 次、已连接态认证过期误发 `staleConnection`、切节点成功后残留 `AuthorizationError` 以及已关闭连接调用 `status()` 挂起的问题。
- 修复 `MsgHdrsImpl.toString()` 丢弃无 description 的状态码、`Parser` 兼容 Tab 分隔控制行并严格校验 `sid` 与字节长度、`credsAuthenticator` 单次调用动态回调以及 `NKeySigner.sign` 透传可选 `AbortSignal`。
- 消除 `CRLF`/`PING_CMD`/`PONG_CMD` 模块顶层调用 `encodeUtf8` 导致的顶层 `new TextEncoder()` 实例化，补充 `TextEncoder`/`TextDecoder` 构造异常兜底降级；修复微信内置浏览器 H5 加载 `jweixin` 时的自动路由误判，并为 `uni`/`wx` 适配器的 `task.close()` 补充 `fail` 回调。

### 改进

- 完善开源 SDK 工程规范：`package.json` 的 `exports` 区分 ESM（`.d.ts`）与 CJS（`.d.cts`）条件类型映射，补充 `engines`、`publishConfig` 与 `./package.json` 导出。
- 修正 npm 打包白名单，显式排除 `dist/*.zip` 并纳入 `CHANGELOG.md`。
- 新增 `CHANGELOG.md`、`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、GitHub Issue/PR 模板及 CI/Release 自动化工作流。
- `uni_modules` 构建脚本改为从根目录 `CHANGELOG.md` 自动同步历史发布版本记录。

## [0.3.0] - 2026-12-08

### 新增

- 严格对标 `@nats-io/nats-core@3.5.0` 重构协议状态机（`ProtocolHandler`、`Servers`、`Heartbeat`、`MuxSubscription`、`QueuedIterator`），完整对齐 14 个官方错误类与 12 种 `Status` 事件。
- 新增零依赖自定义 NKey / JWT / `.creds` 签名注入（`NKeySigner`、`NKeySeedProvider`）与 `authenticatorPending` 诊断事件支持。
- 统一多端适配器全局访问（`getWebSocketConstructor`、`getUniRuntime`、`getWxRuntime`），并在 `.` / `./web` / `./uni` / `./wx` 四个入口统一导出 `connect` 与 `wsconnect`。

### 变更

- 许可证调整为 **Apache-2.0**，补充 `NOTICE` 上游归属声明以及独立第三方项目与商标声明。
- 完善中英双语文档（`README.md`、`README.zh-CN.md`），系统说明库定位、设计依托、核心原理与官方标准边界。
- 同步生成 DCloud `uni_modules/zsh-nats-uni` 插件包说明文档、许可文件与包体积记录。

## [0.2.0] - 2026-12-07

### 新增

- 重写为零外部运行时依赖的标准 NATS Core 客户端，全面兼容微信 `WAServiceMainContext` / `WASubContext` 双 Realm 沙箱与 ES5 转译。
- 实现增量字节级协议解析状态机（`Parser`）、无 `BigInt` 双 32 位 NUID 与异步熵池预热、跨 Realm 二进制安全检测及沙箱安全 URL/Abort/微任务原语。
- 新增 DCloud `uni_modules/zsh-nats-uni` 插件自动化构建脚本（`scripts/build-uni-module.mjs`）及真实 `nats-server` WebSocket E2E 与微信沙箱单元测试。

## [0.1.0] - 2026-12-07

### 新增

- 初始化 `nats-uni` 多端 NATS WebSocket SDK（兼容 H5、uni-app 与微信小程序）及基础测试套件。

[Unreleased]: https://github.com/zsh2722/nats-uni/compare/v0.3.2...HEAD
[0.3.2]: https://github.com/zsh2722/nats-uni/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/zsh2722/nats-uni/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/zsh2722/nats-uni/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/zsh2722/nats-uni/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/zsh2722/nats-uni/releases/tag/v0.1.0
