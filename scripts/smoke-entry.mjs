#!/usr/bin/env node
/** Smoke-check the built Host entry and crypto entry. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = join(packageDir, 'lib', 'index.js')
const plugin = await import(pathToFileURL(entry).href)
const source = await readFile(entry, 'utf8')
const problems = []

if (plugin.name !== 'dsh-gooftoken-plugin') problems.push(`unexpected plugin name: ${String(plugin.name)}`)
if (!Array.isArray(plugin.inject) || !plugin.inject.includes('credentials')) problems.push('inject must include "credentials"')
if (typeof plugin.apply !== 'function') problems.push('apply must be exported')
if (plugin.Config === undefined) problems.push('Config must be exported')

const leaked = source.match(/(?:from|import)\s*\(?\s*['"]@deepseek-ai\/dsh-[^'"]+['"]/g)
if (leaked !== null) problems.push(`runtime host-package imports: ${leaked.join(', ')}`)

try {
  await import(pathToFileURL(join(packageDir, 'lib', 'crypto.js')).href)
} catch (error) {
  problems.push(`crypto entry failed: ${error.message}`)
}

if (problems.length > 0) {
  console.error(`dsh-gooftoken-plugin dist entry failed:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('dsh-gooftoken-plugin dist entry OK')
