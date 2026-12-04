import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

import type { AccountRecord, CredentialStore, PersistedState } from './credentials'
import type { GatewayModel } from './models'
import { applySetup, defaultModelSelection, modelInput, modelReasoningEfforts, selectionFromIds, SetupError } from './setup'
import { TEST_CONFIG } from './test-config'

const LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }

const MODELS: GatewayModel[] = [
  { id: 'deepseek-v4-pro-lite', baseModel: 'deepseek-v4-pro', grade: 1, gradeSuffix: '-lite', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  {
    id: 'deepseek-v4-pro-standard', baseModel: 'deepseek-v4-pro', grade: 2, gradeSuffix: '-standard',
    displayName: 'DeepSeek V4 Pro', vendor: 'deepseek',
    capabilities: { supports_reasoning: true, supports_vision: false, reasoning_effort_levels: ['low', 'high'] },
  },
  { id: 'deepseek-v4-pro-max', baseModel: 'deepseek-v4-pro', grade: 4, gradeSuffix: '-max', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  {
    id: 'claude-sonnet-standard', baseModel: 'claude-sonnet', grade: 2, gradeSuffix: '-standard',
    displayName: 'Claude Sonnet', vendor: 'anthropic',
    capabilities: { supports_reasoning: true },
    modalities: { input: ['text', 'image'] },
  },
]

function ctxWith(services: Record<string, unknown>): Context {
  return {
    get: (name: string) => services[name],
  } as unknown as Context
}

function storeWith(): CredentialStore & { saved?: AccountRecord } {
  const state: PersistedState = { pins: {} }
  const store = {
    saved: undefined as AccountRecord | undefined,
    async load() {
      return structuredClone(state)
    },
    async saveGrant() {},
    async saveIdentity() {},
    async saveNodeName() {},
    async setPin() {},
    async clearPin() {},
    async saveAccount(account: AccountRecord) {
      store.saved = structuredClone(account)
    },
    async clearAccount() {},
    async clear() {},
  }
  return store
}

describe('model capabilities', () => {
  it('maps vision and reasoning capabilities into DSH model fields', () => {
    expect(modelInput({ capabilities: { supports_vision: true } })).toEqual(['text', 'image'])
    expect(modelInput({ capabilities: { supports_vision: false } })).toEqual(['text'])
    expect(modelInput({ modalities: { input: ['text', 'image'] } })).toEqual(['text', 'image'])
    expect(modelInput({})).toBeUndefined()

    expect(modelReasoningEfforts({ capabilities: { supports_reasoning: false } })).toBe(false)
    expect(modelReasoningEfforts({ capabilities: { reasoning_effort_levels: ['low', 'high'] } })).toEqual({
      off: null, low: 'low', high: 'high',
    })
    expect(modelReasoningEfforts({ capabilities: { reasoning_effort_levels_supported: true } })).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh',
    })
  })
})

describe('model selection', () => {
  it('picks the standard grade for every base model by default', () => {
    const selection = defaultModelSelection(MODELS, TEST_CONFIG)
    expect(selection.ids.sort()).toEqual(['claude-sonnet-standard', 'deepseek-v4-pro-standard'])
    expect(selection.defaultModel).toBe('deepseek-v4-pro-standard')
    expect(selection.searchModel).toBe('deepseek-v4-pro-standard')
    expect(selection.fallback).toBe(true)
  })

  it('maps explicit ids and derives the default model', () => {
    const selection = selectionFromIds(MODELS, ['claude-sonnet-standard', 'deepseek-v4-pro-max'], TEST_CONFIG)
    expect(selection?.ids).toEqual(['deepseek-v4-pro-max', 'claude-sonnet-standard'])
    expect(selection?.defaultModel).toBe('deepseek-v4-pro-max')
    expect(selection?.fallback).toBe(false)
  })

  it('rejects unknown and empty id sets', () => {
    expect(selectionFromIds(MODELS, ['not-in-catalog'], TEST_CONFIG)).toBeNull()
    expect(selectionFromIds(MODELS, [], TEST_CONFIG)).toBeNull()
  })
})

