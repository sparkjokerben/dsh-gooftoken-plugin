/**
 * Three build products:
 * - `lib/index.js`  ESM Host entry
 * - `lib/client.cjs` CJS browser factory (wrapped for `__ModuleLoader__`)
 * - `lib/crypto.js`  neutral ESM entry shared with the miniprogram
 * Type declarations are emitted by `tsc -p tsconfig.build.json`.
 */
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { defineConfig } from 'tsdown'

const execFileAsync = promisify(execFile)
const packageDir = dirname(fileURLToPath(import.meta.url))
const requireFromHere = createRequire(import.meta.url)
const tscBin = requireFromHere.resolve('typescript/bin/tsc')
const libDir = join(packageDir, 'lib')
const manifest = JSON.parse(await fs.readFile(join(packageDir, 'package.json'), 'utf8')) as { name: string }

let cleanPromise: Promise<void> | null = null
let typesPromise: Promise<void> | null = null

function cleanLib(): Promise<void> {
  cleanPromise ??= fs.rm(libDir, { recursive: true, force: true })
  return cleanPromise
}

async function emitTypes(): Promise<void> {
  await execFileAsync(process.execPath, [tscBin, '-p', 'tsconfig.build.json', '--pretty', 'false'], {
    cwd: packageDir,
  })

  // tsc emits src/client/index.d.ts; the package exposes ./client as lib/client.d.ts.
  try {
    const declarations = await fs.readFile(join(libDir, 'client/index.d.ts'), 'utf8')
    const hasDefault = /(^|\n)\s*(export default\b|export\s*\{[^}]*\bdefault\b[^}]*\})/.test(declarations)
    const shim = ["export * from './client/index.js'", hasDefault ? "export { default } from './client/index.js'" : '']
      .filter(Boolean)
      .join('\n')
    await fs.writeFile(join(libDir, 'client.d.ts'), `${shim}\n`, 'utf8')
  } catch {
    // A missing client entry is reported by tsc itself.
  }

  // tsc emits src/crypto/index.d.ts; expose lib/crypto.d.ts for the built crypto entry.
  try {
    await fs.writeFile(join(libDir, 'crypto.d.ts'), "export * from './crypto/index.js'\n", 'utf8')
  } catch {
    // Ignore when the crypto entry is not part of the build.
  }
}

function buildTypes(): Promise<void> {
  typesPromise ??= emitTypes()
  return typesPromise
}

/**
 * dsh concatenates client bundles into one script; wrap the factory so its
 * top-level declarations stay scoped, while keeping a Node-requireable entry
 * for the dist smoke test.
 */
async function wrapClientBundle(): Promise<void> {
  const clientPath = join(libDir, 'client.cjs')
  const source = await fs.readFile(clientPath, 'utf8')
  if (source.includes('__ModuleLoader__')) return
  const wrapped = `(function (factory) {
  if (typeof window !== "undefined" && window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === "function") {
    window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: function (require) { return factory(require) } });
    return;
  }
  var exported = factory(require);
  module.exports = exported;
  module.exports.apply = exported.apply;
  module.exports.inject = exported.inject;
  module.exports.name = exported.name;
  module.exports.default = exported.default;
})(function (require) {
  var module = { exports: {} };
  var exports = module.exports;
${source}
  return module.exports;
});
`
  await fs.writeFile(clientPath, wrapped, 'utf8')
}

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outDir: 'lib',
    clean: false,
    dts: false,
    outExtensions: () => ({ js: '.js' }),
    hooks: { 'build:prepare': cleanLib },
    onSuccess: buildTypes,
  },
  {
    entry: { client: 'src/client/index.ts' },
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outDir: 'lib',
    clean: false,
    dts: false,
    // The host provides React; bundling a second copy breaks hooks.
    deps: { neverBundle: ['react', 'react/jsx-runtime'] },
    outExtensions: () => ({ js: '.cjs' }),
    hooks: { 'build:prepare': cleanLib },
    onSuccess: async () => {
      await wrapClientBundle()
      await buildTypes()
    },
  },
  {
    entry: { crypto: 'src/crypto/index.ts' },
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    outDir: 'lib',
    clean: false,
    dts: false,
    outExtensions: () => ({ js: '.js' }),
    hooks: { 'build:prepare': cleanLib },
    onSuccess: buildTypes,
  },
])
