import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

import type { AccountRecord, CredentialStore, PersistedState } from './credentials'
import type { GatewayModel } from './models'
import { applySetup, currentModelIds, defaultModelSelection, modelInput, modelReasoningEfforts, selectionFromIds } from './setup'
import { TEST_CONFIG } from './test-config'

const LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }

const MODELS: GatewayModel[] = [
  { id: 'deepseek-v4-pro-lite', baseModel: 'deepseek-v4-pro', grade: 1, gradeSuffix: '-lite', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  {
    id: 'deepseek-v4-pro-standard', baseModel: 'deepseek-v4-pro', grade: 2, gradeSuffix: '-standard',
    displayName: 'DeepSeek V4 Pro', vendor: 'deepseek',
    capabilities: { supports_vision: false },
  },
  { id: 'deepseek-v4-pro-max', baseModel: 'deepseek-v4-pro', grade: 4, gradeSuffix: '-max', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  {
    id: 'claude-sonnet-standard', baseModel: 'claude-sonnet', grade: 2, gradeSuffix: '-standard',
    displayName: 'Claude Sonnet', vendor: 'anthropic',
    modalities: { input: ['text', 'image'] },
  },
]

function ctxWith(services: Record<string, unknown>): Context {
  return {
    get: (name: string) => services[name],
  } as unknown as Context
}

function storeWith(account?: AccountRecord): CredentialStore & { saved?: AccountRecord } {
  const state: PersistedState = { pins: {}, account: account ? structuredClone(account) : undefined }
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
    async savePrefs() {},
    async clear() {},
  }
  return store
}

describe('current provider models', () => {
  it('reads the configured callable ids from the effective provider config', () => {
    const ctx = ctxWith({
      settings: {
        describe: () => [{
          ns: 'llm-pi-ai',
          revision: 3,
          value: {
            providers: {
              gooftoken: { models: [{ id: 'deepseek-v4-pro-standard' }, { id: 'deepseek-v4-pro-max' }, { name: 'ignored' }] },
            },
          },
        }],
      },
    })
    expect(currentModelIds(ctx)).toEqual(['deepseek-v4-pro-standard', 'deepseek-v4-pro-max'])
  })

  it('returns no ids without a settings service or provider entry', () => {
    expect(currentModelIds(ctxWith({}))).toEqual([])
    expect(currentModelIds(ctxWith({ settings: { describe: () => [] } }))).toEqual([])
  })
})

describe('model capabilities', () => {
  it('maps vision capabilities into DSH model input', () => {
    expect(modelInput({ capabilities: { supports_vision: true } })).toEqual(['text', 'image'])
    expect(modelInput({ capabilities: { supports_vision: false } })).toEqual(['text'])
    expect(modelInput({ modalities: { input: ['text', 'image'] } })).toEqual(['text', 'image'])
    expect(modelInput({})).toBeUndefined()
  })

  it('maps reasoning efforts from the base model family', () => {
    expect(modelReasoningEfforts({ baseModel: '  DeepSeek-V4-Pro ' })).toEqual({
      off: null, low: 'low', high: 'high', max: 'max',
    })
    expect(modelReasoningEfforts({ baseModel: 'claude-sonnet' })).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })
    expect(modelReasoningEfforts({ baseModel: 'gemini-3-pro' })).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh',
    })
    expect(modelReasoningEfforts({ baseModel: 'gpt-5-codex' })).toEqual({
      off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })
    expect(modelReasoningEfforts({ baseModel: 'gpt-image-1' })).toBe(false)
    expect(modelReasoningEfforts({ baseModel: 'grok-imagine-image' })).toBe(false)
    expect(modelReasoningEfforts({ baseModel: 'gemini-3.1-flash-image' })).toBe(false)
    expect(modelReasoningEfforts({ baseModel: 'unknown-model' })).toBeUndefined()
  })
})

