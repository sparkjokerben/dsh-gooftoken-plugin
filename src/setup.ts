/** User-driven model selection and DSH configuration writes. */
import type { Context } from '@deepseek-ai/cordis'
import type { Logger, ModelProtocol, ResolvedConfig } from './config.js'
import {
  GOOFTOKEN_API_KEY_NAME,
  GOOFTOKEN_CREDENTIAL_REF,
  GOOFTOKEN_LEGACY_PROVIDER_ID,
  GOOFTOKEN_SEARCH_MODEL,
  GOOFTOKEN_SEARCH_PROVIDER,
} from './constants.js'
import {
  groupModels,
  pickDefaultModel,
  type GatewayModel,
  type ModelGroup,
} from './models.js'
import type { AccountRecord, CredentialStore } from './credentials.js'

export interface ModelSelection {
  ids: string[]
  defaultModel: string
  /** True when no interactive answerer was available and a default set was chosen. */
  fallback: boolean
}

/** 本次要写入的目标；两项独立，可只选其一。 */
export interface SetupTargets {
  models: boolean
  search: boolean
}

export interface SetupReport {
  /** 默认模型所在的 provider；未配置模型时为空。 */
  defaultProviderId?: string
  /** 本次写入的 provider，按协议顺序。 */
  providerIds: string[]
  targets: SetupTargets
  modelsConfigured: boolean
  modelCount: number
  defaultModel?: string
  searchConfigured: boolean
  notes: string[]
  fallback: boolean
}

export type SetupErrorCode =
  | 'SETUP_CANCELLED'
  | 'SETUP_NO_MODELS'
  | 'SETUP_NOTHING_SELECTED'
  | 'SETUP_UNAVAILABLE'
  | 'SETUP_OFFLINE'
  | 'SETUP_NAMESPACE_MISSING'
  | 'SETUP_CONFLICT'
  | 'SETUP_FAILED'

export class SetupError extends Error {
  readonly code: SetupErrorCode

  constructor(code: SetupErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'SetupError'
    this.code = code
  }
}

/** 一个网关协议对应一个 DSH provider。 */
export interface ProviderRoute {
  id: string
  displayName: string
  api: ModelProtocol
  /** baseURL 版本段；anthropic SDK 自带 /v1，Gemini SDK 要求 baseURL 已含版本。 */
  apiPath: string
}

const PROVIDER_ROUTES: Record<ModelProtocol, ProviderRoute> = {
  'anthropic-messages': {
    id: 'gooftoken-anthropic',
    displayName: 'GoofToken Anthropic',
    api: 'anthropic-messages',
    apiPath: '',
  },
  'openai-completions': {
    id: 'gooftoken-chat',
    displayName: 'GoofToken Chat',
    api: 'openai-completions',
    apiPath: '/v1',
  },
  'openai-responses': {
    id: 'gooftoken-response',
    displayName: 'GoofToken Response',
    api: 'openai-responses',
    apiPath: '/v1',
  },
  'google-generative-ai': {
    id: 'gooftoken-gemini',
    displayName: 'GoofToken Gemini',
    api: 'google-generative-ai',
    apiPath: '/v1beta',
  },
}

/** 全部协议 provider，按 anthropic / chat / response / gemini 顺序。 */
export const GOOFTOKEN_PROVIDER_ROUTES: readonly ProviderRoute[] = Object.values(PROVIDER_ROUTES)

interface SettingsDescriptorLike {
  ns: string
  revision: number
  /** Effective form value; secret fields are redacted when requested. */
  value?: unknown
}

interface SettingsLike {
  describe(options?: { redactSecrets?: boolean }): SettingsDescriptorLike[]
  mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
}

interface SettingsPathOp {
  op: 'set' | 'unset'
  path: string[]
  value?: unknown
}

interface CredentialsLike {
  set(ref: string, value: string): Promise<void>
  describe(ref: string): Promise<{ configured: boolean }>
}

