import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'

import type { Logger } from './config'
import {
  createCredentialStore,
  type AccountRecord,
  type DeviceIdentity,
  type Grant,
} from './credentials'

const LOG: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const GRANT: Grant = {
  issuer: 'https://www.example.com',
  relay: 'wss://mp.example.com',
  clientId: 'dsh-gooftoken-plugin',
  nodeId: 'node-1',
  accessToken: 'at_1',
  refreshToken: 'ort_1',
  expiresAt: 1_700_000_000_000,
  domain: 'example.com',
}

const IDENTITY: DeviceIdentity = {
  bundle: {
    keyId: 'kid',
    ikSignPub: 'ikSignPub',
    ikDhPub: 'ikDhPub',
    spkPub: 'spkPub',
    spkSig: 'spkSig',
  },
  privateKeys: {
    ikSignPriv: 'ikSignPriv',
    ikDhPriv: 'ikDhPriv',
    spkPriv: 'spkPriv',
  },
}

const ACCOUNT: AccountRecord = {
  userId: 7,
  email: 'user@example.com',
  name: 'User',
  tierCode: 'pro',
  keyId: 12,
  keyName: 'dsh-gooftoken-plugin',
  keySource: 'auto',
  gatewayBaseUrl: 'https://code.example.com',
  providerId: 'gooftoken',
  model: 'deepseek-v4-pro-standard',
  searchConfigured: true,
  configuredAt: 1_700_000_000_000,
}

function assertJsonSafe(value: unknown, path = 'payload'): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertJsonSafe(entry, `${path}[${index}]`))
    return
  }
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, nested] of Object.entries(value)) assertJsonSafe(nested, `${path}.${key}`)
    return
  }
  throw new Error(`${path} is not JSON-safe: ${String(value)}`)
}

function fakeContext(credentials: unknown): Context {
  return {
    get: (serviceName: string) => (serviceName === 'credentials' ? credentials : undefined),
  } as unknown as Context
}

function memoryProvider(initial?: unknown) {
  let record = initial
  const calls: string[] = []
  return {
    calls,
    provider: {
      async readRecord(key: string) {
        calls.push(`read:${key}`)
        return record
      },
      async modifyRecord(key: string, mutate: (current: unknown) => Promise<unknown>) {
        calls.push(`modify:${key}`)
        const next = await mutate(record)
        if (next !== undefined) record = next
        return record
      },
      async deleteRecord(key: string) {
        calls.push(`delete:${key}`)
        record = undefined
      },
    },
    get record() {
      return record
    },
  }
}

