/** Minimal MCP stdio server exposing GoofToken account, quota, catalog and search tools. */
import { createInterface } from 'node:readline'

import { messageOf } from './errors.js'
import { formatLoginChallenge, formatModelCatalog, formatSearchResults, formatStatus, formatUsage } from './format.js'
import { GoofTokenService } from './service.js'
import type { LoginPoll } from './types.js'

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  handler: (args: Record<string, unknown>) => Promise<string>
}

export interface McpServerOptions {
  service: GoofTokenService
  name: string
  version: string
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
}

function textContent(text: string): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text }] }
}

function toolError(text: string): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  return { content: [{ type: 'text', text }], isError: true }
}

function asArgs(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function numberArg(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

function boolArg(args: Record<string, unknown>, key: string): boolean {
  return args[key] === true
}

function createTools(service: GoofTokenService): ToolDefinition[] {
  return [
    {
      name: 'gooftoken_status',
      description: '查看 GoofToken 登录状态、账号、已保存 Key 与已选模型。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async handler() {
        return formatStatus(await service.status()).join('\n')
      },
    },
    {
      name: 'gooftoken_login',
      description: '开始 GoofToken 设备授权登录，返回授权链接与验证码。用户确认后调用 gooftoken_login_check。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async handler() {
        const challenge = await service.beginLogin()
        return formatLoginChallenge(challenge).join('\n')
      },
    },
    {
      name: 'gooftoken_login_check',
      description: '检查设备授权是否完成；成功后自动获取 AI API Key。',
      inputSchema: {
        type: 'object',
        properties: {
          wait_seconds: { type: 'number', description: '最多等待秒数，默认 0，最大 60' },
        },
        additionalProperties: false,
      },
      async handler(args) {
        const waitMs = Math.min(Math.max(numberArg(args, 'wait_seconds', 0), 0), 60) * 1000
        const deadline = Date.now() + waitMs
        let last: LoginPoll = await service.pollLogin()
        while (last.status === 'pending' && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, Math.min(last.status === 'pending' ? last.challenge.intervalMs : 1_000, Math.max(deadline - Date.now(), 0))))
          last = await service.pollLogin()
        }
        if (last.status === 'authorized') {
          const credentials = await service.ensureCredentials()
          const status = await service.status()
          return [
            'GoofToken 登录成功。',
            `Key 来源：${credentials.source === 'auto' ? '自动签发' : '手动'}`,
            ...formatStatus(status),
          ].join('\n')
        }
        if (last.status === 'pending') {
          return `等待用户在浏览器中确认。授权页：${last.challenge.authorizationUrl}\n验证码：${last.challenge.userCode}`
        }
        return `登录未完成：${last.message}`
      },
    },
    {
      name: 'gooftoken_usage',
      description: '查询 GoofToken 订阅额度、5 小时剩余、周/月窗口与按量余额。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async handler() {
        return formatUsage(await service.usage()).join('\n')
      },
    },
    {
      name: 'gooftoken_models',
      description: '列出 GoofToken 可调用模型与档位；调用 ID 可直接用于 harness 的模型配置。',
      inputSchema: {
        type: 'object',
        properties: {
          selected_only: { type: 'boolean', description: '只返回当前已选模型' },
        },
        additionalProperties: false,
      },
      async handler(args) {
        const [catalog, state] = await Promise.all([service.models(), service.getState()])
        const models = boolArg(args, 'selected_only') && state.selection
          ? catalog.filter(model => state.selection!.ids.includes(model.id))
          : catalog
        return formatModelCatalog(models, state.selection).join('\n')
      },
    },
    {
      name: 'gooftoken_web_search',
      description: '使用 GoofToken 的 gt-search 搜索网页，返回标题、链接与摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          limit: { type: 'number', description: '结果条数，默认 5，最大 20' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      async handler(args) {
        const query = stringArg(args, 'query')
        if (!query.trim()) throw new Error('query 不能为空')
        return formatSearchResults(await service.search(query, numberArg(args, 'limit', 5)))
      },
    },
    {
      name: 'gooftoken_logout',
      description: '退出 GoofToken 并清理本机凭据。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async handler() {
        await service.logout()
        return '已退出 GoofToken 并清理本机凭据。'
      },
    },
  ]
}

function writeMessage(output: NodeJS.WritableStream, message: unknown): void {
  output.write(`${JSON.stringify(message)}\n`)
}

export async function runMcpServer(options: McpServerOptions): Promise<void> {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const tools = createTools(options.service)
  const toolMap = new Map(tools.map(tool => [tool.name, tool]))
  const lines = createInterface({ input, crlfDelay: Infinity })

  const handle = async (request: JsonRpcRequest): Promise<void> => {
    const id = request.id ?? null
    const method = request.method ?? ''
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return
    if (typeof request.id === 'undefined' && method.startsWith('notifications/')) return

    if (method === 'initialize') {
      const requested = request.params?.protocolVersion
      const protocolVersion = typeof requested === 'string' ? requested : '2025-06-18'
      writeMessage(output, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: options.name, version: options.version },
        },
      })
      return
    }

    if (method === 'ping') {
      writeMessage(output, { jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/list') {
      writeMessage(output, {
        jsonrpc: '2.0',
        id,
        result: {
          tools: tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        },
      })
      return
    }

    if (method === 'tools/call') {
      const toolName = typeof request.params?.name === 'string' ? request.params.name : ''
      const tool = toolMap.get(toolName)
      if (!tool) {
        writeMessage(output, { jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具：${toolName}` } })
        return
      }
      try {
        const text = await tool.handler(asArgs(request.params?.arguments))
        writeMessage(output, { jsonrpc: '2.0', id, result: textContent(text) })
      } catch (error) {
        writeMessage(output, { jsonrpc: '2.0', id, result: toolError(messageOf(error)) })
      }
      return
    }

    writeMessage(output, { jsonrpc: '2.0', id, error: { code: -32601, message: `不支持的方法：${method}` } })
  }

  for await (const line of lines) {
    const text = line.trim()
    if (!text) continue
    let request: JsonRpcRequest
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
      request = parsed as JsonRpcRequest
    } catch {
      writeMessage(output, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } })
      continue
    }
    await handle(request).catch((error: unknown) => {
      if (typeof request.id !== 'undefined') {
        writeMessage(output, { jsonrpc: '2.0', id: request.id, error: { code: -32603, message: messageOf(error) } })
      }
    })
  }
}
