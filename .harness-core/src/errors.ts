/** Error surface shared by the core service and every harness adapter. */

export type GoofTokenErrorCode =
  | 'CONFIG_INVALID'
  | 'STATE_CORRUPT'
  | 'STATE_IO'
  | 'LOGIN_REQUIRED'
  | 'LOGIN_PENDING'
  | 'LOGIN_EXPIRED'
  | 'LOGIN_DENIED'
  | 'LOGIN_CANCELLED'
  | 'OIDC_NETWORK'
  | 'OIDC_TIMEOUT'
  | 'OIDC_FAILED'
  | 'PROVISION_UNAVAILABLE'
  | 'PROVISION_UNAUTHORIZED'
  | 'PROVISION_FAILED'
  | 'PROVISION_MALFORMED'
  | 'USAGE_FAILED'
  | 'MODELS_FAILED'
  | 'SETUP_INVALID'
  | 'SETUP_FAILED'
  | 'SEARCH_FAILED'

export class GoofTokenError extends Error {
  readonly code: GoofTokenErrorCode
  readonly status?: number
  /** OAuth/OIDC protocol error code such as `authorization_pending` or `invalid_grant`. */
  readonly oauthError?: string

  constructor(
    code: GoofTokenErrorCode,
    message: string,
    options: { status?: number; oauthError?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'GoofTokenError'
    this.code = code
    this.status = options.status
    this.oauthError = options.oauthError
  }
}

export function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}
