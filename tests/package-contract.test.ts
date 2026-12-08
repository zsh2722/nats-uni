import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SDK_VERSION } from '../src/core/version'

interface ExportCondition {
  import: {
    types: string
    default: string
  }
  require: {
    types: string
    default: string
  }
}

interface RootPackageJson {
  name: string
  version: string
  license: string
  sideEffects: boolean
  engines?: {
    node?: string
  }
  publishConfig?: {
    access?: string
  }
  files: string[]
  dependencies: Record<string, string>
  exports: Record<string, ExportCondition | string>
}

interface UniModulePackageJson {
  id: string
  version: string
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const uniModuleDir = path.join(rootDir, 'uni_modules', 'zsh-nats-uni')

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
}

describe('开源 SDK 包规范与元数据一致性', () => {
  const rootPkg = readJson<RootPackageJson>(path.join(rootDir, 'package.json'))

  it('package.json 与 SDK_VERSION、零依赖及发布元信息保持一致', () => {
    expect(rootPkg.name).toBe('nats-uni')
    expect(rootPkg.version).toBe(SDK_VERSION)
    expect(rootPkg.license).toBe('Apache-2.0')
    expect(rootPkg.sideEffects).toBe(false)
    expect(rootPkg.dependencies).toEqual({})
    expect(rootPkg.engines?.node).toBeDefined()
    expect(rootPkg.publishConfig?.access).toBe('public')
  })

  it('exports 为四个入口分别提供 ESM(.d.ts) 与 CJS(.d.cts) 类型映射且对应产物均存在', () => {
    const entries = ['.', './web', './uni', './wx'] as const

    for (const entry of entries) {
      const target = rootPkg.exports[entry]
      expect(target, `缺少 exports["${entry}"]`).toBeDefined()
      expect(typeof target).toBe('object')

      const cond = target as ExportCondition
      expect(cond.import.types.endsWith('.d.ts')).toBe(true)
      expect(cond.import.default.endsWith('.mjs')).toBe(true)
      expect(cond.require.types.endsWith('.d.cts')).toBe(true)
      expect(cond.require.default.endsWith('.cjs')).toBe(true)

      for (const relPath of [
        cond.import.types,
        cond.import.default,
        cond.require.types,
        cond.require.default,
      ]) {
        const absPath = path.join(rootDir, relPath)
        expect(fs.existsSync(absPath), `产物文件不存在: ${relPath}`).toBe(true)
      }
    }

    expect(rootPkg.exports['./package.json']).toBe('./package.json')
  })

  it('files 白名单排除 dist/*.zip 并包含核心法律与开源文档', () => {
    expect(rootPkg.files).toContain('dist')
    expect(rootPkg.files).toContain('!dist/*.zip')
    expect(rootPkg.files).toContain('CHANGELOG.md')
    expect(rootPkg.files).toContain('LICENSE')
    expect(rootPkg.files).toContain('NOTICE')
    expect(rootPkg.files).toContain('README.md')
    expect(rootPkg.files).toContain('README.zh-CN.md')
  })

  it('根目录包含完整开源合规与社区协作文件', () => {
    const requiredFiles = [
      'LICENSE',
      'NOTICE',
      'README.md',
      'README.zh-CN.md',
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CODE_OF_CONDUCT.md',
      '.github/ISSUE_TEMPLATE/bug_report.yml',
      '.github/ISSUE_TEMPLATE/feature_request.yml',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/PULL_REQUEST_TEMPLATE.md',
      '.github/workflows/ci.yml',
      '.github/workflows/release.yml',
    ]

    for (const relPath of requiredFiles) {
      expect(fs.existsSync(path.join(rootDir, relPath)), `缺少开源配套文件: ${relPath}`).toBe(true)
    }
  })

  it('DCloud uni_modules 插件目录与根版本号、协议文件及历史更新日志同步', () => {
    const uniPkg = readJson<UniModulePackageJson>(path.join(uniModuleDir, 'package.json'))
    expect(uniPkg.id).toBe('zsh-nats-uni')
    expect(uniPkg.version).toBe(rootPkg.version)

    for (const name of ['LICENSE', 'license.md', 'NOTICE', 'readme.md', 'changelog.md']) {
      expect(fs.existsSync(path.join(uniModuleDir, name)), `uni_modules 缺少文件: ${name}`).toBe(true)
    }

    const uniChangelog = fs.readFileSync(path.join(uniModuleDir, 'changelog.md'), 'utf8')
    expect(uniChangelog).toContain(`## ${rootPkg.version}`)
    expect(uniChangelog).toContain('## 0.2.0')
  })
})
