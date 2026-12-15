/** Fixed official GoofToken deployment addresses and identifiers. */
import { clientIdForHarness } from '../../gooftoken-harness-core/src/constants.js'

export {
  GOOFTOKEN_GATEWAY,
  GOOFTOKEN_ISSUER,
  GOOFTOKEN_SEARCH_MODEL,
  GOOFTOKEN_SEARCH_PROVIDER,
} from '../../gooftoken-harness-core/src/constants.js'

export const GOOFTOKEN_RELAY = 'wss://mp.goof.com.cn'
export const GOOFTOKEN_OIDC_CLIENT_ID = clientIdForHarness('dsh')
/** 旧版单 provider；新配置按协议拆分后仅用于清理与回显。 */
export const GOOFTOKEN_LEGACY_PROVIDER_ID = 'gooftoken'
export const GOOFTOKEN_CREDENTIAL_REF = 'GOOFTOKEN_API_KEY'
export const GOOFTOKEN_API_KEY_NAME = GOOFTOKEN_OIDC_CLIENT_ID
export const GOOFTOKEN_CONTROL_PATH = '/api/dsh-gooftoken-plugin/control'
export const GOOFTOKEN_EVENTS_PATH = '/api/dsh-gooftoken-plugin/events'
export const GOOFTOKEN_COMMAND = 'gt'
export const GOOFTOKEN_PACKAGE = '@gooftoken/dsh-gooftoken-plugin'
