/** GoofToken native web search through the `gt-search` gateway model. */
import { GOOFTOKEN_SEARCH_MODEL } from './constants.js'
import { GoofTokenError, messageOf } from './errors.js'

export interface SearchResult {
  title: string
  url: string
  snippet: string
  pageAge?: string
}

export interface SearchResponse {
  query: string
  results: SearchResult[]
  observedAt: number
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

export interface SearchOptions {
  limit?: number
  fetch?: typeof fetch
  timeoutMs?: number
}

/**
 * Run one search through the gateway's DSH-native web_search adapter.
 * The gateway requires the Anthropic native web_search tool and rejects streaming.
 */
export async function searchWeb(
  gatewayBaseUrl: string,
  apiKey: string,
  query: string,
  options: SearchOptions = {},
): Promise<SearchResponse> {
  const text = query.trim()
  if (!text) throw new GoofTokenError('SEARCH_FAILED', '搜索关键词不能为空。')
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 5), 1), 20)
  const fetchImpl = options.fetch ?? globalThis.fetch
  const url = `${gatewayBaseUrl.replace(/\/+$/, '')}/v1/messages`
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: GOOFTOKEN_SEARCH_MODEL,
        max_tokens: 4096,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: `Perform a web search for the query: ${text}` }],
        }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: limit }],
        thinking: { type: 'disabled' },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    })
  } catch (error) {
    throw new GoofTokenError('SEARCH_FAILED', `GoofToken 网页搜索失败：${messageOf(error)}`, { cause: error })
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  if (!response.ok) {
    const message = isDict(payload) && isDict(payload.error)
      ? readString(payload.error.message)
      : undefined
    throw new GoofTokenError('SEARCH_FAILED', message ?? `GoofToken 网页搜索失败（HTTP ${response.status}）。`, {
      status: response.status,
    })
  }
  if (!isDict(payload) || !Array.isArray(payload.content)) {
    throw new GoofTokenError('SEARCH_FAILED', 'GoofToken 网页搜索返回了无法识别的结果。')
  }

  const results: SearchResult[] = []
  for (const block of payload.content) {
    if (!isDict(block) || block.type !== 'web_search_tool_result') continue
    const content = block.content
    if (!Array.isArray(content)) continue
    for (const item of content) {
      if (!isDict(item) || item.type !== 'web_search_result') continue
      const url = readString(item.url)
      const title = readString(item.title)
      if (!url || !title) continue
      results.push({
        title,
        url,
        snippet: readString(item.snippet) ?? '',
        pageAge: readString(item.page_age),
      })
    }
  }
  return { query: text, results, observedAt: Date.now() }
}
