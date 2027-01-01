import { DEFAULT_CONFIG, resolveConfig } from './config.js'

export const TEST_CONFIG = resolveConfig(
  { ...DEFAULT_CONFIG, nodeName: 'test-node', webuiE2ee: false },
  {
    issuerUrl: 'https://www.example.com',
    relayUrl: 'wss://mp.example.com',
    clientId: 'dsh-gooftoken-plugin',
  },
)
