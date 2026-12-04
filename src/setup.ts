/** User-driven model selection and DSH configuration writes. */
import type { Context } from '@deepseek-ai/cordis'
import type { Logger, ModelProtocol, ResolvedConfig } from './config.js'
import {
  GOOFTOKEN_API_KEY_NAME,
  GOOFTOKEN_CREDENTIAL_REF,
  GOOFTOKEN_PROVIDER_ID,
  GOOFTOKEN_PROVIDER_NAME,
  GOOFTOKEN_SEARCH_PROVIDER,
} from './constants.js'
import {
  groupModels,
  pickDefaultModel,
  pickSearchModel,
  type GatewayModel,
  type ModelGroup,
} from './models.js'
import type { AccountRecord, CredentialStore } from './credentials.js'

export interface ModelSelection {
  ids: string[]
  defaultModel: string
  searchModel: string
  /** True when no interactive answerer was available and a default set was chosen. */
  fallback: boolean
}

export interface SetupReport {
  providerId: string
  modelCount: number
  defaultModel?: string
  searchConfigured: boolean
  notes: string[]
  fallback: boolean
}

export type SetupErrorCode =
  | 'SETUP_CANCELLED'
  | 'SETUP_NO_MODELS'
  | 'SETUP_UNAVAILABLE'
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

interface SettingsDescriptorLike {
  ns: string
  revision: number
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
  const searchModel = pickSearchModel(models, ids, config.searchModel) ?? defaultModel
  return { ids, defaultModel, searchModel, fallback: true }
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
  const searchModel = pickSearchModel(models, chosen, config.searchModel) ?? defaultModel
  return { ids: chosen, defaultModel, searchModel, fallback: false }
}

function modelName(model: GatewayModel): string {
  const suffix = model.gradeSuffix
  if (!suffix || model.displayName.toLowerCase().endsWith(suffix.toLowerCase())) return model.displayName
  return `${model.displayName} ${suffix}`
}

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
const DEFAULT_THINKING_LEVELS = ['low', 'medium', 'high'] as const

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

