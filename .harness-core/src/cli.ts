/** Generic CLI shared by terminal-based harness plugins. */
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'

import { GoofTokenError, messageOf } from './errors.js'
import {
  compactStatusLine,
  formatLoginChallenge,
  formatModelCatalog,
  formatSearchResults,
  formatStatus,
  formatUsage,
} from './format.js'
import { defaultModelSelection } from './models.js'
import { GoofTokenService, type GoofTokenServiceOptions } from './service.js'
import type { HarnessAdapter, HarnessSetupResult } from './types.js'

export interface CliStreams {
  out(text: string): void
  err(text: string): void
}

const defaultStreams: CliStreams = {
  out: text => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
  err: text => process.stderr.write(text.endsWith('\n') ? text : `${text}\n`),
}

export interface RunCliOptions {
  streams?: Partial<CliStreams>
  service?: GoofTokenService
  serviceOptions?: Partial<GoofTokenServiceOptions>
}

interface Flags {
  [key: string]: string | boolean
}

function parseArgs(argv: readonly string[]): { command: string; args: string[]; flags: Flags } {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help'
  const args: string[] = []
  const flags: Flags = {}
  for (let index = command === 'help' && argv[0]?.startsWith('-') ? 0 : 1; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith('--')) {
      args.push(token)
      continue
    }
    const [rawKey, rawValue] = token.slice(2).split('=', 2)
    if (rawValue !== undefined) {
      flags[rawKey] = rawValue
      continue
    }
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('-')) {
      flags[rawKey] = next
      index += 1
    } else {
      flags[rawKey] = true
    }
  }
  return { command, args, flags }
}

function boolFlag(flags: Flags, name: string, fallback = false): boolean {
  const value = flags[name]
  if (value === undefined) return fallback
  if (value === true) return true
  if (value === false) return false
  return value !== '0' && value !== 'false' && value !== 'no'
}

function stringFlag(flags: Flags, name: string): string | undefined {
  const value = flags[name]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function listFlag(flags: Flags, ...names: string[]): string[] {
  for (const name of names) {
    const value = stringFlag(flags, name)
    if (value) return value.split(',').map(item => item.trim()).filter(Boolean)
  }
  return []
}

export function openBrowser(url: string): void {
  const platform = process.platform
  // Never route a URL through `cmd /c start`: a query string containing `&` is a shell separator.
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'rundll32' : 'xdg-open'
  const args = platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // Headless environments ignore browser launch; the URL is printed anyway.
  }
}

/** Read a secret from stdin so it never appears in argv or shell history. */
export async function readSecretFromStdin(prompt = 'API Key: '): Promise<string> {
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const value = await rl.question(prompt)
    return value.trim()
  } finally {
    rl.close()
  }
}

export async function readSecretFromFile(path: string): Promise<string> {
  const text = await readFile(path, 'utf8')
  return text.trim()
}

function helpText(adapter: HarnessAdapter): string {
  return [
    `${adapter.name} GoofToken 集成`,
    '',
    '用法：gooftoken-<harness> <command> [options]',
    '',
    '命令：',
    '  login [--no-browser] [--manual-key | --manual-key-file <path>] [--gateway <url>]',
    '  logout',
    '  status [--json]',
    '  usage [--json] [--force]',
    '  models [--json] [--selected-only]',
    '  search <query> [--limit 5] [--json]',
    '  setup [--models id1,id2] [--default id] [--search|--no-search] [--json]',
    '  teardown',
    '  token                 输出当前 API Key（供宿主 auth helper 调用）',
    '  statusline            单行额度摘要（状态栏/statusLine 用）',
    '  mcp                   启动 MCP stdio 服务',
    '  help',
    '',
    '全局选项：',
    '  --state <path>        覆盖状态文件路径',
    '  --issuer <url>        覆盖 OIDC issuer',
    '  --gateway <url>       覆盖网关地址',
    '  --client-id <id>      覆盖 OIDC client_id',
  ].join('\n')
}

