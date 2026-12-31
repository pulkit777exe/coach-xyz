import { afterEach, describe, expect, mock, test } from 'bun:test'

import {
  attendanceEmail,
  inviteEmail,
  reportEmail,
  escapeHtml,
  resolveFromAddress,
  resolveFromName,
  sendEmail,
} from '../src/lib/mailer'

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

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.RESEND_API_KEY
})

describe('sendEmail', () => {
  test('bounds the provider call with an abort signal', async () => {
    process.env.RESEND_API_KEY = 'test-key'
    let seen: RequestInit | undefined
    globalThis.fetch = mock(async (_url: string, init: RequestInit) => {
      seen = init
      return new Response(JSON.stringify({ id: 'mail-1' }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: 'h', text: 't' })
    expect(result.id).toBe('mail-1')
    expect(seen?.signal).toBeInstanceOf(AbortSignal)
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

describe('transactional email templates', () => {
  test('escapes personalized HTML while preserving plain-text names and action URLs', () => {
    const url = 'https://example.com/auth/signup?next=a&team=b'
    const invite = inviteEmail('Coach <A>', 'Team & Co', url)
    expect(invite.subject).toContain('Team & Co')
    expect(invite.html).toContain('Coach &lt;A&gt;')
    expect(invite.html).toContain('Team &amp; Co')
    expect(invite.html).toContain('next=a&amp;team=b')
    expect(invite.text).toContain(url)
    expect(() => inviteEmail('Coach', 'Team', 'javascript:alert(1)')).toThrow()
  })

  test('includes report summary and attendance rows in both email formats', () => {
    const report = reportEmail(
      'Athlete',
      'Weekly & report',
      '<Practice>',
      'https://example.com/report',
    )
    expect(report.html).toContain('&lt;Practice&gt;')
    expect(report.text).toContain('<Practice>')
    const attendance = attendanceEmail(
      'Team',
      'This week',
      [{ name: 'Athlete <A>', status: 'present', date: new Date('2026-12-01T00:00:00Z') }],
      1,
      1,
    )
    expect(attendance.html).toContain('Athlete &lt;A&gt;')
    expect(attendance.html).toContain('2026-12-01')
    expect(attendance.text).toContain('Athlete <A> | present | 2026-12-01')
  })
})
