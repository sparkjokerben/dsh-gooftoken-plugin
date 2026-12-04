/** Plugin configuration with official deployment defaults and loopback overrides. */
import z from '@deepseek-ai/schemastery'

import {
  GOOFTOKEN_GATEWAY,
  GOOFTOKEN_ISSUER,
  GOOFTOKEN_OIDC_CLIENT_ID,
  GOOFTOKEN_RELAY,
} from './constants.js'

/** Logger surface shared by the Host modules. */
export type Logger = Pick<Console, 'debug' | 'info' | 'warn' | 'error'>

/** Protocol used to reach the GoofToken model gateway. */
export type ModelProtocol = 'anthropic-messages' | 'openai-completions'

export interface Config {
  enabled: boolean
  /** Loopback override for local integration; empty keeps the official issuer. */
  issuerUrl?: string
  /** Loopback override for local integration; empty keeps the official relay. */
  relayUrl?: string
  /** Loopback override for local integration; empty keeps the official gateway. */
  gatewayUrl?: string
  /** OIDC client id override for local integration. */
  clientId?: string
  nodeName?: string
  notifyOnTurnEnd: boolean
  notifyOnApproval: boolean
  /** WebUI data-plane E2EE (HTTP body / WS messages); failures fall back to plaintext. */
  webuiE2ee: boolean
  modelProtocol: ModelProtocol
  defaultModel?: string
  searchModel?: string
}

/** Schemastery configuration; field names match {@link Config}. */
export const Config = z.object({
  enabled: z.boolean().default(true),
  issuerUrl: z.string().default(''),
  relayUrl: z.string().default(''),
  gatewayUrl: z.string().default(''),
  clientId: z.string().default(''),
  nodeName: z.string().default(''),
  notifyOnTurnEnd: z.boolean().default(true),
  notifyOnApproval: z.boolean().default(true),
  webuiE2ee: z.boolean().default(true),
  modelProtocol: z.union(['anthropic-messages', 'openai-completions'] as const).default('anthropic-messages'),
  defaultModel: z.string().default(''),
  searchModel: z.string().default(''),
})

/** Defaults used by callers that pass no configuration object. */
export const DEFAULT_CONFIG: Config = {
  enabled: true,
  issuerUrl: '',
  relayUrl: '',
  gatewayUrl: '',
  clientId: '',
  nodeName: '',
  notifyOnTurnEnd: true,
  notifyOnApproval: true,
  webuiE2ee: true,
  modelProtocol: 'anthropic-messages',
  defaultModel: '',
  searchModel: '',
}

export interface ResolvedConfig {
  issuerUrl: string
  relayUrl: string
  clientId: string
  gatewayFallback: string
  nodeName: string
  notifyOnTurnEnd: boolean
  notifyOnApproval: boolean
  webuiE2ee: boolean
  modelProtocol: ModelProtocol
  defaultModel: string
  searchModel: string
}

/** Optional internal overrides used by tests and internal callers. */
export interface AddressOverrides {
  issuerUrl?: string
  relayUrl?: string
  clientId?: string
  gatewayFallback?: string
}

/** Default host display name; `/gt remote name` can override it. */
export const DEFAULT_NODE_NAME = 'DeepSeek Harness'

export type ConfigErrorCode = 'REMOTE_CONFIG_INVALID_ISSUER' | 'REMOTE_CONFIG_INVALID_RELAY' | 'REMOTE_CONFIG_INVALID_GATEWAY'

export class ConfigError extends Error {
  readonly code: ConfigErrorCode

  constructor(code: ConfigErrorCode, message: string) {
    super(message)
    this.name = 'ConfigError'
    this.code = code
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text ? text : undefined
}

function isLoopbackHostname(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '')
  return value === 'localhost' || value === '::1' || value === '0:0:0:0:0:0:0:1' || /^127(?:\.\d{1,3}){3}$/.test(value)
}

function normalizeHttp(raw: string, code: ConfigErrorCode): string {
  const text = raw.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ConfigError(code, 'URL must be absolute')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ConfigError(code, 'URL must use http or https')
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    throw new ConfigError(code, 'URL must use https unless it points at loopback')
  }
  return text
}

