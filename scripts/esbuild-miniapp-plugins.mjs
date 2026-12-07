import fs from 'node:fs'

const NUID_BIGINT_PATTERN =
  /const MAX_SEQ = BigInt\(base\) \*\* BigInt\(seqLen\);\s*const MAX_HI = Number\(MAX_SEQ \/ \(1n << 32n\)\);\s*const MAX_LO = Number\(MAX_SEQ % \(1n << 32n\)\);/

// 编译期使用 BigInt 精确计算 62 ** 10 的高低 32 位边界，折叠为纯数字常量输出
const NUID_MAX_SEQ = 62n ** 10n
const NUID_MAX_HI = Number(NUID_MAX_SEQ / (1n << 32n))
const NUID_MAX_LO = Number(NUID_MAX_SEQ % (1n << 32n))
const NUID_FOLDED_CONSTANTS = `const MAX_HI = ${NUID_MAX_HI};\nconst MAX_LO = ${NUID_MAX_LO};`

/**
 * 构建期兼容微信小程序默认 ES5 转译与沙箱运行时的 esbuild 插件集合：
 * 1. 将 @nats-io/nuid 顶层 BigInt 幂运算折叠为数学等价数字常量，避免微信开发者工具 Babel 转成 Math.pow(BigInt(...)) 崩溃；
 * 2. 将条件依赖的 Node `crypto` 桥接到标准 globalThis.crypto.getRandomValues，绝不静默降级。
 */
export function createMiniAppEsbuildPlugins() {
  return [
    {
      name: 'nuid-bigint-constant-fold',
      setup(pluginBuild) {
        pluginBuild.onLoad({ filter: /@nats-io[/\\]nuid[/\\].*nuid\.js$/ }, async (args) => {
          const source = await fs.promises.readFile(args.path, 'utf8')
          if (!NUID_BIGINT_PATTERN.test(source)) {
            throw new Error(
              `Expected BigInt constant pattern not found in ${args.path}. Refusing to build silently.`
            )
          }
          return {
            contents: source.replace(NUID_BIGINT_PATTERN, NUID_FOLDED_CONSTANTS),
            loader: 'js',
          }
        })
      },
    },
    {
      name: 'miniapp-node-crypto-bridge',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^crypto$/ }, () => ({
          path: 'crypto',
          namespace: 'miniapp-crypto-bridge',
        }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'miniapp-crypto-bridge' }, () => ({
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
  ]
}
