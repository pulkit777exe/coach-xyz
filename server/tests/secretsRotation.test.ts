import { afterEach, describe, expect, test } from 'bun:test'

import { mintAttributionToken, verifyAttributionToken } from '../src/lib/attribution'
import {
  SERVICE_HEADERS,
  serviceTokenMatches,
  serviceTokenSecrets,
  verifyServiceIdentity,
} from '../src/lib/serviceGuard'

const previousToken = process.env.SERVICE_TOKEN
const previousPrevious = process.env.SERVICE_TOKEN_PREVIOUS

function setSecrets(current?: string, previous?: string) {
  const env = process.env as Record<string, string | undefined>
  if (current === undefined) delete env.SERVICE_TOKEN
  else env.SERVICE_TOKEN = current
  if (previous === undefined) delete env.SERVICE_TOKEN_PREVIOUS
  else env.SERVICE_TOKEN_PREVIOUS = previous
}

afterEach(() => {
  setSecrets(previousToken, previousPrevious)
})

describe('shared secret rotation window', () => {
  test('accepts current and previous token, rejects others', () => {
    setSecrets('new-secret', 'old-secret')
    expect(serviceTokenSecrets()).toEqual(['new-secret', 'old-secret'])
    expect(serviceTokenMatches('new-secret')).toBe(true)
    expect(serviceTokenMatches('old-secret')).toBe(true)
    expect(serviceTokenMatches('other-secret')).toBe(false)
    expect(serviceTokenMatches(null)).toBe(false)

    const identity = { self: true }
    expect(verifyServiceIdentity('old-secret', 'auth0|u1', undefined, identity)).toEqual({
      ok: true,
    })
    expect(verifyServiceIdentity('new-secret', 'auth0|u1', undefined, identity)).toEqual({
      ok: true,
    })
    expect(verifyServiceIdentity('other', 'auth0|u1', undefined, identity).ok).toBe(false)
  })

  test('duplicate or missing previous secret is ignored', () => {
    setSecrets('same-secret', 'same-secret')
    expect(serviceTokenSecrets()).toEqual(['same-secret'])
    setSecrets(undefined, 'old-secret')
    expect(serviceTokenSecrets()).toEqual([])
    expect(serviceTokenMatches('old-secret')).toBe(true) // guard disabled
  })

  test('attribution tokens signed with previous secret survive rotation', () => {
    const minted = mintAttributionToken('auth0|player', 'old-secret', 1_000_000)!
    setSecrets('new-secret', 'old-secret')
    expect(verifyAttributionToken(minted.token, undefined, 1_000_001)).toBe('auth0|player')
    expect(verifyAttributionToken(minted.token, 'new-secret', 1_000_001)).toBeNull()
    expect(verifyAttributionToken(minted.token, ['new-secret', 'old-secret'], 1_000_001)).toBe(
      'auth0|player',
    )

    // Once the previous secret is retired the old token is rejected.
    setSecrets('new-secret')
    expect(verifyAttributionToken(minted.token, undefined, 1_000_001)).toBeNull()
    expect(SERVICE_HEADERS.token).toBe('x-service-token')
  })
})
