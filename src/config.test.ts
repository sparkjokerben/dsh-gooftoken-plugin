import { describe, expect, it } from 'vitest'

import {
  Config,
  ConfigError,
  DEFAULT_CONFIG,
  DEFAULT_NODE_NAME,
  resolveConfig,
  resolveDomain,
} from './config'

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (err) {
    return (err as ConfigError).code
  }
  return undefined
}

describe('resolveConfig', () => {
  it('uses the official deployment by default', () => {
    const resolved = resolveConfig(Config({}))
    expect(resolved.issuerUrl).toBe('https://www.gooftoken.cn')
    expect(resolved.relayUrl).toBe('wss://mp.goof.com.cn')
    expect(resolved.clientId).toBe('dsh-gooftoken-plugin')
    expect(resolved.gatewayFallback).toBe('https://code.gooftoken.cn')
  })

  it('exposes loopback address overrides for local integration', () => {
    const defaults = Config({})
    expect(defaults.issuerUrl).toBe('')
    expect(defaults.relayUrl).toBe('')
    expect(defaults.gatewayUrl).toBe('')
    expect(defaults.clientId).toBe('')
    expect(defaults).not.toHaveProperty('domain')
    expect(defaults).not.toHaveProperty('webui')
    expect(defaults).not.toHaveProperty('webUiEnabled')
    expect(Config({ issuerUrl: 'http://localhost:8080' }).issuerUrl).toBe('http://localhost:8080')
  })

  it('accepts loopback config overrides', () => {
    const resolved = resolveConfig({
      ...DEFAULT_CONFIG,
      issuerUrl: 'http://localhost:8080/',
      relayUrl: 'ws://127.0.0.1:8787/',
      gatewayUrl: 'http://127.0.0.1:8082/',
      clientId: 'dsh-test',
    })
    expect(resolved.issuerUrl).toBe('http://localhost:8080')
    expect(resolved.relayUrl).toBe('ws://127.0.0.1:8787')
    expect(resolved.gatewayFallback).toBe('http://127.0.0.1:8082')
    expect(resolved.clientId).toBe('dsh-test')
  })

  it('rejects non-loopback config overrides', () => {
    expect(codeOf(() => resolveConfig({ ...DEFAULT_CONFIG, issuerUrl: 'https://www.example.com' }))).toBe(
      'REMOTE_CONFIG_INVALID_ISSUER',
    )
    expect(codeOf(() => resolveConfig({ ...DEFAULT_CONFIG, relayUrl: 'wss://mp.example.com' }))).toBe(
      'REMOTE_CONFIG_INVALID_RELAY',
    )
    expect(codeOf(() => resolveConfig({ ...DEFAULT_CONFIG, gatewayUrl: 'https://code.example.com' }))).toBe(
      'REMOTE_CONFIG_INVALID_GATEWAY',
    )
  })

  it('enables WebUI E2EE and notifications by default', () => {
    const defaults = resolveConfig(DEFAULT_CONFIG)
    expect(defaults.webuiE2ee).toBe(true)
    expect(defaults.notifyOnTurnEnd).toBe(true)
    expect(defaults.notifyOnApproval).toBe(true)
    expect(defaults.modelProtocol).toBe('anthropic-messages')
  })

  it('honours explicit false flags and protocol/model preferences', () => {
    const resolved = resolveConfig({
      ...DEFAULT_CONFIG,
      webuiE2ee: false,
      notifyOnTurnEnd: false,
      notifyOnApproval: false,
      modelProtocol: 'openai-completions',
      defaultModel: 'deepseek-v4-pro-standard',
      searchModel: 'deepseek-v4-flash-standard',
    })
    expect(resolved.webuiE2ee).toBe(false)
    expect(resolved.notifyOnTurnEnd).toBe(false)
    expect(resolved.notifyOnApproval).toBe(false)
    expect(resolved.modelProtocol).toBe('openai-completions')
    expect(resolved.defaultModel).toBe('deepseek-v4-pro-standard')
    expect(resolved.searchModel).toBe('deepseek-v4-flash-standard')
  })

  it('defaults the host display name to DeepSeek Harness', () => {
    expect(DEFAULT_NODE_NAME).toBe('DeepSeek Harness')
    expect(resolveConfig(Config({})).nodeName).toBe('DeepSeek Harness')
  })

  it('prefers an explicit nodeName and trims it', () => {
    expect(resolveConfig({ ...Config({}), nodeName: '  我的 Mac  ' }).nodeName).toBe('我的 Mac')
  })

  it('accepts internal loopback overrides for local integration', () => {
    const resolved = resolveConfig(DEFAULT_CONFIG, {
      issuerUrl: 'http://localhost:8080/',
      relayUrl: 'ws://127.0.0.1:8787/',
      gatewayFallback: 'http://127.0.0.1:8082/',
      clientId: 'dsh-test',
    })
    expect(resolved.issuerUrl).toBe('http://localhost:8080')
    expect(resolved.relayUrl).toBe('ws://127.0.0.1:8787')
    expect(resolved.gatewayFallback).toBe('http://127.0.0.1:8082')
    expect(resolved.clientId).toBe('dsh-test')
  })

  it('rejects insecure non-loopback overrides and wrong protocols', () => {
    expect(codeOf(() => resolveConfig(DEFAULT_CONFIG, { issuerUrl: 'http://www.example.com' }))).toBe(
      'REMOTE_CONFIG_INVALID_ISSUER',
    )
    expect(codeOf(() => resolveConfig(DEFAULT_CONFIG, { relayUrl: 'https://mp.example.com' }))).toBe(
      'REMOTE_CONFIG_INVALID_RELAY',
    )
    expect(codeOf(() => resolveConfig(DEFAULT_CONFIG, { gatewayFallback: 'ftp://code.example.com' }))).toBe(
      'REMOTE_CONFIG_INVALID_GATEWAY',
    )
  })

  it('derives the grant domain from the issuer', () => {
    expect(resolveDomain('https://www.example.com:8443')).toBe('www.example.com:8443')
  })
})
