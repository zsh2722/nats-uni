import { defineConfig } from 'tsup'
import { createMiniAppEsbuildPlugins } from './scripts/esbuild-miniapp-plugins.mjs'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    web: 'src/web.ts',
    uni: 'src/uni.ts',
    wx: 'src/wx.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: true,
  target: 'es2022',
  platform: 'browser',
  // 内联打包核心协议依赖并折叠微信小程序 Babel ES5 不兼容的 BigInt 幂运算常量，确保零配置开箱即用
  noExternal: ['@nats-io/nats-core', '@nats-io/nuid', '@nats-io/nkeys', 'tweetnacl'],
  esbuildPlugins: createMiniAppEsbuildPlugins(),
  esbuildOptions(options) {
    options.mainFields = ['module', 'main']
  },
  outExtension({ format }) {
    return {
      js: format === 'esm' ? '.mjs' : '.cjs',
    }
  },
})