interface AgentDefaultModelLike {
  saveSelection(selection: { provider: string; model: string }): Promise<void>
}

interface LlmLike {
  listProviders(): Array<{ id: string }>
}

function serviceOf<T>(ctx: Context, name: string): T | undefined {
  try {
    const read = (ctx as unknown as { get?: (key: string) => unknown }).get
    return typeof read === 'function' ? (read.call(ctx, name) as T | undefined) : undefined
  } catch {
    return undefined
  }
}

/** 读取当前各协议 provider 里的调用 ID，供目录弹层回显已选模型。 */
export function currentModelIds(ctx: Context): string[] {
  const settings = serviceOf<SettingsLike>(ctx, 'settings')
  if (!settings?.describe) return []
  let value: unknown
  try {
    value = settings.describe({ redactSecrets: true }).find((row) => row.ns === 'llm-pi-ai')?.value
  } catch {
    return []
  }
  if (!isDict(value) || !isDict(value.providers)) return []
  const providerIds = [...GOOFTOKEN_PROVIDER_ROUTES.map(route => route.id), GOOFTOKEN_LEGACY_PROVIDER_ID]
  const ids: string[] = []
  for (const providerId of providerIds) {
    const provider = value.providers[providerId]
    if (!isDict(provider) || !Array.isArray(provider.models)) continue
    for (const model of provider.models) {
      if (!isDict(model)) continue
      const id = typeof model.id === 'string' ? model.id.trim() : ''
      if (id && !ids.includes(id)) ids.push(id)
    }
  }
  return ids
}

function preferredGrade(group: ModelGroup): number {
  return group.grades.includes(2) ? 2 : group.grades.find(grade => grade > 0) ?? 0
}

/** 默认选择：每个 base model 取一个推荐档位（优先 2），用于无 Web 界面的场景。 */
export function defaultModelSelection(models: readonly GatewayModel[], config: ResolvedConfig): ModelSelection {
  const groups = groupModels(models)
  const ids = groups.flatMap(group => {
    const grade = preferredGrade(group)
    if (grade === 0) return group.ids.size > 0 ? [[...group.ids.values()][0]!] : []
    const id = group.ids.get(grade)
    return id ? [id] : []
  })
  const defaultModel = pickDefaultModel(models, ids, config.defaultModel) ?? ids[0] ?? ''
  return { ids, defaultModel, fallback: true }
}

/** 按客户端提交的调用 ID 构造选择；有未知 ID 时返回 null。 */
export function selectionFromIds(
  models: readonly GatewayModel[],
  ids: readonly string[],
  config: ResolvedConfig,
): ModelSelection | null {
  const wanted = new Set(ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))
  if (wanted.size === 0) return null
  const available = new Set(models.map(model => model.id))
  if ([...wanted].some(id => !available.has(id))) return null
  const chosen = models.filter(model => wanted.has(model.id)).map(model => model.id)
  const defaultModel = pickDefaultModel(models, chosen, config.defaultModel) ?? chosen[0]!
  return { ids: chosen, defaultModel, fallback: false }
}

function modelName(model: GatewayModel): string {
  const suffix = model.gradeSuffix
  if (!suffix || model.displayName.toLowerCase().endsWith(suffix.toLowerCase())) return model.displayName
  return `${model.displayName} ${suffix}`
}

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * 目录能力 → DSH 的输入模态声明；目录没有明确结论时返回 undefined，保留宿主目录判断。
 */
export function modelInput(
  model: Pick<GatewayModel, 'capabilities' | 'modalities'>,
): Array<'text' | 'image'> | undefined {
  if (isDict(model.modalities)) {
    const declared = stringList(model.modalities.input)
    if (declared.length > 0) {
      const input = declared.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image')
      if (input.length > 0) return input
    }
  }
  const capabilities = model.capabilities ?? {}
  const supported = [...stringList(capabilities.supported_modalities), ...stringList(capabilities.input_modalities)]
  if (supported.length > 0) return supported.includes('image') ? ['text', 'image'] : ['text']
  if (capabilities.supports_vision === true || capabilities.attachment === true) return ['text', 'image']
  if (capabilities.supports_vision === false || capabilities.attachment === false) return ['text']
  return undefined
}