describe('model selection', () => {
  it('picks the standard grade for every base model by default', () => {
    const selection = defaultModelSelection(MODELS, TEST_CONFIG)
    expect(selection.ids.sort()).toEqual(['claude-sonnet-standard', 'deepseek-v4-pro-standard'])
    expect(selection.defaultModel).toBe('deepseek-v4-pro-standard')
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
  function harness(options: { conflictOnce?: boolean; failNs?: string; account?: AccountRecord } = {}) {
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
        if (ns === options.failNs) throw new Error(`${ns} failed`)
        mutations.push({ ns, ops })
      }),
    }
    const credentials = { set: vi.fn(async () => undefined), describe: vi.fn(async () => ({ configured: true })) }
    const defaultModel = { saveSelection: vi.fn(async () => undefined) }
    const llm = { listProviders: vi.fn(() => [{ id: 'gooftoken' }]) }
    const store = storeWith(options.account)
    const ctx = ctxWith({ settings, credentials, agentDefaultModel: defaultModel, llm })
    return { ctx, settings, credentials, defaultModel, llm, store, mutations }
  }

  const input = {
    gatewayBaseUrl: 'https://code.gooftoken.cloud',
    key: 'sk-test',
    models: MODELS,
    targets: { models: true, search: true },
    selection: {
      ids: ['deepseek-v4-pro-standard', 'claude-sonnet-standard'],
      defaultModel: 'deepseek-v4-pro-standard',
      fallback: false,
    },
    config: TEST_CONFIG,
    account: { keySource: 'auto' } as AccountRecord,
  }

  const searchOps = [
    { op: 'set', path: ['baseURL'], value: 'https://code.gooftoken.cloud/v1' },
    { op: 'set', path: ['apiKeyEnv'], value: 'GOOFTOKEN_API_KEY' },
    { op: 'set', path: ['model'], value: 'gt-search' },
  ]

  it('writes only the selected ids, the search provider and the default model', async () => {
    const harnessed = harness()
    const report = await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(report.modelsConfigured).toBe(true)
    expect(report.modelCount).toBe(2)
    expect(report.searchConfigured).toBe(true)
    expect(report.defaultModel).toBe('deepseek-v4-pro-standard')
    expect(harnessed.credentials.set).toHaveBeenCalledWith('GOOFTOKEN_API_KEY', 'sk-test')
    const provider = harnessed.mutations.find(entry => entry.ns === 'llm-pi-ai')?.ops[0]?.value as any
    expect(provider.apiKeyEnv).toBe('GOOFTOKEN_API_KEY')
    expect(provider.baseURL).toBe('https://code.gooftoken.cloud')
    expect(provider.models.map((model: any) => model.id)).toEqual(['deepseek-v4-pro-standard', 'claude-sonnet-standard'])
    expect(provider.models[0]).toMatchObject({ input: ['text'] })
    expect(provider.models[0].reasoningEfforts).toEqual({ off: null, low: 'low', high: 'high', max: 'max' })
    expect(provider.models[1]).toMatchObject({ input: ['text', 'image'] })
    expect(provider.models[1].reasoningEfforts).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })
    expect(harnessed.mutations.find(entry => entry.ns === 'web')?.ops[0]).toMatchObject({
      op: 'set', path: ['searchProvider'], value: 'deepseek-official',
    })
    expect(harnessed.mutations.find(entry => entry.ns === 'web-search-deepseek')?.ops).toEqual(searchOps)
    expect(harnessed.defaultModel.saveSelection).toHaveBeenCalledWith({
      provider: 'gooftoken', model: 'deepseek-v4-pro-standard',
    })
    expect(harnessed.store.saved?.model).toBe('deepseek-v4-pro-standard')
    expect(harnessed.store.saved?.searchConfigured).toBe(true)
  })

  it('retries one settings conflict', async () => {
    const harnessed = harness({ conflictOnce: true })
    await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(harnessed.settings.mutate).toHaveBeenCalledTimes(4)
  })

  it('configures search only without touching the model provider', async () => {
    const harnessed = harness({ account: { model: 'old-model', providerId: 'gooftoken', searchConfigured: false } })
    const report = await applySetup(harnessed.ctx, {
      ...input,
      targets: { models: false, search: true },
      selection: undefined,
      store: harnessed.store,
    }, LOG)
    expect(report.modelsConfigured).toBe(false)
    expect(report.modelCount).toBe(0)
    expect(report.defaultModel).toBeUndefined()
    expect(report.searchConfigured).toBe(true)
    expect(harnessed.mutations.some(entry => entry.ns === 'llm-pi-ai')).toBe(false)
    expect(harnessed.llm.listProviders).not.toHaveBeenCalled()
    expect(harnessed.defaultModel.saveSelection).not.toHaveBeenCalled()
    expect(harnessed.credentials.set).toHaveBeenCalledWith('GOOFTOKEN_API_KEY', 'sk-test')
    expect(harnessed.mutations.find(entry => entry.ns === 'web-search-deepseek')?.ops).toEqual(searchOps)
    expect(harnessed.mutations.find(entry => entry.ns === 'web')?.ops[0]).toMatchObject({
      op: 'set', path: ['searchProvider'], value: 'deepseek-official',
    })
    expect(harnessed.store.saved?.model).toBe('old-model')
    expect(harnessed.store.saved?.searchConfigured).toBe(true)
  })

  it('configures models only without touching search settings', async () => {
    const harnessed = harness({ account: { searchConfigured: true } })
    const report = await applySetup(harnessed.ctx, {
      ...input,
      targets: { models: true, search: false },
      store: harnessed.store,
    }, LOG)
    expect(report.modelsConfigured).toBe(true)
    expect(report.searchConfigured).toBe(false)
    expect(harnessed.mutations.some(entry => entry.ns === 'web' || entry.ns === 'web-search-deepseek')).toBe(false)
    expect(harnessed.store.saved?.searchConfigured).toBe(true)
    expect(harnessed.store.saved?.model).toBe('deepseek-v4-pro-standard')
  })

  it('keeps the model provider when search writes fail', async () => {
    const harnessed = harness({ failNs: 'web' })
    const report = await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(report.modelsConfigured).toBe(true)
    expect(report.modelCount).toBe(2)
    expect(report.searchConfigured).toBe(false)
    expect(harnessed.mutations.some(entry => entry.ns === 'llm-pi-ai')).toBe(true)
    expect(report.notes.some(note => note.includes('搜索配置未写入'))).toBe(true)
    expect(harnessed.store.saved?.searchConfigured).toBe(false)
  })

  it('keeps the search config when the model provider write fails', async () => {
    const harnessed = harness({ failNs: 'llm-pi-ai' })
    const report = await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(report.modelsConfigured).toBe(false)
    expect(report.modelCount).toBe(0)
    expect(report.searchConfigured).toBe(true)
    expect(report.notes.some(note => note.includes('模型配置未写入'))).toBe(true)
    expect(harnessed.mutations.find(entry => entry.ns === 'web-search-deepseek')?.ops).toEqual(searchOps)
    expect(harnessed.mutations.find(entry => entry.ns === 'web')?.ops[0]).toMatchObject({
      op: 'set', path: ['searchProvider'], value: 'deepseek-official',
    })
    expect(harnessed.defaultModel.saveSelection).not.toHaveBeenCalled()
  })

  it('rejects when neither target is selected', async () => {
    await expect(applySetup(ctxWith({}), {
      ...input,
      targets: { models: false, search: false },
      store: storeWith(),
    }, LOG)).rejects.toMatchObject({ code: 'SETUP_NOTHING_SELECTED' })
  })

  it('fails before writing when the settings service is missing', async () => {
    await expect(applySetup(ctxWith({}), { ...input, store: storeWith() }, LOG)).rejects.toMatchObject({
      code: 'SETUP_UNAVAILABLE',
    })
  })
})
