import { DEFAULT_CONFIG, resolveConfig } from './config.js'

/** Shared fixed-config fixture for unit tests. */
export const TEST_CONFIG = resolveConfig(
  { ...DEFAULT_CONFIG, nodeName: 'test-node', webuiE2ee: false },
  {
    issuerUrl: 'https://www.example.com',
    relayUrl: 'wss://mp.example.com',
    clientId: 'dsh-gooftoken-plugin',
  },
)
