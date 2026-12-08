import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'tsup'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))

const pluginId = 'zsh-nats-uni'
const pluginDir = path.join(rootDir, 'uni_modules', pluginId)
const jsSdkDir = path.join(pluginDir, 'js_sdk')

fs.rmSync(pluginDir, { recursive: true, force: true })
fs.mkdirSync(jsSdkDir, { recursive: true })

await build({
  config: false,
  entry: {
    index: path.join(rootDir, 'src/index.ts'),
    uni: path.join(rootDir, 'src/uni.ts'),
    web: path.join(rootDir, 'src/web.ts'),
    wx: path.join(rootDir, 'src/wx.ts'),
  },
  outDir: jsSdkDir,
  format: ['esm'],
  dts: true,
  clean: true,
  treeshake: true,
  splitting: false,
  target: 'es2018',
  outExtension() {
    return { js: '.js' }
  },
})

const uniModulePkg = {
  id: pluginId,
  displayName: 'nats-uni (零依赖标准 NATS 跨端 SDK)',
  version: rootPkg.version,
  description: '零外部依赖、严格遵循官方 NATS 协议的跨端客户端，原生兼容 H5、uni-app 与微信小程序。',
  keywords: ['nats', 'nats-uni', 'websocket', 'uni-app', '微信小程序', 'h5'],
  repository: 'https://github.com/zsh2722/nats-uni',
  engines: {
    HBuilderX: '^4.0.0',
  },
  dcloudext: {
    type: 'sdk-js',
    category: ['JS SDK', '通用SDK'],
    sale: {
      regular: { price: '0.00' },
      sourcecode: { price: '0.00' },
    },
    contact: {
      qq: '',
    },
    declaration: {
      ads: '无',
      data: '插件仅在用户配置的长连接地址上进行 NATS 协议通信，不额外收集或上报任何个人数据。',
      permissions: '无额外系统权限',
    },
    npmurl: 'https://www.npmjs.com/package/nats-uni',
  },
  uni_modules: {
    dependencies: [],
    encrypt: [],
    platforms: {
      cloud: {
        tcb: 'n',
        aliyun: 'n',
      },
      client: {
        Vue: {
          vue2: 'y',
          vue3: 'y',
        },
        App: {
          'app-vue': 'y',
          'app-nvue': 'u',
        },
        H5: {
          'h5-safari': 'y',
          'h5-chrome': 'y',
        },
        MP: {
          'mp-weixin': 'y',
          'mp-alipay': 'u',
          'mp-baidu': 'u',
          'mp-toutiao': 'u',
          'mp-qq': 'u',
        },
      },
    },
  },
}

fs.writeFileSync(
  path.join(pluginDir, 'package.json'),
  `${JSON.stringify(uniModulePkg, null, 2)}\n`,
  'utf8'
)

