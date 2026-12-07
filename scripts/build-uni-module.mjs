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

// 将核心依赖内联进独立 JS SDK 产物，确保 DCloud HBuilderX 插件开箱即用无需单独 npm install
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
  target: 'es2022',
  platform: 'browser',
  mainFields: ['module', 'main'],
  noExternal: [/.*/],
  esbuildPlugins: [
    {
      name: 'uni-module-node-crypto-bridge',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^crypto$/ }, () => ({
          path: 'crypto',
          namespace: 'uni-crypto-bridge',
        }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'uni-crypto-bridge' }, () => ({
          contents: `export function randomBytes(n) {
            if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
              throw new Error('crypto.getRandomValues is unavailable in this runtime.');
            }
            const buf = new Uint8Array(n);
            globalThis.crypto.getRandomValues(buf);
            return buf;
          }
          export default { randomBytes };`,
          loader: 'js',
        }))
      },
    },
  ],
  outExtension() {
    return { js: '.js' }
  },
})

const uniModulePkg = {
  id: pluginId,
  displayName: 'nats-uni (标准 NATS 跨端 SDK)',
  version: rootPkg.version,
  description:
    '基于官方 @nats-io/nats-core 构建的标准 NATS 客户端，兼容 H5、uni-app 与微信小程序。',
  keywords: ['nats', 'nats-uni', 'websocket', 'uni-app', '微信小程序', 'h5'],
  repository: rootPkg.repository.url,
  engines: {
    HBuilderX: '^4.0.0',
  },
  dcloudext: {
    type: 'component-vue',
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
          vue2: 'u',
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

基于官方 \`@nats-io/nats-core\` 构建的标准 NATS 跨端 SDK（\`nats-uni\` 的 DCloud \`uni_modules\` 发布包），兼容 H5、uni-app 与微信小程序。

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

## 环境要求

- NATS 服务端需启用 \`websocket\` 监听（\`wss://\`，微信小程序需配置 socket 合法域名）。
- 微信小程序基础库建议 \`>= 3.0.0\`（原生提供 \`TextEncoder\`、\`TextDecoder\`、\`URL\`）。

更多文档与开源仓库：https://github.com/zsh2722/nats-uni
`

fs.writeFileSync(path.join(pluginDir, 'readme.md'), readmeContent, 'utf8')

const changelogContent = `## ${rootPkg.version}（2026-12-07）

- 首次发布：基于 \`@nats-io/nats-core\` v3 实现标准 \`SocketAdapterTransport\`。
- 支持 H5（\`web\`）、uni-app（\`uni\`）、微信小程序（\`wx\`）与自动路由入口。
- 微信小程序接入 \`wx.getRandomValues\` 安全熵池以兼容 W3C \`crypto.getRandomValues\`。
`

fs.writeFileSync(path.join(pluginDir, 'changelog.md'), changelogContent, 'utf8')
console.log(`Built DCloud uni_module at ${pluginDir}`)
