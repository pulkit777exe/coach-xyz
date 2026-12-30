import { describe, expect, test } from 'vitest'
import { managedUserIdentity, safeAuthReturnTo } from '../authIdentity'

describe('managed identity migration', () => {
  test('namespaces verified provider IDs without changing existing ownership keys', () => {
    expect(
      managedUserIdentity({
        id: 'new-id',
        email: 'coach@example.com',
        emailVerified: true,
        name: 'Coach',
      }),
    ).toMatchObject({ sub: 'neon|new-id', email: 'coach@example.com', email_verified: true })
  })
  test('withholds identities without verified email', () => {
    expect(
      managedUserIdentity({ id: 'new-id', email: 'coach@example.com', emailVerified: false }),
    ).toBeNull()
  })
  test('preserves relative invite links and rejects unsafe redirects', () => {
    expect(safeAuthReturnTo('/invite?token=abc')).toBe('/invite?token=abc')
    for (const invalid of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/a/..//evil.example',
      ['//evil.example'],
    ]) {
      expect(safeAuthReturnTo(invalid)).toBe('/dashboard')
    }
  })
})
