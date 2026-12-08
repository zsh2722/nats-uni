# 贡献指南

感谢关注并参与 `nats-uni` 开源项目！为确保 SDK 在浏览器 H5、uni-app 与微信小程序（含 ES5 转译及双 Realm 沙箱环境）中保持一致与稳定，请在贡献代码前阅读本指南。

## 开发环境与常用命令

- **Node.js**：`>= 18.0.0`（推荐 Node 20 / 22 LTS）
- **包管理器**：`npm`

```bash
# 安装开发依赖
npm install

# 类型检查
npm run typecheck

# 代码规范检查（要求 0 warnings）
npm run lint

# 构建 npm 产物与 DCloud uni_modules 插件包
npm run build

# 运行全量单元测试与产物契约测试（构建后执行）
npm test

# 可选：连接真实 nats-server 进行 WebSocket 端到端测试
NATS_E2E_URL=wss://demo.nats.io:8443 npm run test:e2e
```

## 架构与编码红线

`nats-uni` 来源于对官方 [nats-io/nats.js](https://github.com/nats-io/nats.js) 仓库中 `@nats-io/nats-core@3.5.0`（Apache-2.0）与 NATS Client Protocol（`protocol: 1`）的零外部运行时依赖独立重实现，同时服务于多端受限运行时。所有进入 `src/` 的代码必须遵守以下红线：

1. **上游来源与逻辑一致性规则**：
   - 模块职责、公开/内部命名、错误类及协议状态机必须严格对齐 `@nats-io/nats-core@3.5.0`（例如 `respondMessage`、`headers()` 参数校验、`wsUrlParseFn` 显式补全 `:443`/`:80` 以配合 `hostPort` 与 Gossip 去重、`nkeyAuthenticator` 无 `nonce` 返回结构等）。
   - 修改核心协议或状态机行为前，必须先对照上游源码核实是否存在真逻辑差异，严禁私自改写导致不可预估偏差。
2. **零外部运行时依赖**：`package.json` 的 `dependencies` 必须保持为空（`{}`），禁止引入需要运行时 polyfill 的第三方包。
3. **严禁 ES5 / 小程序不兼容语法**：
   - 禁止使用 `BigInt()`、`123n` 字面量或 `**` 幂运算（防微信小程序 ES6 转 ES5 崩溃）。
   - 禁止裸调用 `new URL(...)`、`new AbortController(...)`、`queueMicrotask(...)` 或裸访问 `globalThis`（须使用 `src/core/runtime.ts` 与 `src/core/url.ts` 提供的安全封装）。
   - 禁止使用 `instanceof ArrayBuffer` 或 `instanceof Uint8Array`（须使用 `isArrayBuffer` / `isUint8Array` 等跨 Realm 安全判断）。
   - 禁止在模块顶层直接或通过 `encodeUtf8` 等辅助函数间接实例化 `new TextEncoder()` / `new TextDecoder()`（固定 ASCII 协议常量须使用静态 `Uint8Array` 字节数组，运行时懒初始化须带 `try/catch` 与纯 JS UTF-8 兜底）。
   - `uni` / `wx` 适配器调用 `connectSocket`、`close` 等方法须显式传入 `complete` / `fail` 回调，避免返回未处理 Promise 引起运行时异常。
4. **跨端兼容与类型严谨**：
   - TypeScript 启用严格模式（`strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitOverride: true`）。
   - ESLint 要求 `--max-warnings 0`，且类型导入须使用内联 `type` 语法（如 `import { type Foo } from './bar'`）。
5. **协议与文档同步**：
   - 新增或修改公开 API 须同步更新四个入口（`.`、`./web`、`./uni`、`./wx`）的导出与测试。
   - 若修改版本或对外行为，请同步更新 `CHANGELOG.md`（遵循 Keep a Changelog 格式）。

## 分支与提交规范

推荐使用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 规范编写提交信息，例如：

- `feat(protocol): ...` 新特性
- `fix(wx): ...` Bug 修复
- `docs: ...` 文档更新
- `test: ...` 测试补充
- `build: ...` 构建与工程配置变更
- `refactor: ...` 重构（不影响现有行为）

## 提交 Pull Request 前自检

1. 代码改动聚焦单一目标，附带对应单元测试（尤其是协议边界或平台适配场景）。
2. 已依次执行并全部通过：`npm run typecheck`、`npm run lint`、`npm run build`、`npm test`。
3. 如涉及对外 API 或兼容性变更，已同步更新 `README.md`、`README.zh-CN.md` 与 `CHANGELOG.md`。
4. 提交内容中未包含任何真实凭证、测试账号密钥或本地临时文件。

## 开源许可

本仓库采用 **Apache License 2.0** 协议开源。向本仓库提交的任何贡献均视为同意按 Apache-2.0 协议条款许可分发（详见 [LICENSE](./LICENSE) 第 5 条与 [NOTICE](./NOTICE)）。
