/** Deployment configuration with official defaults and loopback-only overrides. */
import {
  clientIdForHarness,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_SCOPES,
  GOOFTOKEN_GATEWAY,
  GOOFTOKEN_ISSUER,
} from './constants.js'
import { GoofTokenError } from './errors.js'

export interface ConfigOverrides {
  /** Harness id used for the default OIDC client id; defaults to `dsh`. */
  harness?: string
  issuerUrl?: string
  gatewayUrl?: string
  clientId?: string
  scopes?: readonly string[]
  requestTimeoutMs?: number
}

function nonEmpty(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text ? text : undefined
}

function isLoopbackHostname(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '')
  return value === 'localhost' || value === '::1' || value === '0:0:0:0:0:0:0:1' || /^127(?:\.\d{1,3}){3}$/.test(value)
}

function readUrl(raw: string | undefined, code: 'issuerUrl' | 'gatewayUrl'): string {
  const text = nonEmpty(raw)
  if (!text) return code === 'issuerUrl' ? GOOFTOKEN_ISSUER : GOOFTOKEN_GATEWAY
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new GoofTokenError('CONFIG_INVALID', `${code} 必须是绝对 URL`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new GoofTokenError('CONFIG_INVALID', `${code} 必须使用 http 或 https`)
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    throw new GoofTokenError('CONFIG_INVALID', `${code} 只有 loopback 可以使用 http`)
  }
  return text.replace(/\/+$/, '')
}

/** Resolve config from explicit overrides, env vars and official defaults. */
export function resolveConfig(overrides: ConfigOverrides = {}): import('./types.js').GoofTokenConfig {
  const issuerUrl = readUrl(
    overrides.issuerUrl ?? process.env.GOOFTOKEN_ISSUER,
    'issuerUrl',
  )
  const gatewayUrl = readUrl(
    overrides.gatewayUrl ?? process.env.GOOFTOKEN_GATEWAY,
    'gatewayUrl',
  )
  const clientId = nonEmpty(overrides.clientId)
    ?? nonEmpty(process.env.GOOFTOKEN_CLIENT_ID)
    ?? clientIdForHarness(nonEmpty(overrides.harness) ?? 'dsh')
  const scopes = (overrides.scopes ?? DEFAULT_SCOPES).map(scope => scope.trim()).filter(Boolean)
  if (scopes.length === 0) throw new GoofTokenError('CONFIG_INVALID', 'scopes 不能为空')
  const requestTimeoutMs = overrides.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw new GoofTokenError('CONFIG_INVALID', 'requestTimeoutMs 必须为正数')
  }
  return { issuerUrl, gatewayUrl, clientId, scopes: [...scopes], requestTimeoutMs }
}

export function stateRoot(): string {
  const base = process.env.GOOFTOKEN_HOME?.trim()
  if (base) return base
  const home = process.env.HOME?.trim() || process.env.USERPROFILE?.trim()
  return home ? `${home.replace(/[\\/]+$/, '')}/.gooftoken` : '.gooftoken'
}

/** Default per-harness state path, overridable through GOOFTOKEN_STATE. */
export function defaultStatePath(harness: string): string {
  const explicit = process.env.GOOFTOKEN_STATE?.trim()
  if (explicit) return explicit
  return `${stateRoot()}/${harness}/state.json`
}