describe('credential record store', () => {
  it('requires the host credentials service', () => {
    expect(() => createCredentialStore(fakeContext(undefined), LOG)).toThrowError(
      expect.objectContaining({ code: 'REMOTE_CREDENTIALS_UNAVAILABLE' }),
    )
  })

  it('round-trips grant, identity, pins, node name and account', async () => {
    const memory = memoryProvider()
    const store = createCredentialStore(fakeContext(memory.provider), LOG)
    await store.saveGrant(GRANT)
    await store.saveIdentity(IDENTITY)
    await store.setPin('peer-1', 'hash-1')
    await store.saveNodeName('我的 Mac')
    await store.saveAccount(ACCOUNT)

    expect(memory.record).toMatchObject({ kind: 'grant' })
    assertJsonSafe((memory.record as { payload: unknown }).payload)
    expect((memory.record as { payload: unknown }).payload).toMatchObject({
      grant: { accessToken: 'at_1' },
      identity: { bundle: { keyId: 'kid' } },
      pins: { 'peer-1': 'hash-1' },
      nodeName: '我的 Mac',
      account: { keySource: 'auto', model: 'deepseek-v4-pro-standard', searchConfigured: true },
    })
    expect(memory.calls).toContain('modify:dsh-gooftoken-plugin/state')

    expect(await store.load()).toEqual({
      grant: GRANT,
      identity: IDENTITY,
      pins: { 'peer-1': 'hash-1' },
      nodeName: '我的 Mac',
      account: ACCOUNT,
    })

    await store.clearPin('peer-1')
    await store.saveNodeName(undefined)
    await store.clearAccount()
    const state = await store.load()
    expect(state.pins).toEqual({})
    expect(state.nodeName).toBeUndefined()
    expect(state.account).toBeUndefined()
  })

  it('updateGrant replaces, clears and keeps the grant inside one record mutation', async () => {
    const memory = memoryProvider()
    const store = createCredentialStore(fakeContext(memory.provider), LOG)
    await store.saveGrant(GRANT)
    await store.saveIdentity(IDENTITY)
    await store.setPin('peer-1', 'hash-1')
    await store.saveNodeName('我的 Mac')
    await store.saveAccount(ACCOUNT)
    await store.savePrefs({ remoteEnabled: false, autoShare: true, notifyOnTurnEnd: true, notifyOnApproval: true })

    const nextGrant = { ...GRANT, accessToken: 'at_2', refreshToken: 'ort_2' }
    const seen: Array<Grant | undefined> = []
    expect(
      await store.updateGrant(async (current) => {
        seen.push(current)
        return nextGrant
      }),
    ).toEqual(nextGrant)
    expect(seen).toEqual([GRANT])
    expect((await store.load()).grant).toEqual(nextGrant)

    const beforeKeep = memory.record
    expect(
      await store.updateGrant(async (current) => {
        expect(current).toEqual(nextGrant)
        return undefined
      }),
    ).toEqual(nextGrant)
    expect(memory.record).toBe(beforeKeep)

    expect(await store.updateGrant(async () => null)).toBeUndefined()
    expect(memory.record).toMatchObject({ kind: 'grant' })
    const state = await store.load()
    expect(state.grant).toBeUndefined()
    expect(state.identity).toEqual(IDENTITY)
    expect(state.pins).toEqual({ 'peer-1': 'hash-1' })
    expect(state.nodeName).toBe('我的 Mac')
    expect(state.account).toEqual(ACCOUNT)
    expect(state.prefs).toEqual({
      remoteEnabled: false,
      autoShare: true,
      notifyOnTurnEnd: true,
      notifyOnApproval: true,
    })
  })

  it('updateGrant leaves an absent record untouched', async () => {
    const memory = memoryProvider()
    const store = createCredentialStore(fakeContext(memory.provider), LOG)
    let seen: Grant | undefined = GRANT
    expect(
      await store.updateGrant(async (current) => {
        seen = current
        return undefined
      }),
    ).toBeUndefined()
    expect(seen).toBeUndefined()
    expect(memory.record).toBeUndefined()
  })

  it('clears the whole record on logout', async () => {
    const memory = memoryProvider()
    const store = createCredentialStore(fakeContext(memory.provider), LOG)
    await store.saveGrant(GRANT)
    await store.clear()
    expect(memory.record).toBeUndefined()
    expect(memory.calls).toContain('delete:dsh-gooftoken-plugin/state')
    expect(await store.load()).toEqual({ pins: {} })
  })

  it('rejects a foreign record tag and an invalid account source', async () => {
    const foreign = memoryProvider({ kind: 'api-key', key: 'sk-x' })
    await expect(createCredentialStore(fakeContext(foreign.provider), LOG).load()).rejects.toMatchObject({
      code: 'REMOTE_CREDENTIALS_CORRUPT',
    })
    const badAccount = memoryProvider({ kind: 'grant', payload: { pins: {}, account: { keySource: 'nope' } } })
    await expect(createCredentialStore(fakeContext(badAccount.provider), LOG).load()).rejects.toMatchObject({
      code: 'REMOTE_CREDENTIALS_CORRUPT',
    })
    const badSearch = memoryProvider({ kind: 'grant', payload: { pins: {}, account: { searchConfigured: 'yes' } } })
    await expect(createCredentialStore(fakeContext(badSearch.provider), LOG).load()).rejects.toMatchObject({
      code: 'REMOTE_CREDENTIALS_CORRUPT',
    })
  })

  it('maps the legacy searchModel field to searchConfigured', async () => {
    const legacy = memoryProvider({
      kind: 'grant',
      payload: { pins: {}, account: { searchModel: 'deepseek-v4-flash-standard' } },
    })
    const state = await createCredentialStore(fakeContext(legacy.provider), LOG).load()
    expect(state.account?.searchConfigured).toBe(true)
  })

  it('persists host remote switches and fills missing fields with true', async () => {
    const memory = memoryProvider()
    const store = createCredentialStore(fakeContext(memory.provider), LOG)
    await store.savePrefs({
      remoteEnabled: false,
      autoShare: false,
      notifyOnTurnEnd: false,
      notifyOnApproval: true,
    })
    expect((memory.record as { payload: { prefs?: unknown } }).payload.prefs).toEqual({
      remoteEnabled: false,
      autoShare: false,
      notifyOnTurnEnd: false,
      notifyOnApproval: true,
    })

    const partial = memoryProvider({ kind: 'grant', payload: { pins: {}, prefs: { autoShare: false } } })
    const state = await createCredentialStore(fakeContext(partial.provider), LOG).load()
    expect(state.prefs).toEqual({
      remoteEnabled: true,
      autoShare: false,
      notifyOnTurnEnd: true,
      notifyOnApproval: true,
    })
  })

  it('rejects non-boolean host switches', async () => {
    const bad = memoryProvider({ kind: 'grant', payload: { pins: {}, prefs: { remoteEnabled: 'yes' } } })
    await expect(createCredentialStore(fakeContext(bad.provider), LOG).load()).rejects.toMatchObject({
      code: 'REMOTE_CREDENTIALS_CORRUPT',
    })
  })

  it('rejects a blank host name and a corrupt grant', async () => {
    const blank = memoryProvider({ kind: 'grant', payload: { pins: {}, nodeName: '   ' } })
    await expect(createCredentialStore(fakeContext(blank.provider), LOG).load()).rejects.toMatchObject({
      code: 'REMOTE_CREDENTIALS_CORRUPT',
    })
    const corrupt = memoryProvider({ kind: 'grant', payload: { pins: {}, grant: { issuer: 'x' } } })
    await expect(createCredentialStore(fakeContext(corrupt.provider), LOG).load()).rejects.toMatchObject({
      code: 'REMOTE_CREDENTIALS_CORRUPT',
    })
  })
})
