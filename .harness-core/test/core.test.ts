import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { fetchGatewayUsage } from '../src/usage.js'
import { HARNESS_CLIENT_IDS, clientIdForHarness } from '../src/constants.js'
import { resolveConfig } from '../src/config.js'
import { formatStatus } from '../src/format.js'
import { fetchGatewayModels, defaultModelSelection, modelInput, modelProtocol, modelReasoningEfforts, selectionFromIds, groupModels } from '../src/models.js'
import { searchWeb } from '../src/search.js'
import { provisionAccount } from '../src/provision.js'
import { createFileStore, createMemoryStore } from '../src/state.js'
import { createFakeFetch } from './helpers.js'

const cleanup: string[] = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('gateway parsers', () => {
  it('parses usage windows and balances', async () => {
    const fake = createFakeFetch({})
    const usage = await fetchGatewayUsage('https://gateway.test', 'sk-test', { fetch: fake.fetch })
    expect(usage.tier?.tierName).toBe('Pro')
    expect(usage.tier?.weeklyUsedCny).toBe(42)
    expect(usage.availableBalance).toBe(12)
    expect(usage.todayCostCny).toBe(1.5)
  })

  it('keeps the tier snapshot when billing falls back to the wallet', async () => {
    const fake = createFakeFetch({
      usage: {
        mode: 'unrestricted',
        isValid: true,
        unit: 'CNY',
        planName: '钱包余额',
        remaining: 12,
        balance: 12,
        reward_balance: 0,
        available_balance: 12,
        tier: {
          tier_code: 'pro',
          tier_name: 'Pro',
          monthly_enabled: true,
          quota_monthly_cny: 100,
          monthly_used_cny: 100,
          quota_total_cny: 100,
          quota_used_cny: 100,
          quota_remaining_cny: 0,
        },
      },
    })
    const usage = await fetchGatewayUsage('https://gateway.test', 'sk-test', { fetch: fake.fetch })
    expect(usage.mode).toBe('unrestricted')
    expect(usage.tier?.monthlyUsedCny).toBe(100)
    expect(usage.tier?.quotaMonthlyCny).toBe(100)
    expect(usage.availableBalance).toBe(12)
  })

  it('parses models, groups grades and derives protocol', async () => {
    const fake = createFakeFetch({})
    const models = await fetchGatewayModels('https://gateway.test', 'sk-test', { fetch: fake.fetch })
    expect(models).toHaveLength(3)
    expect(models[2]?.contextWindow).toBeUndefined()
    const groups = groupModels(models)
    expect(groups[0]?.grades).toEqual([1, 2])
    expect(defaultModelSelection(models).defaultModel).toBe('deepseek-v4.1-pro-standard')
    expect(selectionFromIds(models, ['deepseek-v4.1-pro-lite'])?.ids).toEqual(['deepseek-v4.1-pro-lite'])
    expect(selectionFromIds(models, ['missing'])).toBeNull()
    expect(modelProtocol({ baseModel: 'claude-sonnet-5' })).toBe('anthropic-messages')
    expect(modelProtocol({ baseModel: 'unknown-model' })).toBe('openai-completions')
    expect(modelReasoningEfforts({ baseModel: 'gpt-5.4' })).toMatchObject({ off: null, minimal: 'minimal' })
    expect(modelInput({ modalities: { input: ['image'] } })).toEqual(['image'])
  })

  it('parses gt-search native web_search blocks', async () => {
    const fake = createFakeFetch({})
    const response = await searchWeb('https://gateway.test', 'sk-test', 'go 1.23', { fetch: fake.fetch })
    expect(response.results).toEqual([{ title: 'Go 1.23', url: 'https://go.dev/blog/go1.23', snippet: 'release notes', pageAge: '2026-01-02' }])
    const request = fake.requests[0]!
    expect(request.url).toBe('https://gateway.test/v1/messages')
    expect(request.headers.get('authorization')).toBe('Bearer sk-test')
    expect(JSON.parse(request.body)).toMatchObject({
      model: 'gt-search',
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
    })
  })

  it('reports malformed provisioning responses explicitly', async () => {
    const fake = createFakeFetch({ provision: { code: 0, data: {} } })
    await expect(provisionAccount({
      issuer: 'https://www.gooftoken.cloud', clientId: 'dsh-gooftoken-plugin', accessToken: 'at-1', refreshToken: 'rt-1', expiresAt: Date.now() + 1000,
    }, { fetch: fake.fetch })).rejects.toMatchObject({ code: 'PROVISION_MALFORMED' })
  })

  it('tags gateway usage failures with the HTTP status', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 401 })) as typeof fetch
    await expect(fetchGatewayUsage('https://gateway.test', 'sk-test', { fetch: fetchImpl })).rejects.toMatchObject({
      name: 'GatewayUsageError',
      status: 401,
    })
  })

  it('provisions account and key', async () => {
    const fake = createFakeFetch({})
    const result = await provisionAccount({
      issuer: 'https://www.gooftoken.cloud', clientId: 'dsh-gooftoken-plugin', accessToken: 'at-1', refreshToken: 'rt-1', expiresAt: Date.now() + 1000,
    }, { fetch: fake.fetch })
    expect(result.apiKey.value).toBe('sk-test')
    expect(result.gatewayBaseUrl).toBe('https://gateway.test')
    expect(result.account.tierName).toBe('Pro')
  })
})