describe('applySetup', () => {
  function harness(options: { conflictOnce?: boolean } = {}) {
    const mutations: Array<{ ns: string; ops: readonly any[] }> = []
    let conflict = options.conflictOnce === true
    const settings = {
      describe: vi.fn(() => [
        { ns: 'llm-pi-ai', revision: 1 },
        { ns: 'web', revision: 1 },
        { ns: 'web-search-deepseek', revision: 1 },
      ]),
      mutate: vi.fn(async (ns: string, ops: readonly any[]) => {
        if (conflict) {
          conflict = false
          throw Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' })
        }
        mutations.push({ ns, ops })
      }),
    }
    const credentials = { set: vi.fn(async () => undefined), describe: vi.fn(async () => ({ configured: true })) }
    const defaultModel = { saveSelection: vi.fn(async () => undefined) }
    const llm = { listProviders: vi.fn(() => [{ id: 'gooftoken' }]) }
    const store = storeWith()
    const ctx = ctxWith({ settings, credentials, agentDefaultModel: defaultModel, llm })
    return { ctx, settings, credentials, defaultModel, llm, store, mutations }
  }

  const input = {
    gatewayBaseUrl: 'https://code.gooftoken.cn',
    key: 'sk-test',
    models: MODELS,
    selection: {
      ids: ['deepseek-v4-pro-standard', 'claude-sonnet-standard'],
      defaultModel: 'deepseek-v4-pro-standard',
      searchModel: 'deepseek-v4-pro-standard',
      fallback: false,
    },
    config: TEST_CONFIG,
    account: { keySource: 'auto' } as AccountRecord,
  }

  it('writes only the selected ids, the search provider and the default model', async () => {
    const harnessed = harness()
    const report = await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(report.modelCount).toBe(2)
    expect(report.searchConfigured).toBe(true)
    expect(harnessed.credentials.set).toHaveBeenCalledWith('GOOFTOKEN_API_KEY', 'sk-test')
    const provider = harnessed.mutations.find(entry => entry.ns === 'llm-pi-ai')?.ops[0]?.value as any
    expect(provider.apiKeyEnv).toBe('GOOFTOKEN_API_KEY')
    expect(provider.baseURL).toBe('https://code.gooftoken.cn')
    expect(provider.models.map((model: any) => model.id)).toEqual(['deepseek-v4-pro-standard', 'claude-sonnet-standard'])
    expect(provider.models[0]).toMatchObject({
      input: ['text'],
      reasoningEfforts: { off: null, low: 'low', high: 'high' },
    })
    expect(provider.models[1]).toMatchObject({
      input: ['text', 'image'],
      reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' },
    })
    expect(harnessed.mutations.find(entry => entry.ns === 'web')?.ops[0]).toMatchObject({
      op: 'set', path: ['searchProvider'], value: 'deepseek-official',
    })
    expect(harnessed.mutations.find(entry => entry.ns === 'web-search-deepseek')?.ops).toEqual([
      { op: 'set', path: ['baseURL'], value: 'https://code.gooftoken.cn/v1' },
      { op: 'set', path: ['apiKeyEnv'], value: 'GOOFTOKEN_API_KEY' },
      { op: 'set', path: ['model'], value: 'deepseek-v4-pro-standard' },
    ])
    expect(harnessed.defaultModel.saveSelection).toHaveBeenCalledWith({
      provider: 'gooftoken', model: 'deepseek-v4-pro-standard',
    })
    expect(harnessed.store.saved?.model).toBe('deepseek-v4-pro-standard')
  })

  it('retries one settings conflict', async () => {
    const harnessed = harness({ conflictOnce: true })
    await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(harnessed.settings.mutate).toHaveBeenCalledTimes(4)
  })

  it('fails before writing when the settings service is missing', async () => {
    await expect(applySetup(ctxWith({}), { ...input, store: storeWith() }, LOG)).rejects.toBeInstanceOf(SetupError)
  })
})
