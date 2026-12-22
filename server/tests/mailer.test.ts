import { describe, expect, test } from 'bun:test'

import { escapeHtml, resolveFromAddress, resolveFromName } from '../src/lib/mailer'

describe('Resend sender resolution', () => {
  test('empty or whitespace sender falls back to the sandbox address', () => {
    expect(resolveFromAddress({})).toBe('onboarding@resend.dev')
    expect(resolveFromAddress({ RESEND_FROM_DOMAIN: '' })).toBe('onboarding@resend.dev')
    expect(resolveFromAddress({ RESEND_FROM_DOMAIN: '   ' })).toBe('onboarding@resend.dev')
  })

  test('full sender address is kept as-is', () => {
    expect(resolveFromAddress({ RESEND_FROM_DOMAIN: ' alerts@academy.example ' })).toBe(
      'alerts@academy.example',
    )
  })

  test('bare verified domain maps to a noreply address instead of an invalid sender', () => {
    expect(resolveFromAddress({ RESEND_FROM_DOMAIN: 'academy.example' })).toBe(
      'noreply@academy.example',
    )
  })

  test('from name falls back when empty', () => {
    expect(resolveFromName({})).toBe('CoachXYZ')
    expect(resolveFromName({ RESEND_FROM_NAME: '  ' })).toBe('CoachXYZ')
    expect(resolveFromName({ RESEND_FROM_NAME: ' Academy ' })).toBe('Academy')
  })
})

describe('escapeHtml', () => {
  test('escapes markup characters', () => {
    expect(escapeHtml('<b>"a"&\'b\'</b>')).toBe("&lt;b&gt;&quot;a&quot;&amp;'b'&lt;/b&gt;")
  })

  test('passes plain strings through', () => {
    expect(escapeHtml('Smoke Coach')).toBe('Smoke Coach')
  })

  test('nullish becomes empty string', () => {
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
  })

  test('coerces Dates and numbers instead of throwing (Bun returns date columns as Date)', () => {
    expect(() => escapeHtml(new Date('2026-09-15T00:00:00Z'))).not.toThrow()
    expect(escapeHtml(new Date('2026-09-15T00:00:00Z'))).toContain('2026')
    expect(escapeHtml(7)).toBe('7')
  })
})