describe('status formatting', () => {
  it('prints the Key line once for provisioned and manual credentials', () => {
    const provisioned = formatStatus({
      harness: 'opencode',
      loggedIn: true,
      loginPending: false,
      loginExpiresAt: 0,
      account: { email: 'user@example.com', keyName: 'opencode-gooftoken-plugin', keySource: 'auto' },
      credential: { source: 'auto', keyName: 'opencode-gooftoken-plugin', gatewayBaseUrl: 'https://gateway.test' },
    })
    expect(provisioned.filter(line => line.startsWith('Key：'))).toEqual(['Key：opencode-gooftoken-plugin（自动签发）'])

    const manual = formatStatus({
      harness: 'cursor',
      loggedIn: false,
      loginPending: false,
      loginExpiresAt: 0,
      account: {},
      credential: { source: 'manual', gatewayBaseUrl: 'https://gateway.test' },
    })
    expect(manual.filter(line => line.startsWith('Key：'))).toEqual(['Key：已保存（手动）'])
  })
})

describe('state store', () => {
  it('round-trips state with 0600 permissions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gooftoken-core-'))
    cleanup.push(dir)
    const path = join(dir, 'nested', 'state.json')
    const store = createFileStore(path)
    await store.write({
      version: 1,
      credential: { source: 'auto', value: 'sk-secret', gatewayBaseUrl: 'https://gateway.test', configuredAt: 1 },
    })
    expect((await store.read()).credential?.value).toBe('sk-secret')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const raw = await readFile(path, 'utf8')
    expect(raw).toContain('sk-secret')
    await store.clear()
    expect(await store.read()).toEqual({ version: 1 })
  })

  it('rejects corrupt state instead of silently overwriting', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gooftoken-core-'))
    cleanup.push(dir)
    const path = join(dir, 'state.json')
    const store = createFileStore(path)
    await store.write({ version: 1 })
    await import('node:fs/promises').then(fs => fs.writeFile(path, '{bad json', 'utf8'))
    await expect(store.read()).rejects.toMatchObject({ code: 'STATE_CORRUPT' })
  })

  it('does not chmod an existing parent directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gooftoken-core-'))
    cleanup.push(dir)
    await chmod(dir, 0o755)
    const path = join(dir, 'state.json')
    await createFileStore(path).write({ version: 1 })
    expect((await stat(dir)).mode & 0o777).toBe(0o755)
  })

  it('supports memory state for tests and embeds', async () => {
    const store = createMemoryStore({ version: 1, selection: { ids: ['a'], defaultModel: 'a' } })
    expect((await store.read()).selection?.defaultModel).toBe('a')
    await store.clear()
    expect(await store.read()).toEqual({ version: 1 })
  })
})

describe('harness client ids', () => {
  const expected: Record<string, string> = {
    dsh: 'dsh-gooftoken-plugin',
    opencode: 'opencode-gooftoken-plugin',
    hermes: 'hermes-gooftoken-plugin',
    openclaw: 'openclaw-gooftoken-plugin',
    'openclaw-gooftoken-plugin': 'openclaw-gooftoken-plugin',
    'vscode-copilot': 'vscode-copilot-gooftoken-plugin',
    cursor: 'cursor-gooftoken-plugin',
  }

  it('resolves official harness clients and falls back for unknown ids', () => {
    for (const [harness, clientId] of Object.entries(expected)) {
      expect(HARNESS_CLIENT_IDS[harness as keyof typeof HARNESS_CLIENT_IDS]).toBe(clientId)
      expect(clientIdForHarness(harness)).toBe(clientId)
    }
    expect(clientIdForHarness('custom')).toBe('custom-gooftoken-plugin')
  })

  it('keeps explicit clientId above env and harness defaults', () => {
    const previous = process.env.GOOFTOKEN_CLIENT_ID
    delete process.env.GOOFTOKEN_CLIENT_ID
    try {
      expect(resolveConfig().clientId).toBe('dsh-gooftoken-plugin')
      for (const [harness, clientId] of Object.entries(expected)) {
        expect(resolveConfig({ harness }).clientId).toBe(clientId)
      }
      expect(resolveConfig({ harness: 'opencode', clientId: 'explicit' }).clientId).toBe('explicit')
      process.env.GOOFTOKEN_CLIENT_ID = 'from-env'
      expect(resolveConfig({ harness: 'opencode' }).clientId).toBe('from-env')
      expect(resolveConfig({ harness: 'opencode', clientId: 'explicit' }).clientId).toBe('explicit')
    } finally {
      if (previous === undefined) delete process.env.GOOFTOKEN_CLIENT_ID
      else process.env.GOOFTOKEN_CLIENT_ID = previous
    }
  })
})