/** 图片模型不提供思考档位；需先于厂商前缀判断。 */
function isImageBaseModel(base: string): boolean {
  return base.startsWith('gpt-image-') || base.startsWith('grok-imagine-image') || base.endsWith('-image')
}

interface ModelFamily {
  prefixes: readonly string[]
  /** 思考档位；同时作为协议归属的硬编码依据。 */
  reasoning: readonly string[]
  protocol: ModelProtocol
}

/** baseModel 前缀 → 思考档位与协议归属，顺序即优先顺序。 */
const MODEL_FAMILIES: readonly ModelFamily[] = [
  {
    prefixes: ['claude'],
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
    protocol: 'anthropic-messages',
  },
  {
    prefixes: ['deepseek'],
    reasoning: ['low', 'high', 'max'],
    protocol: 'anthropic-messages',
  },
  {
    prefixes: ['gemini-4-hydrogen', 'gemini-4-neon'],
    reasoning: ['low', 'medium', 'high', 'xhigh'],
    protocol: 'openai-responses',
  },
  {
    prefixes: ['gemini'],
    reasoning: ['low', 'medium', 'high'],
    protocol: 'openai-responses',
  },
  {
    prefixes: ['gpt'],
    reasoning: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    protocol: 'openai-responses',
  },
  {
    prefixes: ['kimi', 'glm'],
    reasoning: ['low', 'high', 'max'],
    protocol: 'openai-completions',
  },
  {
    prefixes: ['minimax', 'step', 'hy4', 'mimo', 'ling'],
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
    protocol: 'openai-completions',
  },
  {
    prefixes: ['grok'],
    reasoning: ['low', 'medium', 'high', 'xhigh'],
    protocol: 'openai-completions',
  },
  {
    prefixes: ['muse'],
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
    protocol: 'openai-responses',
  },
]

/** 未知模型的思考档位回退，与 Chat Completions 的默认能力对齐。 */
const FALLBACK_REASONING: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

function modelFamily(baseModel: string): ModelFamily | undefined {
  const base = baseModel.trim().toLowerCase()
  return MODEL_FAMILIES.find(family => family.prefixes.some(prefix => base.startsWith(prefix)))
}

/**
 * baseModel → DSH 的推理档位声明。
 * 图片模型返回 false 以去掉档位菜单；未知模型按 Chat Completions 档位回退。
 */
export function modelReasoningEfforts(
  model: Pick<GatewayModel, 'baseModel'>,
): false | Record<string, string | null> {
  if (isImageBaseModel(model.baseModel.trim().toLowerCase())) return false
  const family = modelFamily(model.baseModel)
  const levels = family?.reasoning ?? FALLBACK_REASONING
  const efforts: Record<string, string | null> = { off: null }
  for (const level of levels) efforts[level] = level
  return efforts
}

/**
 * baseModel → 网关协议，据此写入对应 provider。
 * 未知模型回退到 Chat Completions（网关兼容面最广）。
 */
export function modelProtocol(model: Pick<GatewayModel, 'baseModel'>): ModelProtocol {
  return modelFamily(model.baseModel)?.protocol ?? 'openai-completions'
}

function providerBase(gatewayBaseUrl: string, route: ProviderRoute): string {
  const base = gatewayBaseUrl.replace(/\/+$/, '')
  return `${base}${route.apiPath}`
}

