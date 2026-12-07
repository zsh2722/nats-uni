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

零外部依赖、严格遵循官方 NATS 协议的跨端 SDK（\`nats-uni\` 的 DCloud \`uni_modules\` 发布包），兼容 H5、uni-app 与微信小程序。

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

开源仓库：https://github.com/zsh2722/nats-uni
`

fs.writeFileSync(path.join(pluginDir, 'readme.md'), readmeContent, 'utf8')

const changelogContent = `## ${rootPkg.version}（2026-12-07）

- 全新零依赖自研 NATS Core 协议实现，产物体积精简至 ~25KB，彻底消除第三方库对小程序沙箱的不兼容依赖。
- 全面支持跨 Realm 二进制帧检测，兼容微信 \`WAServiceMainContext\` 与 \`WASubContext\` 隔离上下文。
- 支持 \`connect\`、\`subscribe\`、\`publish\`、\`request\`、\`headers\`、\`flush\`、\`drain\`、心跳保活与断线重连。
`

fs.writeFileSync(path.join(pluginDir, 'changelog.md'), changelogContent, 'utf8')
console.log(`Built DCloud uni_module at ${pluginDir}`)