function makeService(adapter: HarnessAdapter, flags: Flags, options: RunCliOptions): GoofTokenService {
  if (options.service) return options.service
  return new GoofTokenService({
    harness: adapter.id,
    statePath: stringFlag(flags, 'state') ?? adapter.statePath,
    config: {
      issuerUrl: stringFlag(flags, 'issuer'),
      gatewayUrl: stringFlag(flags, 'gateway'),
      clientId: stringFlag(flags, 'client-id'),
    },
    ...options.serviceOptions,
  })
}

function printSetupResult(result: HarnessSetupResult, streams: CliStreams): void {
  streams.out(result.message)
  for (const note of result.notes ?? []) streams.err(`注意：${note}`)
}

async function runLogin(service: GoofTokenService, adapter: HarnessAdapter, flags: Flags, streams: CliStreams): Promise<void> {
  if (flags['manual-key'] !== undefined || flags['manual-key-file'] !== undefined) {
    const inline = flags['manual-key']
    if (typeof inline === 'string') {
      throw new GoofTokenError('SETUP_INVALID', '不要把 API Key 放在命令行参数中；请用 `login --manual-key` 从 stdin 输入，或 `--manual-key-file <path>`。')
    }
    const keyFile = stringFlag(flags, 'manual-key-file')
    const manualKey = keyFile ? await readSecretFromFile(keyFile) : await readSecretFromStdin('GoofToken API Key（不会写入 shell 历史）: ')
    if (!manualKey) throw new GoofTokenError('SETUP_INVALID', '没有读到 API Key。')
    const credentials = await service.setManualCredential(manualKey, stringFlag(flags, 'gateway'))
    streams.out(`已保存手动 API Key（网关 ${credentials.gatewayBaseUrl}）。`)
    const catalog = await service.models({ force: true })
    streams.out(`模型目录：${catalog.length} 个可调用 ID。`)
    return
  }

  const state = await service.getState()
  if (state.grant && state.grant.expiresAt > Date.now()) {
    streams.out('GoofToken 已登录。')
  } else {
    const challenge = await service.beginLogin()
    for (const line of formatLoginChallenge(challenge)) streams.out(line)
    if (!boolFlag(flags, 'no-browser')) openBrowser(challenge.authorizationUrl)
    await service.waitForLogin({
      onChallenge: () => undefined,
    })
    streams.out('GoofToken 登录成功。')
  }
  const credentials = await service.ensureCredentials()
  streams.out(`已获取 AI API Key（${credentials.source === 'auto' ? '自动签发' : '手动'}）。`)
  const status = await service.status()
  for (const line of formatStatus(status)) streams.out(line)
  streams.out(`下一步：运行 setup 写入 ${adapter.name} 配置。`)
}

async function runSetup(service: GoofTokenService, adapter: HarnessAdapter, flags: Flags, streams: CliStreams): Promise<void> {
  const ids = listFlag(flags, 'models', 'ids')
  const preferred = stringFlag(flags, 'default') ?? ''
  const searchOnly = boolFlag(flags, 'search-only', false)
  const search = boolFlag(flags, 'search', !boolFlag(flags, 'no-search', false))
  const snapshot = await service.setupSnapshot(searchOnly ? [] : ids, preferred)
  if (searchOnly) {
    snapshot.selection = { ids: [], defaultModel: '', fallback: true }
  }
  const setupInput = {
    credentials: snapshot.credentials,
    models: snapshot.catalog,
    selectedIds: snapshot.selection.ids,
    defaultModel: snapshot.selection.defaultModel || defaultModelSelection(snapshot.catalog, preferred).defaultModel,
    search,
    statePath: service.statePath,
  }
  const flagsJson = boolFlag(flags, 'json')
  const result = await adapter.setup(setupInput)
  if (!flagsJson) {
    printSetupResult(result, streams)
    for (const line of adapter.nextSteps?.(setupInput) ?? []) streams.out(line)
  }
  if (flagsJson) {
    streams.out(JSON.stringify({
      harness: adapter.id,
      models: setupInput.selectedIds,
      defaultModel: setupInput.defaultModel,
      search,
      gatewayBaseUrl: setupInput.credentials.gatewayBaseUrl,
      message: result.message,
      notes: result.notes ?? [],
    }, null, 2))
  }
}

