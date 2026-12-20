/** GoofToken gateway model catalog (model id × quality grade). */

export type ModelProtocol =
  | 'anthropic-messages'
  | 'openai-completions'
  | 'openai-responses'
  | 'google-generative-ai'

const MODEL_TYPES = ['text', 'image', 'video', 'decision', 'embedding'] as const

export interface GatewayModel {
  id: string
  modelType?: 'text' | 'image' | 'video' | 'decision' | 'embedding'
  baseModel: string
  grade: number
  gradeSuffix: string
  displayName: string
  vendor: string
  capabilities?: Record<string, unknown>
  modalities?: Record<string, unknown>
  contextWindow?: number
  maxOutputTokens?: number
}

export interface ModelGroup {
  baseModel: string
  displayName: string
  vendor: string
  grades: number[]
  ids: Map<number, string>
  suffixes: Map<number, string>
}

interface Dict {
  [key: string]: unknown
}

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readPositiveInt(value: unknown): number | undefined {
  const number = readNumber(value)
  return number !== undefined && Number.isInteger(number) && number > 0 ? number : undefined
}

export async function fetchGatewayModels(
  gatewayBaseUrl: string,
  apiKey: string,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<GatewayModel[]> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const url = `${gatewayBaseUrl.replace(/\/+$/, '')}/v1/models`
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
    signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
  })
  if (response.status === 401 || response.status === 403) {
    throw new Error('AI API Key 无法读取模型目录，请检查 Key 是否有效、账号是否有可用订阅。')
  }
  if (!response.ok) throw new Error(`读取 GoofToken 模型目录失败（HTTP ${response.status}）。`)
  const payload: unknown = await response.json()
  const rows = isDict(payload) && Array.isArray(payload.data)
    ? payload.data
    : isDict(payload) && Array.isArray(payload.models)
      ? payload.models
      : []
  const out: GatewayModel[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!isDict(row)) continue
    const id = readString(row.id) ?? readString(row.slug)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const capabilities = isDict(row.capabilities) ? row.capabilities : undefined
    const modalities = isDict(row.modalities) ? row.modalities : undefined
    const rawModelType = readString(row.model_type)
    out.push({
      id,
      modelType: MODEL_TYPES.find((modelType) => modelType === rawModelType),
      baseModel: readString(row.base_model) ?? readString(row.baseModel) ?? id,
      grade: readNumber(row.grade) ?? 0,
      gradeSuffix: readString(row.grade_suffix) ?? readString(row.gradeSuffix) ?? '',
      displayName: readString(row.display_name) ?? readString(row.displayName) ?? id,
      vendor: readString(row.owned_by) ?? readString(row.vendor) ?? '',
      capabilities,
      modalities,
      contextWindow: readPositiveInt(row.context_window)
        ?? readPositiveInt(row.context_length)
        ?? readPositiveInt(row.max_input_tokens)
        ?? (capabilities ? readPositiveInt(capabilities.context_window) ?? readPositiveInt(capabilities.max_input_tokens) : undefined),
      maxOutputTokens: readPositiveInt(row.max_output_tokens)
        ?? (capabilities ? readPositiveInt(capabilities.max_output_tokens) : undefined),
    })
  }
  return out
}

/** Group callable ids by base model and quality grade, preserving server order. */
export function groupModels(models: readonly GatewayModel[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>()
  for (const model of models) {
    let group = groups.get(model.baseModel)
    if (!group) {
      group = {
        baseModel: model.baseModel,
        displayName: model.displayName,
        vendor: model.vendor,
        grades: [],
        ids: new Map(),
        suffixes: new Map(),
      }
      groups.set(model.baseModel, group)
    }
    if (!group.grades.includes(model.grade)) group.grades.push(model.grade)
    group.ids.set(model.grade, model.id)
    group.suffixes.set(model.grade, model.gradeSuffix)
  }
  for (const group of groups.values()) group.grades.sort((a, b) => a - b)
  return [...groups.values()]
}

export function modelOptionLabel(group: ModelGroup): string {
  const name = group.displayName.trim()
  return name && name !== group.baseModel ? `${name} · ${group.baseModel}` : group.baseModel
}

export function gradeOptionLabel(grade: number, suffix: string): string {
  return suffix ? `档位 ${grade}（${suffix}）` : `档位 ${grade}`
}

function modelScore(model: GatewayModel): number {
  const id = model.id.toLowerCase()
  let score = 0
  if (id.includes('deepseek')) score += 40
  if (model.grade === 2) score += 30
  else if (model.grade === 3) score += 20
  if (id.includes('flash')) score += 10
  return score
}

export function pickDefaultModel(
  models: readonly GatewayModel[],
  selectedIds: readonly string[],
  preferred = '',
): string | undefined {
  const selected = new Set(selectedIds)
  if (preferred && selected.has(preferred)) return preferred
  const candidates = models.filter(model => selected.has(model.id))
  return [...candidates].sort((a, b) => modelScore(b) - modelScore(a) || a.id.localeCompare(b.id))[0]?.id
}

export function preferredGrade(group: ModelGroup): number {
  return group.grades.includes(2) ? 2 : group.grades.find(grade => grade > 0) ?? 0
}

/** Recommended selection used when the user does not choose explicitly. */
export function defaultModelSelection(models: readonly GatewayModel[], preferred = ''): { ids: string[]; defaultModel: string } {
  const groups = groupModels(models)
  const ids = groups.flatMap(group => {
    const grade = preferredGrade(group)
    if (grade === 0) return group.ids.size > 0 ? [[...group.ids.values()][0]!] : []
    const id = group.ids.get(grade)
    return id ? [id] : []
  })
  return { ids, defaultModel: pickDefaultModel(models, ids, preferred) ?? ids[0] ?? '' }
}

export function selectionFromIds(
  models: readonly GatewayModel[],
  ids: readonly string[],
  preferred = '',
): { ids: string[]; defaultModel: string } | null {
  const wanted = new Set(ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))
  if (wanted.size === 0) return null
  const available = new Set(models.map(model => model.id))
  if ([...wanted].some(id => !available.has(id))) return null
  const chosen = models.filter(model => wanted.has(model.id)).map(model => model.id)
  return { ids: chosen, defaultModel: pickDefaultModel(models, chosen, preferred) ?? chosen[0]! }
}