function isThinkingLevel(value: string): value is (typeof THINKING_LEVELS)[number] {
  return (THINKING_LEVELS as readonly string[]).includes(value)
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

/**
 * 目录能力 → DSH 的推理档位声明。
 * 非推理模型返回 false 以去掉档位菜单；目录没有结论时返回 undefined，保留宿主目录判断。
 */
export function modelReasoningEfforts(
  model: Pick<GatewayModel, 'capabilities'>,
): false | Record<string, string | null> | undefined {
  const capabilities = model.capabilities ?? {}
  const declared = stringList(capabilities.reasoning_effort_levels)
  const allLevels = capabilities.reasoning_effort_levels_supported === true
  const reasoning = capabilities.supports_reasoning === true || capabilities.reasoning === true || declared.length > 0 || allLevels
  if (!reasoning) {
    if (capabilities.supports_reasoning === false || capabilities.reasoning === false) return false
    return undefined
  }
  const offered = (declared.length > 0 ? declared : allLevels ? ['low', 'medium', 'high', 'xhigh'] : [...DEFAULT_THINKING_LEVELS])
    .filter(isThinkingLevel)
  const efforts: Record<string, string | null> = { off: null }
  for (const level of offered) efforts[level] = level
  if (Object.keys(efforts).length === 1) efforts.high = 'high'
  return efforts
}

function protocolBase(gatewayBaseUrl: string, protocol: ModelProtocol): string {
  const base = gatewayBaseUrl.replace(/\/+$/, '')
  return protocol === 'openai-completions' ? `${base}/v1` : base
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

async function waitForProvider(llm: LlmLike | undefined, providerId: string, log: Logger): Promise<boolean> {
  if (!llm) return false
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (llm.listProviders().some(provider => provider.id === providerId)) return true
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  log.warn(`provider "${providerId}" 尚未出现在 ctx.llm.listProviders() 中`)
  return false
}

export interface ApplySetupInput {
  gatewayBaseUrl: string
  key: string
  models: readonly GatewayModel[]
  selection: ModelSelection
  config: ResolvedConfig
  account: AccountRecord
  store: CredentialStore
  keepDefault?: boolean
}

/** Write the selected models and search configuration into the DSH profile. */
export async function applySetup(ctx: Context, input: ApplySetupInput, log: Logger): Promise<SetupReport> {
  const settings = serviceOf<SettingsLike>(ctx, 'settings')
  if (!settings) throw new SetupError('SETUP_UNAVAILABLE', '当前 DSH 没有 settings 服务，无法写入模型与搜索配置。')
  const credentials = serviceOf<CredentialsLike>(ctx, 'credentials')
  if (!credentials) throw new SetupError('SETUP_UNAVAILABLE', '当前 DSH 没有 credentials 服务，无法保存 AI API Key。')

  const selected = new Set(input.selection.ids)
  const chosen = input.models.filter(model => selected.has(model.id))
  if (chosen.length === 0) throw new SetupError('SETUP_NO_MODELS', '没有匹配到可写入的模型 ID。')

  await credentials.set(GOOFTOKEN_CREDENTIAL_REF, input.key)

  const provider = {
    displayName: GOOFTOKEN_PROVIDER_NAME,
    api: input.config.modelProtocol,
    baseURL: protocolBase(input.gatewayBaseUrl, input.config.modelProtocol),
    apiKeyEnv: GOOFTOKEN_CREDENTIAL_REF,
    models: chosen.map((model) => {
      const profile: Record<string, unknown> = { id: model.id, name: modelName(model) }
      const modality = modelInput(model)
      if (modality) profile.input = modality
      const reasoningEfforts = modelReasoningEfforts(model)
      if (reasoningEfforts !== undefined) profile.reasoningEfforts = reasoningEfforts
      return profile
    }),
  }
  await writeSettings(settings, 'llm-pi-ai', [
    { op: 'set', path: ['providers', GOOFTOKEN_PROVIDER_ID], value: provider },
  ])

  const notes: string[] = []
  let searchConfigured = false
  try {
    await writeSettings(settings, 'web-search-deepseek', [
      { op: 'set', path: ['baseURL'], value: `${input.gatewayBaseUrl.replace(/\/+$/, '')}/v1` },
      { op: 'set', path: ['apiKeyEnv'], value: GOOFTOKEN_CREDENTIAL_REF },
      { op: 'set', path: ['model'], value: input.selection.searchModel },
    ])
    await writeSettings(settings, 'web', [
      { op: 'set', path: ['searchProvider'], value: GOOFTOKEN_SEARCH_PROVIDER },
    ])
    searchConfigured = true
  } catch (error) {
    notes.push(`搜索配置未写入：${error instanceof Error ? error.message : String(error)}`)
    log.warn(notes[notes.length - 1]!)
  }

  const llm = serviceOf<LlmLike>(ctx, 'llm')
  await waitForProvider(llm, GOOFTOKEN_PROVIDER_ID, log)
  if (!input.keepDefault) {
    const defaultModel = serviceOf<AgentDefaultModelLike>(ctx, 'agentDefaultModel')
    if (!defaultModel) {
      notes.push('当前 DSH 没有 agentDefaultModel 服务，默认模型未切换。')
    } else {
      try {
        await defaultModel.saveSelection({ provider: GOOFTOKEN_PROVIDER_ID, model: input.selection.defaultModel })
      } catch (error) {
        notes.push(`默认模型未切换：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  await input.store.saveAccount({
    ...input.account,
    keyName: GOOFTOKEN_API_KEY_NAME,
    keySource: input.account.keySource ?? 'auto',
    gatewayBaseUrl: input.gatewayBaseUrl,
    providerId: GOOFTOKEN_PROVIDER_ID,
    model: input.selection.defaultModel,
    searchModel: input.selection.searchModel,
    configuredAt: Date.now(),
  })

  return {
    providerId: GOOFTOKEN_PROVIDER_ID,
    modelCount: chosen.length,
    defaultModel: input.keepDefault ? undefined : input.selection.defaultModel,
    searchConfigured,
    notes,
    fallback: input.selection.fallback,
  }
}