async function runStatusline(service: GoofTokenService, streams: CliStreams): Promise<void> {
  try {
    const status = await service.status()
    if (!status.loggedIn) {
      streams.out('GoofToken 未登录')
      return
    }
    let usage
    try {
      usage = await service.usage()
    } catch {
      usage = undefined
    }
    streams.out(compactStatusLine(usage, status.account))
  } catch {
    streams.out('GoofToken')
  }
}

export async function runHarnessCli(
  adapter: HarnessAdapter,
  argv: readonly string[] = process.argv.slice(2),
  options: RunCliOptions = {},
): Promise<number> {
  const streams: CliStreams = { ...defaultStreams, ...options.streams }
  const { command, args, flags } = parseArgs(argv)
  if (command === 'version' || command === '--version' || command === '-v' || boolFlag(flags, 'version')) {
    streams.out('0.1.0')
    return 0
  }
  if (command === 'help' || boolFlag(flags, 'help') || command === '--help' || command === '-h') {
    streams.out(helpText(adapter))
    return 0
  }

  const service = makeService(adapter, flags, options)
  try {
    switch (command) {
      case 'login':
        await runLogin(service, adapter, flags, streams)
        return 0
      case 'logout':
        await service.logout()
        streams.out('已退出 GoofToken 并清理本机凭据。')
        return 0
      case 'status': {
        const status = await service.status()
        if (boolFlag(flags, 'json')) {
          streams.out(JSON.stringify(status, null, 2))
        } else {
          for (const line of formatStatus(status)) streams.out(line)
        }
        return 0
      }
      case 'usage': {
        const usage = await service.usage({ force: boolFlag(flags, 'force') })
        if (boolFlag(flags, 'json')) streams.out(JSON.stringify(usage, null, 2))
        else for (const line of formatUsage(usage)) streams.out(line)
        return 0
      }
      case 'models': {
        const [catalog, state] = await Promise.all([service.models({ force: boolFlag(flags, 'force') }), service.getState()])
        const selection = state.selection
        const filtered = boolFlag(flags, 'selected-only') && selection
          ? catalog.filter(model => selection.ids.includes(model.id))
          : catalog
        if (boolFlag(flags, 'json')) {
          streams.out(JSON.stringify({ models: filtered, selection: selection ?? null }, null, 2))
        } else {
          for (const line of formatModelCatalog(filtered, selection)) streams.out(line)
        }
        return 0
      }
      case 'search': {
        const query = args.join(' ').trim()
        if (!query) throw new GoofTokenError('SETUP_INVALID', '用法：search <关键词>')
        const response = await service.search(query, Number(stringFlag(flags, 'limit') ?? 5))
        if (boolFlag(flags, 'json')) streams.out(JSON.stringify(response, null, 2))
        else streams.out(formatSearchResults(response))
        return 0
      }
      case 'setup':
        await runSetup(service, adapter, flags, streams)
        return 0
      case 'teardown': {
        const result = await adapter.teardown?.()
        if (result) printSetupResult(result, streams)
        else streams.out(`${adapter.name} 没有需要清理的配置。`)
        return 0
      }
      case 'token': {
        const credentials = await service.ensureCredentials()
        streams.out(credentials.key)
        return 0
      }
      case 'statusline':
        await runStatusline(service, streams)
        return 0
      case 'mcp': {
        const { runMcpServer } = await import('./mcp.js')
        await runMcpServer({ service, name: `gooftoken-${adapter.id}`, version: '0.1.0' })
        return 0
      }
      default:
        streams.err(`未知命令：${command}`)
        streams.err(helpText(adapter))
        return 2
    }
  } catch (error) {
    const text = error instanceof GoofTokenError ? error.message : messageOf(error)
    streams.err(`错误：${text}`)
    if (process.env.GOOFTOKEN_DEBUG === '1' && error instanceof Error && error.stack) {
      streams.err(error.stack)
    }
    return 1
  }
}