const readmeContent = `# ${pluginId}

面向 **H5 (Web)**、**uni-app** 与 **微信小程序** 的零外部运行时依赖标准 NATS Core SDK（\`nats-uni\` 的 DCloud \`uni_modules\` 发布包）。

## 定位、库来源与编写规则

- **定位**：为前端 H5、uni-app 与微信小程序提供与官方完全一致的 WebSocket NATS Core 客户端能力。
- **库来源与设计依托**：来源于对官方 \`nats-io/nats.js\`（\`@nats-io/nats-core@3.5.0\`，Apache-2.0）与 NATS 官方 Client Protocol（\`protocol: 1\`）的零外部运行时依赖独立重实现，完整对齐公开接口、类型、14 个官方错误类、12 种 \`Status\` 状态事件及内部状态机。
- **核心原理与编写规则**：严格保持与上游一致的逻辑与命名；严禁外部运行时依赖、\`BigInt **\`、裸 \`URL\`/\`AbortController\`/\`queueMicrotask\`/\`globalThis\`、跨 Realm \`instanceof ArrayBuffer\` 及模块顶层 \`new TextEncoder()\`（固定协议常量使用静态 \`Uint8Array\`）；采用字节级增量解析、\`DataBuffer\` 合并与重连缓冲、会话隔离心跳、两阶段 \`drain()\`、独立扇出 \`status()\` 及 \`NKeySigner\`/\`NKeySeedProvider\` 签名注入，无需关闭微信 ES5 转译即可稳定运行。

## 快速开始

\`\`\`ts
import { connect } from '@/uni_modules/${pluginId}/js_sdk/index'
// 或按端显式导入：
// import { connect } from '@/uni_modules/${pluginId}/js_sdk/uni'
// import { connect } from '@/uni_modules/${pluginId}/js_sdk/web'
// import { connect } from '@/uni_modules/${pluginId}/js_sdk/wx'

const nc = await connect({
  servers: 'wss://your-nats-ws-server:8443',
})

const sub = nc.subscribe('demo.hello')
;(async () => {
  for await (const msg of sub) {
    console.log(msg.string())
  }
})()

nc.publish('demo.hello', 'hello nats-uni')
\`\`\`

## 环境与平台边界

- NATS 服务端需启用 \`websocket\` 监听（\`wss://\`，微信小程序需配置 socket 合法域名）。
- WebSocket 传输不支持客户端 \`tls\` 配置；不支持 \`uni-app x\` (UTS)。

## 开源协议与声明

- 本插件基于 **Apache-2.0** 协议开源，详见插件目录下的 \`LICENSE\` 与 \`NOTICE\`。
- \`${pluginId}\` / \`nats-uni\` 是独立的第三方社区开源项目，与 NATS、CNCF 或 The Linux Foundation 无官方隶属或背书关系；NATS 是 The Linux Foundation 的注册商标。

开源仓库：https://github.com/zsh2722/nats-uni
`

fs.writeFileSync(path.join(pluginDir, 'readme.md'), readmeContent, 'utf8')
fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(pluginDir, 'LICENSE'))
fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(pluginDir, 'license.md'))
fs.copyFileSync(path.join(rootDir, 'NOTICE'), path.join(pluginDir, 'NOTICE'))

const uniBundleBytes = fs.statSync(path.join(jsSdkDir, 'uni.js')).size
const uniBundleKb = (uniBundleBytes / 1024).toFixed(1)

function buildUniModuleChangelog(rawChangelog, latestVersion, bundleKb) {
  const lines = rawChangelog.split(/\r?\n/)
  const sections = []
  let current = null

  for (const line of lines) {
    // 跳过底部引用链接行（如 [0.3.0]: https://...）
    if (/^\[[^\]]+\]:\s*https?:\/\//.test(line)) {
      continue
    }

    const headingMatch = line.match(/^##\s+\[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?\s*$/)
    if (headingMatch) {
      if (current) {
        sections.push(current)
      }
      const tag = headingMatch[1].trim()
      const date = headingMatch[2]
      if (/^unreleased$/i.test(tag) || !date) {
        current = null
      } else {
        current = {
          version: tag,
          date,
          bodyLines: [],
        }
      }
      continue
    }

    if (current) {
      current.bodyLines.push(line)
    }
  }

  if (current) {
    sections.push(current)
  }

  if (sections.length === 0) {
    return `## ${latestVersion}\n\n- 单入口产物 \`js_sdk/uni.js\` 约 ${bundleKb} KB，零外部运行时依赖。\n`
  }

  return sections
    .map((sec, idx) => {
      const trimmedBody = sec.bodyLines.join('\n').trim()
      const sizeNote =
        idx === 0 && sec.version === latestVersion
          ? `\n\n- 单入口产物 \`js_sdk/uni.js\` 约 ${bundleKb} KB，零外部运行时依赖。`
          : ''
      return `## ${sec.version}（${sec.date}）\n\n${trimmedBody}${sizeNote}`
    })
    .join('\n\n')
    .concat('\n')
}

const rootChangelog = fs.readFileSync(path.join(rootDir, 'CHANGELOG.md'), 'utf8')
const changelogContent = buildUniModuleChangelog(rootChangelog, rootPkg.version, uniBundleKb)

fs.writeFileSync(path.join(pluginDir, 'changelog.md'), changelogContent, 'utf8')
console.log(`Built DCloud uni_module at ${pluginDir} (js_sdk/uni.js: ${uniBundleKb} KB)`)
