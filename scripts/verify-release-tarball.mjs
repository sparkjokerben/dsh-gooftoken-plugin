#!/usr/bin/env node
/**
 * 发布包冒烟：打包 dsh-gooftoken-plugin，解包后逐项断言必需文件并做 require/import 冒烟。
 * 依赖构建产物 lib/（target test-dist 已声明 dependsOn build）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

execFileSync('node', [join(packageDir, 'scripts', 'pack-release.mjs'), '--skip-build'], {
  cwd: packageDir,
  stdio: 'inherit',
})

const tgz = join(packageDir, 'release', 'dsh-gooftoken-plugin.tgz')
if (!existsSync(tgz)) {
  console.error(`::error::未生成发布包 ${tgz}`)
  process.exit(1)
}

const unpack = join(packageDir, '.release-check')
rmSync(unpack, { recursive: true, force: true })
mkdirSync(unpack, { recursive: true })

try {
  execFileSync('tar', ['-xzf', tgz, '-C', unpack], { stdio: 'inherit' })

  const required = [
    'lib/index.js',
    'lib/client.cjs',
    'lib/client.d.ts',
    'lib/crypto.js',
    'lib/crypto.d.ts',
    'src/crypto/index.ts',
    'LICENSE',
    'assets/icon.svg',
    'assets/icon.png',
  ]
  const missing = required.filter((file) => !existsSync(join(unpack, 'package', file)))
  if (missing.length > 0) {
    for (const file of missing) console.error(`::error::发布包缺少 ${file}`)
    process.exit(1)
  }

  // 从解包目录真实加载：模块解析沿目录向上命中工作区 node_modules。
  const root = join(unpack, 'package')
  const require = createRequire(join(root, 'package.json'))
  const cjs = require(join(root, 'lib/client.cjs'))
  const esm = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  if (typeof esm.apply !== 'function') {
    throw new Error('lib/index.js 未导出 apply')
  }
  if (typeof cjs.apply !== 'function' || typeof cjs.default?.apply !== 'function') {
    throw new Error('lib/client.cjs 未导出可调用的 apply/default.apply')
  }
  console.log('解包产物 require/import 冒烟通过')
} finally {
  rmSync(unpack, { recursive: true, force: true })
}
