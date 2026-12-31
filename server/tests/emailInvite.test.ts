import { describe, expect, test } from 'bun:test'

import {
  MAX_INVITE_BATCH,
  computeAllowedExportRecipients,
  validateInviteBatch,
} from '../src/routes/email'

describe('validateInviteBatch', () => {
  test('accepts a small batch and normalizes addresses', () => {
    const result = validateInviteBatch(['Coach@Example.com ', 'player@example.com'])
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.addresses).toEqual(['coach@example.com', 'player@example.com'])
  })

  test('deduplicates case-insensitive recipients before sending', () => {
    expect(validateInviteBatch(['Coach@Example.com', ' coach@example.com '])).toEqual({
      ok: true,
      addresses: ['coach@example.com'],
    })
  })

  test('rejects an empty batch', () => {
    const result = validateInviteBatch([])
    expect(result.ok).toBe(false)
  })

  test('rejects batches over the cap (one POST must not be a spam cannon)', () => {
    const batch = Array.from({ length: MAX_INVITE_BATCH + 1 }, (_, i) => `a${i}@example.com`)
    const result = validateInviteBatch(batch)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain(String(MAX_INVITE_BATCH))
  })

  test('accepts exactly the cap', () => {
    const batch = Array.from({ length: MAX_INVITE_BATCH }, (_, i) => `a${i}@example.com`)
    const result = validateInviteBatch(batch)
    expect(result.ok).toBe(true)
  })

  test('rejects when no address survives shaping', () => {
    const result = validateInviteBatch(['not-an-email', 42, null])
    expect(result.ok).toBe(false)
  })
})

describe('A3 email export recipient allowlist (pure)', () => {
  test('allows owner, active org members, and target student email only', () => {
    const allowed = computeAllowedExportRecipients(
      'Owner@Example.com',
      [
        { email: 'coach@example.com', status: 'active' },
        { email: 'inactive@example.com', status: 'inactive' },
        { email: 'pending@example.com', status: 'pending' },
      ],
      'student@example.com',
    )
    expect(allowed.has('owner@example.com')).toBe(true)
    expect(allowed.has('coach@example.com')).toBe(true)
    expect(allowed.has('student@example.com')).toBe(true)
    expect(allowed.has('inactive@example.com')).toBe(false)
    expect(allowed.has('pending@example.com')).toBe(false)
    expect(allowed.has('random@example.com')).toBe(false)
  })

  test('normalizes and ignores invalid emails', () => {
    const allowed = computeAllowedExportRecipients(
      'bad-email',
      [{ email: '  COACH@EXAMPLE.COM ', status: 'active' }],
      ' ',
    )
    expect(allowed.has('coach@example.com')).toBe(true)
    expect(allowed.size).toBe(1)
  })
})
