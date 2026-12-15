/** Official deployment defaults shared by every GoofToken harness plugin. */

export const GOOFTOKEN_ISSUER = 'https://www.gooftoken.cloud'
export const GOOFTOKEN_GATEWAY = 'https://code.gooftoken.cloud'
export const GOOFTOKEN_SEARCH_MODEL = 'gt-search'
export const GOOFTOKEN_SEARCH_PROVIDER = 'deepseek-official'
export const GOOFTOKEN_API_KEY_NAME = 'dsh-gooftoken-plugin'

/** Official OIDC public native client ids keyed by harness id. */
export const HARNESS_CLIENT_IDS = {
  dsh: 'dsh-gooftoken-plugin',
  opencode: 'opencode-gooftoken-plugin',
  hermes: 'hermes-gooftoken-plugin',
  openclaw: 'openclaw-gooftoken-plugin',
  'openclaw-gooftoken-plugin': 'openclaw-gooftoken-plugin',
  'vscode-copilot': 'vscode-copilot-gooftoken-plugin',
  cursor: 'cursor-gooftoken-plugin',
} as const

/** Resolve a harness default client id; unknown harnesses use `<harness>-gooftoken-plugin`. */
export function clientIdForHarness(harness: string): string {
  const key = harness.trim()
  if (!key) return HARNESS_CLIENT_IDS.dsh
  if (Object.prototype.hasOwnProperty.call(HARNESS_CLIENT_IDS, key)) {
    return HARNESS_CLIENT_IDS[key as keyof typeof HARNESS_CLIENT_IDS]
  }
  return `${key}-gooftoken-plugin`
}

export const DEVICE_AUTHORIZATION_PATH = '/oidc/oauth2/device_authorization'
export const TOKEN_PATH = '/oidc/oauth2/token'
export const REVOKE_PATH = '/oidc/oauth2/revoke'
export const USERINFO_PATH = '/oidc/oauth2/userinfo'
export const PROVISION_PATH = '/api/v1/dsh/account/provision'

export const DEFAULT_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const
export const DEFAULT_INTERVAL_SECONDS = 5
export const DEFAULT_EXPIRES_IN_SECONDS = 600
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
export const USAGE_URL_TTL_MS = 5 * 60_000
export const USAGE_SNAPSHOT_TTL_MS = 30_000
export const MODELS_TTL_MS = 5 * 60_000
