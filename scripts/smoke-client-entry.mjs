#!/usr/bin/env node
/**
 * 发布产物冒烟：按包导出真实加载 client 入口（require + import），
 * 断言 apply/default 可调用，并注册侧栏面板、共享标记与配对弹层。需先 build。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const requireFromPackage = createRequire(join(packageDir, 'package.json'))
const specifier = '@gooftoken/dsh-gooftoken-plugin/client'
const failures = []

function check(ok, message) {
  if (ok) {
    console.log(`ok - ${message}`)
  } else {
    failures.push(message)
    console.error(`not ok - ${message}`)
  }
}

function assertLoadable(mod, source) {
  check(typeof mod.apply === 'function', `${source}: apply 可调用`)
  check(typeof mod.default?.apply === 'function', `${source}: default.apply 可调用`)
  check(mod.name === 'dsh-gooftoken-plugin-client', `${source}: name 正确`)
}

function fakeContext() {
  const slots = []
  const scope = {
    slots: {
      inject(_name, callback) {
        callback()
      },
      register(options, component) {
        slots.push({ options, component })
      },
    },
    effect(run) {
      run()
    },
  }
  return {
    slots,
    ctx: {
      inject(_deps, callback) {
        callback(scope)
      },
    },
  }
}

function assertApplies(apply, source) {
  const { ctx, slots } = fakeContext()
  apply(ctx)
  check(slots.length === 5, `${source}: 注册侧栏面板、配对弹层与两处远控标记`)
  const entries = slots.map((entry) => entry.options ?? {})
  const main = entries.find((options) => options.name === 'main')
  check(main?.key === 'gooftoken', `${source}: 注册 main 面板 gooftoken`)
  const panelEntry = entries.find((options) => options.name === 'sidebar.panellist')
  check(panelEntry?.id === 'gooftoken', `${source}: 注册侧栏入口 gooftoken`)
  check(typeof panelEntry?.label === 'function', `${source}: 侧栏入口带本地化标签`)
  const slotIds = entries.map((options) => options.id)
  check(slotIds.includes('dsh-gooftoken-plugin-pairing'), `${source}: 注册宿主级配对弹层`)
  check(slotIds.includes('dsh-gooftoken-plugin-shared'), `${source}: 注册会话行尾远控标记`)
  check(slotIds.includes('dsh-gooftoken-plugin-shared-hover'), `${source}: 注册会话悬停卡片远控标记`)
  check(
    slots.every((entry) => typeof entry.component === 'function'),
    `${source}: 插槽组件为函数`,
  )
}

/** React 必须由宿主提供：产物只能外部引用，不得内嵌实现（否则 hooks dispatcher 分裂）。 */
function assertReactExternal() {
  let artifact
  try {
    artifact = readFileSync(join(packageDir, 'lib', 'client.cjs'), 'utf8')
  } catch (error) {
    failures.push(`读取 lib/client.cjs 失败: ${error.message}`)
    return
  }
  check(/require\(['"]react['"]\)/.test(artifact), 'client 产物保留对 react 的外部引用')
  const inlined = [
    'react.development',
    'react.production',
    'REACT_ELEMENT_TYPE',
    '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED',
    'Minified React error',
  ].filter((marker) => artifact.includes(marker))
  check(
    inlined.length === 0,
    `client 产物未内嵌 React 实现${inlined.length > 0 ? `（命中: ${inlined.join(', ')}）` : ''}`,
  )
}

assertReactExternal()

let cjs
try {
  const resolved = requireFromPackage.resolve(specifier)
  check(resolved.endsWith('.cjs'), `require 解析到 .cjs (${resolved})`)
  cjs = requireFromPackage(specifier)
} catch (error) {
  failures.push(`require 加载失败: ${error.message}`)
}

let esm
try {
  const resolved = fileURLToPath(import.meta.resolve(specifier))
  check(resolved.endsWith('.cjs'), `import 解析到 .cjs (${resolved})`)
  esm = await import(specifier)
} catch (error) {
  failures.push(`import 加载失败: ${error.message}`)
}

if (cjs) {
  assertLoadable(cjs, 'require')
  assertApplies(cjs.apply, 'require apply')
  assertApplies(cjs.default.apply, 'require default.apply')
}
if (esm) {
  assertLoadable(esm, 'import')
  assertApplies(esm.apply, 'import apply')
  assertApplies(esm.default.apply, 'import default.apply')
}

if (failures.length > 0) {
  console.error(`\n客户端入口冒烟失败：${failures.length} 项`)
  process.exit(1)
}
console.log('\n客户端入口冒烟通过')
