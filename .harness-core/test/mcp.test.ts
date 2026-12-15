import { PassThrough } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { runMcpServer } from '../src/mcp.js'
import { GoofTokenService } from '../src/service.js'
import { createMemoryStore } from '../src/state.js'
import { createFakeFetch } from './helpers.js'

function readLines(stream: PassThrough): Promise<unknown[]> {
  return new Promise(resolve => {
    let buffer = ''
    const out: unknown[] = []
    stream.on('data', chunk => {
      buffer += chunk.toString()
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) out.push(JSON.parse(line))
        index = buffer.indexOf('\n')
      }
    })
    stream.on('end', () => resolve(out))
  })
}

describe('MCP stdio server', () => {
  it('handshakes, lists tools and calls models/usage', async () => {
    const fake = createFakeFetch({})
    const state = createMemoryStore({
      version: 1,
      credential: { source: 'auto', value: 'sk-test', gatewayBaseUrl: 'https://gateway.test', configuredAt: 1 },
    })
    const service = new GoofTokenService({
      harness: 'test', store: state, fetch: fake.fetch, sleep: async () => undefined,
      config: { issuerUrl: 'https://issuer.test', gatewayUrl: 'https://gateway.test' },
    })
    const input = new PassThrough()
    const output = new PassThrough()
    const lines = readLines(output)
    const server = runMcpServer({ service, name: 'gooftoken-test', version: '0.1.0', input, output })
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'gooftoken_models', arguments: {} } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'gooftoken_usage', arguments: {} } })}\n`)
    input.end()
    await server
    output.end()
    const messages = await lines
    expect(messages).toHaveLength(4)
    const init = messages[0] as { result: { serverInfo: { name: string } } }
    expect(init.result.serverInfo.name).toBe('gooftoken-test')
    const list = messages[1] as { result: { tools: Array<{ name: string }> } }
    expect(list.result.tools.map(tool => tool.name)).toContain('gooftoken_web_search')
    const models = messages[2] as { result: { content: Array<{ text: string }> } }
    expect(models.result.content[0]?.text).toContain('deepseek-v4.1-pro-standard')
    const usage = messages[3] as { result: { content: Array<{ text: string }> } }
    expect(usage.result.content[0]?.text).toContain('每周窗口')
  })
})
