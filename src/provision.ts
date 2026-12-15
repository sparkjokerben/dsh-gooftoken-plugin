/** Server-issued GoofToken AI API key provisioning; shared protocol lives in the harness core. */
import { GoofTokenError } from '../../gooftoken-harness-core/src/errors.js'
import {
  provisionAccount as coreProvisionAccount,
  type ProvisionResult,
} from '../../gooftoken-harness-core/src/provision.js'
import type { Grant } from './credentials.js'

export type {
  ProvisionedAccount,
  ProvisionedKey,
  ProvisionResult,
} from '../../gooftoken-harness-core/src/provision.js'

export type ProvisionErrorCode =
  | 'PROVISION_UNSUPPORTED'
  | 'PROVISION_UNAUTHORIZED'
  | 'PROVISION_RATE_LIMITED'
  | 'PROVISION_FAILED'
  | 'PROVISION_MALFORMED'

export class ProvisionError extends Error {
  readonly code: ProvisionErrorCode
  readonly status?: number

  constructor(code: ProvisionErrorCode, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ProvisionError'
    this.code = code
    this.status = options.status
  }
}

function asProvisionError(error: unknown): ProvisionError {
  if (error instanceof ProvisionError) return error
  if (error instanceof GoofTokenError) {
    switch (error.code) {
      case 'PROVISION_UNAVAILABLE':
        return new ProvisionError('PROVISION_UNSUPPORTED', '当前 GoofToken 服务端未启用一键配置接口，请手动填写 AI API Key。', {
          status: error.status ?? 404,
          cause: error,
        })
      case 'PROVISION_UNAUTHORIZED':
        return new ProvisionError('PROVISION_UNAUTHORIZED', '登录已失效，请在「若智词元」面板重新登录后再试。', {
          status: error.status ?? 401,
          cause: error,
        })
      case 'PROVISION_MALFORMED':
        return new ProvisionError('PROVISION_MALFORMED', error.message, { status: error.status, cause: error })
      case 'PROVISION_FAILED':
        if (error.status === 429) {
          return new ProvisionError('PROVISION_RATE_LIMITED', '一键配置请求过于频繁，请稍后再试。', {
            status: 429,
            cause: error,
          })
        }
        return new ProvisionError('PROVISION_FAILED', error.message, { status: error.status, cause: error })
      default:
        return new ProvisionError('PROVISION_FAILED', error.message, { status: error.status, cause: error })
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return new ProvisionError('PROVISION_FAILED', message, { cause: error })
}

/** Exchange a valid OIDC grant for the account's dedicated AI API key. */
export async function provisionAccount(
  grant: Grant,
  options: { fetch?: typeof fetch; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ProvisionResult> {
  try {
    return await coreProvisionAccount(grant, options)
  } catch (error) {
    throw asProvisionError(error)
  }
}
