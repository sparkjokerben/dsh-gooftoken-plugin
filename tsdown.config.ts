/**
 * Three build products:
 * - `lib/index.js`  ESM Host entry
 * - `lib/client.cjs` CJS browser factory (wrapped for `__ModuleLoader__`)
 * - `lib/crypto.js`  neutral ESM entry shared with the miniprogram
 * Declarations are bundled by tsdown so the published package stays self-contained.
 */
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'tsdown'

const packageDir = dirname(fileURLToPath(import.meta.url))
const libDir = join(packageDir, 'lib')
const manifest = JSON.parse(await fs.readFile(join(packageDir, 'package.json'), 'utf8')) as { name: string }

let cleanPromise: Promise<void> | null = null

function cleanLib(): Promise<void> {
  cleanPromise ??= fs.rm(libDir, { recursive: true, force: true })
  return cleanPromise
}

async function stripCoreModuleComments(file: string): Promise<void> {
  const source = await fs.readFile(file, 'utf8')
  const stripped = source.replace(/^\/\/ \.\.\/gooftoken-harness-core\/.*\r?\n/gm, '')
  if (stripped !== source) await fs.writeFile(file, stripped, 'utf8')
}

/**
 * dsh concatenates client bundles into one script; wrap the factory so its
 * top-level declarations stay scoped, while keeping a Node-requireable entry
 * for the dist smoke test.
 */
async function finalizeClient(): Promise<void> {
  await wrapClientBundle()
  await stripCoreModuleComments(join(libDir, 'client.cjs'))
  // CJS dts output uses .d.cts; the package exposes lib/client.d.ts.
  try {
    await fs.rename(join(libDir, 'client.d.cts'), join(libDir, 'client.d.ts'))
  } catch {
    // Missing declaration output is reported by tsdown itself.
  }
}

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
    dts: true,
    outputOptions: { comments: false },
    outExtensions: () => ({ js: '.js' }),
    hooks: { 'build:prepare': cleanLib },
    onSuccess: () => stripCoreModuleComments(join(libDir, 'index.js')),
  },
  {
    entry: { client: 'src/client/index.ts' },
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outDir: 'lib',
    clean: false,
    dts: true,
    outputOptions: { comments: false },
    // The host provides React; bundling a second copy breaks hooks.
    deps: { neverBundle: ['react', 'react/jsx-runtime'] },
    outExtensions: () => ({ js: '.cjs' }),
    hooks: { 'build:prepare': cleanLib },
    onSuccess: finalizeClient,
  },
  {
    entry: { crypto: 'src/crypto/index.ts' },
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    outDir: 'lib',
    clean: false,
    dts: true,
    outputOptions: { comments: false },
    outExtensions: () => ({ js: '.js' }),
    hooks: { 'build:prepare': cleanLib },
  },
])
