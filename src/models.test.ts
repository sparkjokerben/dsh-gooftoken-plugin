import { describe, expect, it, vi } from 'vitest'

import {
  fetchGatewayModels,
  gradeOptionLabel,
  groupModels,
  isTextModel,
  modelOptionLabel,
  pickDefaultModel,
  type GatewayModel,
} from './models'

const MODELS: GatewayModel[] = [
  { id: 'deepseek-v4-pro-lite', baseModel: 'deepseek-v4-pro', grade: 1, gradeSuffix: '-lite', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  { id: 'deepseek-v4-pro-standard', baseModel: 'deepseek-v4-pro', grade: 2, gradeSuffix: '-standard', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  { id: 'deepseek-v4-pro-max', baseModel: 'deepseek-v4-pro', grade: 4, gradeSuffix: '-max', displayName: 'DeepSeek V4 Pro', vendor: 'deepseek' },
  { id: 'claude-sonnet-standard', baseModel: 'claude-sonnet', grade: 2, gradeSuffix: '-standard', displayName: 'Claude Sonnet', vendor: 'anthropic' },
]

describe('gateway model catalog', () => {
  it('parses additive metadata and supports the legacy shape', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      data: [
        {
          id: 'm1', model_type: 'image', display_name: 'Model One', owned_by: 'vendor', base_model: 'm', grade: 2, grade_suffix: '-standard',
          capabilities: { supports_reasoning: true }, modalities: { input: ['text', 'image'] },
        },
        { id: 'legacy' },
      ],
    }), { status: 200 })) as unknown as typeof fetch
    const models = await fetchGatewayModels('https://code.example.com', 'sk-x', { fetch: fetchImpl })
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://code.example.com/v1/models',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer sk-x' }) }),
    )
    expect(models[0]).toMatchObject({
      id: 'm1', modelType: 'image', baseModel: 'm', grade: 2, gradeSuffix: '-standard', displayName: 'Model One',
      capabilities: { supports_reasoning: true }, modalities: { input: ['text', 'image'] },
    })
    expect(models[1]).toMatchObject({ id: 'legacy', baseModel: 'legacy', grade: 0, gradeSuffix: '' })
  })

  it('treats only text and legacy untyped models as text generation models', () => {
    expect(isTextModel({ modelType: undefined })).toBe(true)
    expect(isTextModel({ modelType: 'text' })).toBe(true)
    for (const modelType of ['image', 'video', 'decision', 'embedding'] as const) {
      expect(isTextModel({ modelType })).toBe(false)
    }
  })

  it('groups by base model and grade', () => {
    const groups = groupModels(MODELS)
    expect(groups).toHaveLength(2)
    expect(groups[0]?.grades).toEqual([1, 2, 4])
    expect(modelOptionLabel(groups[0]!)).toBe('DeepSeek V4 Pro · deepseek-v4-pro')
    expect(gradeOptionLabel(2, '-standard')).toBe('档位 2（-standard）')
  })

  it('picks a preferred deepseek standard/pro model', () => {
    const ids = MODELS.map(model => model.id)
    expect(pickDefaultModel(MODELS, ids)).toBe('deepseek-v4-pro-standard')
    expect(pickDefaultModel(MODELS, ids, 'claude-sonnet-standard')).toBe('claude-sonnet-standard')
  })
})