function isLoopbackUrl(raw: string): boolean {
  try {
    return isLoopbackHostname(new URL(raw).hostname)
  } catch {
    return false
  }
}

function normalizeRelay(raw: string): string {
  const text = raw.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ConfigError('REMOTE_CONFIG_INVALID_RELAY', 'relay URL must be absolute')
  }
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
    throw new ConfigError('REMOTE_CONFIG_INVALID_RELAY', 'relay URL must use ws or wss')
  }
  if (url.protocol === 'ws:' && !isLoopbackHostname(url.hostname)) {
    throw new ConfigError('REMOTE_CONFIG_INVALID_RELAY', 'relay URL must use wss unless it points at loopback')
  }
  return text
}

/** Resolve configuration: official addresses by default, loopback overrides for local integration. */
export function resolveConfig(
  config: Config = DEFAULT_CONFIG,
  overrides: AddressOverrides = {},
): ResolvedConfig {
  const issuerOverride = nonEmpty(config.issuerUrl)
  const relayOverride = nonEmpty(config.relayUrl)
  const gatewayOverride = nonEmpty(config.gatewayUrl)
  const issuerInternal = nonEmpty(overrides.issuerUrl)
  const relayInternal = nonEmpty(overrides.relayUrl)
  const gatewayInternal = nonEmpty(overrides.gatewayFallback)

  const issuerUrl = normalizeHttp(issuerInternal ?? issuerOverride ?? GOOFTOKEN_ISSUER, 'REMOTE_CONFIG_INVALID_ISSUER')
  const relayUrl = normalizeRelay(relayInternal ?? relayOverride ?? GOOFTOKEN_RELAY)
  const gatewayFallback = normalizeHttp(gatewayInternal ?? gatewayOverride ?? GOOFTOKEN_GATEWAY, 'REMOTE_CONFIG_INVALID_GATEWAY')

  // Public config is for local integration only; tests may still pass trusted
  // AddressOverrides for arbitrary fixture domains.
  if (issuerInternal === undefined && issuerOverride !== undefined && issuerUrl !== GOOFTOKEN_ISSUER && !isLoopbackUrl(issuerUrl)) {
    throw new ConfigError('REMOTE_CONFIG_INVALID_ISSUER', 'issuerUrl override must point at loopback for local integration')
  }
  if (relayInternal === undefined && relayOverride !== undefined && relayUrl !== GOOFTOKEN_RELAY && !isLoopbackUrl(relayUrl)) {
    throw new ConfigError('REMOTE_CONFIG_INVALID_RELAY', 'relayUrl override must point at loopback for local integration')
  }
  if (gatewayInternal === undefined && gatewayOverride !== undefined && gatewayFallback !== GOOFTOKEN_GATEWAY && !isLoopbackUrl(gatewayFallback)) {
    throw new ConfigError('REMOTE_CONFIG_INVALID_GATEWAY', 'gatewayUrl override must point at loopback for local integration')
  }

  return {
    issuerUrl,
    relayUrl,
    clientId: nonEmpty(overrides.clientId) ?? nonEmpty(config.clientId) ?? GOOFTOKEN_OIDC_CLIENT_ID,
    gatewayFallback,
    nodeName: nonEmpty(config.nodeName) ?? DEFAULT_NODE_NAME,
    notifyOnTurnEnd: config.notifyOnTurnEnd !== false,
    notifyOnApproval: config.notifyOnApproval !== false,
    webuiE2ee: config.webuiE2ee !== false,
    modelProtocol: config.modelProtocol === 'openai-completions' ? 'openai-completions' : 'anthropic-messages',
    defaultModel: nonEmpty(config.defaultModel) ?? '',
    searchModel: nonEmpty(config.searchModel) ?? '',
  }
}

/** Derive the deployment host recorded with a grant. */
export function resolveDomain(issuerUrl: string): string {
  try {
    return new URL(issuerUrl).host
  } catch {
    return issuerUrl
  }
}
