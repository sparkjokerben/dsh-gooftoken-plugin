import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

import type { AccountRecord, CredentialStore, Grant, PersistedState } from './credentials'
import type { GatewayModel } from './models'
import {
  applySetup,
  buildSetupPreview,
  currentModelIds,
  defaultModelSelection,
  GOOFTOKEN_PROVIDER_ROUTES,
  modelInput,
  modelProtocol,
  modelReasoningEfforts,
  selectionFromIds,
} from './setup'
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
    async updateGrant(mutate: (current: Grant | undefined) => Promise<Grant | null | undefined>) {
      const next = await mutate(state.grant === undefined ? undefined : structuredClone(state.grant))
      if (next === undefined) return state.grant === undefined ? undefined : structuredClone(state.grant)
      if (next === null) {
        delete state.grant
        return undefined
      }
      state.grant = structuredClone(next)
      return structuredClone(state.grant)
    },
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
  it('reads the configured callable ids across protocol providers and the legacy provider', () => {
    const ctx = ctxWith({
      settings: {
        describe: () => [{
          ns: 'llm-pi-ai',
          revision: 3,
          value: {
            providers: {
              gooftoken: { models: [{ id: 'legacy-model' }, { id: 'claude-sonnet-standard' }] },
              'gooftoken-gemini': { models: [{ id: 'gemini-3-pro-standard' }] },
              'gooftoken-response': { models: [{ id: 'gpt-5-codex-standard' }] },
              'gooftoken-chat': { models: [{ id: 'deepseek-v4-pro-standard' }, { id: 'deepseek-v4-pro-max' }, { name: 'ignored' }] },
              'gooftoken-anthropic': { models: [{ id: 'claude-sonnet-standard' }] },
              unrelated: { models: [{ id: 'other-model' }] },
            },
          },
        }],
      },
    })
    expect(currentModelIds(ctx)).toEqual([
      'claude-sonnet-standard',
      'deepseek-v4-pro-standard',
      'deepseek-v4-pro-max',
      'gpt-5-codex-standard',
      'gemini-3-pro-standard',
      'legacy-model',
    ])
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
      off: null, low: 'low', medium: 'medium', high: 'high',
    })
    expect(modelReasoningEfforts({ baseModel: 'gemini-4-neon' })).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh',
    })
    expect(modelReasoningEfforts({ baseModel: 'gpt-5-codex' })).toEqual({
      off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })
    expect(modelReasoningEfforts({ baseModel: 'gpt-image-1' })).toBe(false)
    expect(modelReasoningEfforts({ baseModel: 'grok-imagine-image' })).toBe(false)
    expect(modelReasoningEfforts({ baseModel: 'gemini-3.1-flash-image' })).toBe(false)
    expect(modelReasoningEfforts({ baseModel: 'unknown-model' })).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })
  })

  it('keeps the Gemini provider baseURL version segment', () => {
    expect(GOOFTOKEN_PROVIDER_ROUTES.find(route => route.api === 'google-generative-ai')).toMatchObject({
      id: 'gooftoken-gemini',
      apiPath: '/v1beta',
    })
  })

  it('maps the base model family to its configured protocol', () => {
    expect(modelProtocol({ baseModel: '  Claude-Sonnet-4-6 ' })).toBe('anthropic-messages')
    expect(modelProtocol({ baseModel: 'gemini-3-pro' })).toBe('openai-responses')
    expect(modelProtocol({ baseModel: 'gemini-4-neon' })).toBe('openai-responses')
    expect(modelProtocol({ baseModel: 'gpt-5-codex' })).toBe('openai-responses')
    expect(modelProtocol({ baseModel: 'muse-1' })).toBe('openai-responses')
    expect(modelProtocol({ baseModel: 'deepseek-v4-pro' })).toBe('anthropic-messages')
    expect(modelProtocol({ baseModel: 'kimi-k2-thinking' })).toBe('openai-completions')
    expect(modelProtocol({ baseModel: 'codex-mini' })).toBe('openai-completions')
    expect(modelProtocol({ baseModel: 'unknown-model' })).toBe('openai-completions')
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

  it('excludes non-text models from preview, defaults and explicit selections', () => {
    const catalog: GatewayModel[] = [
      { id: 'text-standard', modelType: 'text', baseModel: 'text', grade: 2, gradeSuffix: '-standard', displayName: 'Text', vendor: 'vendor' },
      { id: 'image-standard', modelType: 'image', baseModel: 'image', grade: 2, gradeSuffix: '-standard', displayName: 'Image', vendor: 'vendor' },
      { id: 'video-standard', modelType: 'video', baseModel: 'video', grade: 2, gradeSuffix: '-standard', displayName: 'Video', vendor: 'vendor' },
      { id: 'embedding-standard', modelType: 'embedding', baseModel: 'embedding', grade: 2, gradeSuffix: '-standard', displayName: 'Embedding', vendor: 'vendor' },
      { id: 'decision-standard', modelType: 'decision', baseModel: 'decision', grade: 2, gradeSuffix: '-standard', displayName: 'Decision', vendor: 'vendor' },
      { id: 'legacy-standard', baseModel: 'legacy', grade: 2, gradeSuffix: '-standard', displayName: 'Legacy', vendor: 'vendor' },
    ]
    const preview = buildSetupPreview(catalog, ['image-standard', 'legacy-standard'], TEST_CONFIG)
    expect(preview.models.map(model => model.id)).toEqual(['text-standard', 'legacy-standard'])
    expect(preview.models.find(model => model.id === 'text-standard')?.modelType).toBe('text')
    expect(preview.defaultIds).toEqual(['legacy-standard'])
    expect(defaultModelSelection(catalog, TEST_CONFIG).ids).toEqual(['text-standard', 'legacy-standard'])
    expect(selectionFromIds(catalog, ['image-standard'], TEST_CONFIG)).toBeNull()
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
    const llm = { listProviders: vi.fn(() => GOOFTOKEN_PROVIDER_ROUTES.map(route => ({ id: route.id }))) }
    const store = storeWith(options.account)
    const ctx = ctxWith({ settings, credentials, agentDefaultModel: defaultModel, llm })
    return { ctx, settings, credentials, defaultModel, llm, store, mutations }
  }

  const input = {
    gatewayBaseUrl: 'https://code.gooftoken.com',
    key: 'sk-test',
    models: MODELS,
    targets: { models: true, search: true },
    selection: {
      ids: ['deepseek-v4-pro-standard', 'claude-sonnet-standard'],
      defaultModel: 'deepseek-v4-pro-standard',
      fallback: false,
    },
    account: { keySource: 'auto' } as AccountRecord,
  }

  const searchOps = [
    { op: 'set', path: ['baseURL'], value: 'https://code.gooftoken.com/v1' },
    { op: 'set', path: ['apiKeyEnv'], value: 'GOOFTOKEN_API_KEY' },
    { op: 'set', path: ['model'], value: 'gt-search' },
  ]

  it('writes the selected ids into their protocol providers and the default model', async () => {
    const harnessed = harness()
    const report = await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(report.modelsConfigured).toBe(true)
    expect(report.modelCount).toBe(2)
    expect(report.searchConfigured).toBe(true)
    expect(report.defaultModel).toBe('deepseek-v4-pro-standard')
    expect(report.providerIds).toEqual(['gooftoken-anthropic'])
    expect(report.defaultProviderId).toBe('gooftoken-anthropic')
    expect(harnessed.credentials.set).toHaveBeenCalledWith('GOOFTOKEN_API_KEY', 'sk-test')
    const ops = harnessed.mutations.find(entry => entry.ns === 'llm-pi-ai')?.ops as any[]
    expect(ops).toHaveLength(5)

    const anthropic = ops.find(op => op.op === 'set' && op.path[1] === 'gooftoken-anthropic')?.value
    expect(anthropic).toMatchObject({
      displayName: 'GoofToken Anthropic',
      api: 'anthropic-messages',
      baseURL: 'https://code.gooftoken.com',
      apiKeyEnv: 'GOOFTOKEN_API_KEY',
    })
    expect(anthropic.models.map((model: any) => model.id)).toEqual(['deepseek-v4-pro-standard', 'claude-sonnet-standard'])
    expect(anthropic.models[0]).toMatchObject({ input: ['text'] })
    expect(anthropic.models[0].reasoningEfforts).toEqual({ off: null, low: 'low', high: 'high', max: 'max' })
    expect(anthropic.models[1]).toMatchObject({ input: ['text', 'image'] })
    expect(anthropic.models[1].reasoningEfforts).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })

    for (const providerId of ['gooftoken-chat', 'gooftoken-response', 'gooftoken-gemini', 'gooftoken']) {
      expect(ops.find(op => op.path[1] === providerId)).toMatchObject({ op: 'unset', path: ['providers', providerId] })
    }
    expect(harnessed.mutations.find(entry => entry.ns === 'web')?.ops[0]).toMatchObject({
      op: 'set', path: ['searchProvider'], value: 'deepseek-official',
    })
    expect(harnessed.mutations.find(entry => entry.ns === 'web-search-deepseek')?.ops).toEqual(searchOps)
    expect(harnessed.defaultModel.saveSelection).toHaveBeenCalledWith({
      provider: 'gooftoken-anthropic', model: 'deepseek-v4-pro-standard',
    })
    expect(harnessed.store.saved?.providerId).toBe('gooftoken-anthropic')
    expect(harnessed.store.saved?.model).toBe('deepseek-v4-pro-standard')
    expect(harnessed.store.saved?.searchConfigured).toBe(true)
  })

  it('writes every protocol provider that has selected models', async () => {
    const harnessed = harness()
    const selection = {
      ids: ['deepseek-v4-pro-standard', 'claude-sonnet-standard', 'gpt-5-codex-standard', 'gemini-3-pro-standard'],
      defaultModel: 'claude-sonnet-standard',
      fallback: false,
    }
    const models = [
      ...MODELS,
      { id: 'gpt-5-codex-standard', baseModel: 'gpt-5-codex', grade: 2, gradeSuffix: '-standard', displayName: 'GPT-5 Codex', vendor: 'openai' },
      { id: 'gemini-3-pro-standard', baseModel: 'gemini-3-pro', grade: 2, gradeSuffix: '-standard', displayName: 'Gemini 3 Pro', vendor: 'google' },
    ]
    const report = await applySetup(harnessed.ctx, {
      ...input,
      models,
      selection,
      store: harnessed.store,
    }, LOG)
    expect(report.providerIds).toEqual(['gooftoken-anthropic', 'gooftoken-response'])
    expect(report.defaultProviderId).toBe('gooftoken-anthropic')
    const ops = harnessed.mutations.find(entry => entry.ns === 'llm-pi-ai')?.ops as any[]
    const response = ops.find(op => op.op === 'set' && op.path[1] === 'gooftoken-response')?.value
    expect(response.models.map((model: any) => model.id)).toEqual(['gpt-5-codex-standard', 'gemini-3-pro-standard'])
    expect(ops.find(op => op.path[1] === 'gooftoken-chat')).toMatchObject({ op: 'unset' })
    expect(ops.find(op => op.path[1] === 'gooftoken-gemini')).toMatchObject({ op: 'unset' })
    expect(harnessed.defaultModel.saveSelection).toHaveBeenCalledWith({
      provider: 'gooftoken-anthropic', model: 'claude-sonnet-standard',
    })
  })

  it('writes unknown models to chat with the fallback reasoning levels', async () => {
    const harnessed = harness()
    const models = [
      ...MODELS,
      { id: 'mystery-1-standard', baseModel: 'mystery-1', grade: 2, gradeSuffix: '-standard', displayName: 'Mystery 1', vendor: '' },
    ]
    const report = await applySetup(harnessed.ctx, {
      ...input,
      models,
      selection: { ids: ['mystery-1-standard'], defaultModel: 'mystery-1-standard', fallback: false },
      store: harnessed.store,
    }, LOG)
    expect(report.providerIds).toEqual(['gooftoken-chat'])
    expect(report.defaultProviderId).toBe('gooftoken-chat')
    const ops = harnessed.mutations.find(entry => entry.ns === 'llm-pi-ai')?.ops as any[]
    const chat = ops.find(op => op.op === 'set' && op.path[1] === 'gooftoken-chat')?.value
    expect(chat.models[0].reasoningEfforts).toEqual({
      off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    })
    expect(harnessed.defaultModel.saveSelection).toHaveBeenCalledWith({
      provider: 'gooftoken-chat', model: 'mystery-1-standard',
    })
  })

  it('drops non-text models even if an explicit selection includes them', async () => {
    const harnessed = harness()
    const models = [
      ...MODELS,
      { id: 'image-1', modelType: 'image' as const, baseModel: 'image-1', grade: 2, gradeSuffix: '', displayName: 'Image 1', vendor: '' },
    ]
    const report = await applySetup(harnessed.ctx, {
      ...input,
      models,
      selection: {
        ids: ['deepseek-v4-pro-standard', 'image-1'],
        defaultModel: 'deepseek-v4-pro-standard',
        fallback: false,
      },
      store: harnessed.store,
    }, LOG)
    expect(report.modelCount).toBe(1)
    const ops = harnessed.mutations.find(entry => entry.ns === 'llm-pi-ai')?.ops as any[]
    const anthropic = ops.find(op => op.op === 'set' && op.path[1] === 'gooftoken-anthropic')?.value
    expect(anthropic.models.map((model: any) => model.id)).toEqual(['deepseek-v4-pro-standard'])
  })

  it('keeps the recorded default model when keepDefault is set', async () => {
    const harnessed = harness({ account: { model: 'old-model', providerId: 'gooftoken-chat' } })
    const report = await applySetup(harnessed.ctx, {
      ...input,
      keepDefault: true,
      store: harnessed.store,
    }, LOG)
    expect(report.modelsConfigured).toBe(true)
    expect(report.defaultModel).toBeUndefined()
    expect(harnessed.defaultModel.saveSelection).not.toHaveBeenCalled()
    expect(harnessed.store.saved?.model).toBe('old-model')
    expect(harnessed.store.saved?.providerId).toBe('gooftoken-chat')
  })

  it('keeps the previous default record and reports a warning when switching fails', async () => {
    const harnessed = harness({ account: { model: 'old-model', providerId: 'gooftoken-chat' } })
    harnessed.defaultModel.saveSelection.mockRejectedValueOnce(new Error('switch failed'))
    const report = await applySetup(harnessed.ctx, { ...input, store: harnessed.store }, LOG)
    expect(report.modelsConfigured).toBe(true)
    expect(report.defaultModel).toBeUndefined()
    expect(report.notes.some(note => note.includes('默认模型未切换：switch failed'))).toBe(true)
    expect(harnessed.store.saved?.model).toBe('old-model')
    expect(harnessed.store.saved?.providerId).toBe('gooftoken-chat')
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
