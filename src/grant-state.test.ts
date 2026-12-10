import { describe, expect, it, vi } from 'vitest'

import type { CredentialStore, Grant, PersistedState } from './credentials'
import { loadGrantState } from './grant-state'

const NOW = 1_700_000_000_000

function grant(overrides: Partial<Grant> = {}): Grant {
  return {
    issuer: 'https://www.example.com',
    relay: 'wss://relay.example.com',
    clientId: 'dsh-gooftoken-plugin',
    nodeId: 'node-1',
    accessToken: 'at_1',
    refreshToken: 'ort_1',
    expiresAt: NOW + 3_600_000,
    domain: 'example.com',
    ...overrides,
  }
}

function storeWith(stored?: Grant): Pick<CredentialStore, 'load'> {
  return {
    async load(): Promise<PersistedState> {
      return { pins: {}, ...(stored ? { grant: stored } : {}) }
    },
  }
}

describe('loadGrantState', () => {
  it('returns the stored grant while it is still valid', async () => {
    const refresh = vi.fn()
    const state = await loadGrantState({ store: storeWith(grant()), refresh, now: () => NOW })
    expect(state).toEqual({ kind: 'ok', grant: grant() })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('treats a missing grant as not logged in', async () => {
    await expect(loadGrantState({ store: storeWith(), refresh: vi.fn(), now: () => NOW })).resolves.toEqual({
      kind: 'invalid',
    })
  })

  it('refreshes an expired grant', async () => {
    const refreshed = grant({ accessToken: 'at_2', expiresAt: NOW + 7_200_000 })
    const refresh = vi.fn(async () => refreshed)
    const state = await loadGrantState({
      store: storeWith(grant({ expiresAt: NOW + 1_000 })),
      refresh,
      now: () => NOW,
    })
    expect(state).toEqual({ kind: 'ok', grant: refreshed })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('treats a rejected refresh as logged out', async () => {
    const refresh = vi.fn(async () => null)
    await expect(
      loadGrantState({ store: storeWith(grant({ expiresAt: NOW + 1_000 })), refresh, now: () => NOW }),
    ).resolves.toEqual({ kind: 'invalid' })
  })

  it('keeps the session distinguishable when refresh fails on the network', async () => {
    const failure = new Error('ECONNRESET')
    const refresh = vi.fn(async () => {
      throw failure
    })
    const state = await loadGrantState({
      store: storeWith(grant({ expiresAt: NOW + 1_000 })),
      refresh,
      now: () => NOW,
    })
    expect(state).toEqual({ kind: 'unreachable', error: failure })
  })

  it('treats an expired grant without a refresh token as logged out', async () => {
    const refresh = vi.fn()
    await expect(
      loadGrantState({
        store: storeWith(grant({ expiresAt: NOW + 1_000, refreshToken: '' })),
        refresh,
        now: () => NOW,
      }),
    ).resolves.toEqual({ kind: 'invalid' })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refreshes inside the skew window', async () => {
    const refresh = vi.fn(async () => grant({ accessToken: 'at_2' }))
    await loadGrantState({ store: storeWith(grant({ expiresAt: NOW + 30_000 })), refresh, now: () => NOW })
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