export function modelName(model: GatewayModel): string {
  const suffix = model.gradeSuffix
  if (!suffix || model.displayName.toLowerCase().endsWith(suffix.toLowerCase())) return model.displayName
  return `${model.displayName} ${suffix}`
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
}

/** Catalog capability metadata → input modalities. */
export function modelInput(model: Pick<GatewayModel, 'capabilities' | 'modalities'>): Array<'text' | 'image'> | undefined {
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

function isImageBaseModel(base: string): boolean {
  return base.startsWith('gpt-image-') || base.startsWith('grok-imagine-image') || base.endsWith('-image')
}

interface ModelFamily {
  prefixes: readonly string[]
  reasoning: readonly string[]
  protocol: ModelProtocol
}

const MODEL_FAMILIES: readonly ModelFamily[] = [
  { prefixes: ['claude'], reasoning: ['low', 'medium', 'high', 'xhigh', 'max'], protocol: 'anthropic-messages' },
  { prefixes: ['deepseek'], reasoning: ['low', 'high', 'max'], protocol: 'openai-completions' },
  { prefixes: ['gemini-4-hydrogen', 'gemini-4-neon'], reasoning: ['low', 'medium', 'high', 'xhigh'], protocol: 'openai-responses' },
  { prefixes: ['gemini'], reasoning: ['low', 'medium', 'high'], protocol: 'openai-responses' },
  { prefixes: ['gpt'], reasoning: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], protocol: 'openai-responses' },
  { prefixes: ['kimi', 'glm'], reasoning: ['low', 'high', 'max'], protocol: 'openai-completions' },
  { prefixes: ['minimax', 'step', 'hy4', 'mimo', 'ling'], reasoning: ['low', 'medium', 'high', 'xhigh', 'max'], protocol: 'openai-completions' },
  { prefixes: ['grok'], reasoning: ['low', 'medium', 'high', 'xhigh'], protocol: 'openai-completions' },
  { prefixes: ['muse'], reasoning: ['low', 'medium', 'high', 'xhigh', 'max'], protocol: 'openai-responses' },
]

const FALLBACK_REASONING: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

function modelFamily(baseModel: string): ModelFamily | undefined {
  const base = baseModel.trim().toLowerCase()
  return MODEL_FAMILIES.find(family => family.prefixes.some(prefix => base.startsWith(prefix)))
}

export function modelReasoningEfforts(model: Pick<GatewayModel, 'baseModel'>): false | Record<string, string | null> {
  if (isImageBaseModel(model.baseModel.trim().toLowerCase())) return false
  const levels = modelFamily(model.baseModel)?.reasoning ?? FALLBACK_REASONING
  const efforts: Record<string, string | null> = { off: null }
  for (const level of levels) efforts[level] = level
  return efforts
}

export function modelProtocol(model: Pick<GatewayModel, 'baseModel'>): ModelProtocol {
  return modelFamily(model.baseModel)?.protocol ?? 'openai-completions'
}

/** Default context window when the catalog carries no metadata. */
export const DEFAULT_CONTEXT_WINDOW = 200_000
export const DEFAULT_MAX_OUTPUT_TOKENS = 64_000

export function modelContextWindow(model: Pick<GatewayModel, 'contextWindow'>): number {
  return model.contextWindow ?? DEFAULT_CONTEXT_WINDOW
}

export function modelMaxOutputTokens(model: Pick<GatewayModel, 'maxOutputTokens'>): number {
  return model.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS
}