async function writeSettings(settings: SettingsLike, ns: string, ops: readonly SettingsPathOp[]): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const descriptor = settings.describe({ redactSecrets: true }).find(row => row.ns === ns)
    if (!descriptor) throw new SetupError('SETUP_NAMESPACE_MISSING', `当前 DSH 配置中没有 "${ns}" 条目。`)
    try {
      await settings.mutate(ns, ops, descriptor.revision)
      return
    } catch (error) {
      const code = (error as { code?: unknown } | undefined)?.code
      if (code !== 'SETTINGS_CONFLICT' || attempt === 1) {
        throw new SetupError('SETUP_FAILED', `写入 "${ns}" 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
      }
    }
  }
}

async function waitForProviders(llm: LlmLike | undefined, providerIds: readonly string[], log: Logger): Promise<boolean> {
  if (!llm || providerIds.length === 0) return false
  const wanted = new Set(providerIds)
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const listed = new Set(llm.listProviders().map(provider => provider.id))
    if ([...wanted].every(id => listed.has(id))) return true
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const missing = providerIds.filter(id => !llm.listProviders().some(provider => provider.id === id))
  log.warn(`provider ${missing.map(id => `"${id}"`).join('、')} 尚未出现在 ctx.llm.listProviders() 中`)
  return false
}

export interface ApplySetupInput {
  gatewayBaseUrl: string
  key: string
  models: readonly GatewayModel[]
  targets: SetupTargets
  /** 只在配置模型时需要；仅配置搜索时可为空。 */
  selection?: ModelSelection
  account: AccountRecord
  store: CredentialStore
  keepDefault?: boolean
}

function modelProfile(model: GatewayModel): Record<string, unknown> {
  const profile: Record<string, unknown> = { id: model.id, name: modelName(model) }
  const modality = modelInput(model)
  if (modality) profile.input = modality
  const reasoningEfforts = modelReasoningEfforts(model)
  if (reasoningEfforts !== false) profile.reasoningEfforts = reasoningEfforts
  return profile
}

/** 写入所选目标（模型和/或搜索）；两项彼此独立，单项失败不阻断另一项。 */
export async function applySetup(ctx: Context, input: ApplySetupInput, log: Logger): Promise<SetupReport> {
  if (!input.targets.models && !input.targets.search) {
    throw new SetupError('SETUP_NOTHING_SELECTED', '至少选择一项配置（模型或网页搜索）。')
  }
  if (input.targets.models && (!input.selection || input.selection.ids.length === 0)) {
    throw new SetupError('SETUP_NO_MODELS', '没有匹配到可写入的模型 ID。')
  }
  const settings = serviceOf<SettingsLike>(ctx, 'settings')
  if (!settings) throw new SetupError('SETUP_UNAVAILABLE', '当前 DSH 没有 settings 服务，无法写入模型与搜索配置。')
  const credentials = serviceOf<CredentialsLike>(ctx, 'credentials')
  if (!credentials) throw new SetupError('SETUP_UNAVAILABLE', '当前 DSH 没有 credentials 服务，无法保存 AI API Key。')

  const selected = new Set(input.selection?.ids ?? [])
  const chosen = input.targets.models ? input.models.filter(model => selected.has(model.id)) : []
  if (input.targets.models && chosen.length === 0) {
    throw new SetupError('SETUP_NO_MODELS', '没有匹配到可写入的模型 ID。')
  }

  await credentials.set(GOOFTOKEN_CREDENTIAL_REF, input.key)

  const notes: string[] = []
  let modelsConfigured = false
  let modelCount = 0
  let defaultProviderId: string | undefined
  let providerIds: string[] = []
  let modelsError: unknown
  let searchConfigured = false
  let searchError: unknown

  if (input.targets.models) {
    try {
      const grouped = new Map<ModelProtocol, GatewayModel[]>()
      for (const model of chosen) {
        const api = modelProtocol(model)
        const bucket = grouped.get(api)
        if (bucket) bucket.push(model)
        else grouped.set(api, [model])
      }
      const configuredRoutes = GOOFTOKEN_PROVIDER_ROUTES.filter(route => (grouped.get(route.api)?.length ?? 0) > 0)
      const ops: SettingsPathOp[] = GOOFTOKEN_PROVIDER_ROUTES.map((route) => {
        const models = grouped.get(route.api)
        if (!models || models.length === 0) {
          return { op: 'unset', path: ['providers', route.id] }
        }
        return {
          op: 'set',
          path: ['providers', route.id],
          value: {
            displayName: route.displayName,
            api: route.api,
            baseURL: providerBase(input.gatewayBaseUrl, route),
            apiKeyEnv: GOOFTOKEN_CREDENTIAL_REF,
            models: models.map(modelProfile),
          },
        }
      })
      // 旧版把所有模型写进单个 provider，拆分后清理掉，避免重复且协议错误。
      ops.push({ op: 'unset', path: ['providers', GOOFTOKEN_LEGACY_PROVIDER_ID] })
      await writeSettings(settings, 'llm-pi-ai', ops)

      const defaultModelId = input.selection!.defaultModel
      const defaultRoute = configuredRoutes.find(route =>
        grouped.get(route.api)?.some(model => model.id === defaultModelId),
      ) ?? configuredRoutes[0]
      if (!defaultRoute) throw new SetupError('SETUP_NO_MODELS', '没有匹配到可写入的模型 ID。')
      defaultProviderId = defaultRoute.id
      providerIds = configuredRoutes.map(route => route.id)

      const llm = serviceOf<LlmLike>(ctx, 'llm')
      await waitForProviders(llm, providerIds, log)
      if (!input.keepDefault) {
        const defaultModel = serviceOf<AgentDefaultModelLike>(ctx, 'agentDefaultModel')
        if (!defaultModel) {
          notes.push('当前 DSH 没有 agentDefaultModel 服务，默认模型未切换。')
        } else {
          try {
            await defaultModel.saveSelection({ provider: defaultRoute.id, model: defaultModelId })
          } catch (error) {
            notes.push(`默认模型未切换：${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      modelsConfigured = true
      modelCount = chosen.length
    } catch (error) {
      modelsError = error
      notes.push(`模型配置未写入：${error instanceof Error ? error.message : String(error)}`)
      log.warn(notes[notes.length - 1]!)
    }
  }

  if (input.targets.search) {
    try {
      await writeSettings(settings, 'web-search-deepseek', [
        { op: 'set', path: ['baseURL'], value: `${input.gatewayBaseUrl.replace(/\/+$/, '')}/v1` },
        { op: 'set', path: ['apiKeyEnv'], value: GOOFTOKEN_CREDENTIAL_REF },
        { op: 'set', path: ['model'], value: GOOFTOKEN_SEARCH_MODEL },
      ])
      await writeSettings(settings, 'web', [
        { op: 'set', path: ['searchProvider'], value: GOOFTOKEN_SEARCH_PROVIDER },
      ])
      searchConfigured = true
    } catch (error) {
      searchError = error
      notes.push(`搜索配置未写入：${error instanceof Error ? error.message : String(error)}`)
      log.warn(notes[notes.length - 1]!)
    }
  }

  // 请求了配置但两项都没成功：抛出原始错误。
  if (!modelsConfigured && !searchConfigured) throw modelsError ?? searchError

  const current = await input.store.load()
  const account: AccountRecord = {
    ...current.account,
    ...input.account,
    keyName: GOOFTOKEN_API_KEY_NAME,
    keySource: input.account.keySource ?? 'auto',
    gatewayBaseUrl: input.gatewayBaseUrl,
    configuredAt: Date.now(),
  }
  if (input.targets.models && modelsConfigured && !input.keepDefault) {
    account.providerId = defaultProviderId
    account.model = input.selection!.defaultModel
  }
  if (input.targets.search) account.searchConfigured = searchConfigured
  await input.store.saveAccount(account)

  return {
    defaultProviderId,
    providerIds,
    targets: input.targets,
    modelsConfigured,
    modelCount,
    defaultModel: modelsConfigured && !input.keepDefault ? input.selection!.defaultModel : undefined,
    searchConfigured,
    notes,
    fallback: input.selection?.fallback ?? false,
  }
}
