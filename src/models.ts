/** GoofToken gateway model catalog (model id × quality grade). */

export interface GatewayModel {
  id: string
  baseModel: string
  grade: number
  gradeSuffix: string
  displayName: string
  vendor: string
  /** 目录能力元数据；用于推导推理档位与图片输入。 */
  capabilities?: Record<string, unknown>
  /** 目录模态元数据；input 里可能出现 image。 */
  modalities?: Record<string, unknown>
}

export interface ModelGroup {
  baseModel: string
  displayName: string
  vendor: string
  grades: number[]
  /** Callable ids keyed by grade; grade 0 means the server returned no grade metadata. */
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

/** Fetch the callable model ids visible to an API key. */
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
  if (!response.ok) {
    throw new Error(`读取 GoofToken 模型目录失败（HTTP ${response.status}）。`)
  }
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
    const id = readString(row.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const baseModel = readString(row.base_model) ?? id
    const grade = readNumber(row.grade) ?? 0
    const gradeSuffix = readString(row.grade_suffix) ?? ''
    out.push({
      id,
      baseModel,
      grade: Number.isInteger(grade) ? grade : 0,
      gradeSuffix,
      displayName: readString(row.display_name) ?? id,
      vendor: readString(row.owned_by) ?? '',
      capabilities: isDict(row.capabilities) ? row.capabilities : undefined,
      modalities: isDict(row.modalities) ? row.modalities : undefined,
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

/** Option label for one base model (unique because the base id is included). */
export function modelOptionLabel(group: ModelGroup): string {
  const name = group.displayName.trim()
  return name && name !== group.baseModel ? `${name} · ${group.baseModel}` : group.baseModel
}

/** Option label for one grade, including the actual suffix when present. */
export function gradeOptionLabel(grade: number, suffix: string): string {
  return suffix ? `档位 ${grade}（${suffix}）` : `档位 ${grade}`
}

/** Preference score used when no explicit default model is selected. */
function modelScore(model: GatewayModel): number {
  const id = model.id.toLowerCase()
  let score = 0
  if (id.includes('deepseek')) score += 40
  if (model.grade === 2) score += 30
  else if (model.grade === 3) score += 20
  if (id.includes('flash')) score += 10
  return score
}

/** Pick the default model from the user's selected ids. */
export function pickDefaultModel(models: readonly GatewayModel[], selectedIds: readonly string[], preferred = ''): string | undefined {
  const selected = new Set(selectedIds)
  if (preferred && selected.has(preferred)) return preferred
  const candidates = models.filter(model => selected.has(model.id))
  return [...candidates].sort((a, b) => modelScore(b) - modelScore(a) || a.id.localeCompare(b.id))[0]?.id
}

/** Pick the search model from the user's selected ids. */
export function pickSearchModel(models: readonly GatewayModel[], selectedIds: readonly string[], preferred = ''): string | undefined {
  if (preferred) {
    const selected = new Set(selectedIds)
    if (selected.has(preferred)) return preferred
  }
  return pickDefaultModel(models, selectedIds, '')
}
