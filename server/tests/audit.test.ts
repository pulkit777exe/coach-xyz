import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { AUDIT_ACTIONS, AUDIT_RETENTION_DAYS, redactAuditMeta } from '../src/lib/audit'

describe('AUDIT_ACTIONS', () => {
  test('covers every shipped action exactly once', () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length)
    expect(AUDIT_ACTIONS).toContain('clip.created')
    expect(AUDIT_ACTIONS).toContain('clip.deleted')
    expect(AUDIT_ACTIONS).toContain('player.created')
    expect(AUDIT_ACTIONS).toContain('health.record_viewed')
    expect(AUDIT_ACTIONS).toContain('video.exported')
    expect(AUDIT_ACTIONS).toContain('chat.message_created')
    expect(AUDIT_ACTIONS).toContain('chat.cleared')
    expect(AUDIT_ACTIONS).toContain('report.created')
    expect(AUDIT_ACTIONS).toContain('schedule.created')
    expect(AUDIT_ACTIONS).toContain('attendance.marked')
    expect(AUDIT_ACTIONS).toContain('findings.exported')
  })

  test('mirrors the web audit filter (update both when adding an action)', () => {
    const source = readFileSync(
      new URL('../../web-next/components/org/AuditClient.tsx', import.meta.url),
      'utf8',
    )
    const filter = /const ACTION_GROUPS = \[([\s\S]*?)\] as const/.exec(source)?.[1] ?? ''
    expect([...filter.matchAll(/'([^']+)'/g)].map((entry) => entry[1])).toEqual([...AUDIT_ACTIONS])
  })
})

describe('A5 audit policy minimums', () => {
  test('AUDIT_RETENTION_DAYS is within configured bounds', () => {
    expect(Number.isInteger(AUDIT_RETENTION_DAYS)).toBe(true)
    expect(AUDIT_RETENTION_DAYS).toBeGreaterThanOrEqual(30)
    expect(AUDIT_RETENTION_DAYS).toBeLessThanOrEqual(3650)
  })

  test('redactAuditMeta redacts secrets/tokens/credentials by key', () => {
    const redacted = redactAuditMeta({
      token: 'abc',
      apiKey: 'k',
      nested: { password: 'p', safe: 'ok' },
      authorization: 'Bearer secret',
      cookie: 'sid=1',
      note: 'hello',
    }) as Record<string, unknown>
    expect(redacted.token).toBe('[REDACTED]')
    expect(redacted.apiKey).toBe('[REDACTED]')
    expect((redacted.nested as Record<string, unknown>).password).toBe('[REDACTED]')
    expect((redacted.nested as Record<string, unknown>).safe).toBe('ok')
    expect(redacted.authorization).toBe('[REDACTED]')
    expect(redacted.cookie).toBe('[REDACTED]')
    expect(redacted.note).toBe('hello')
  })

  test('redactAuditMeta redacts bearer strings and truncates huge strings', () => {
    const long = 'x'.repeat(2105)
    const redacted = redactAuditMeta({ msg: `Bearer topsecret`, big: long }) as Record<
      string,
      unknown
    >
    expect(redacted.msg).toBe('[REDACTED]')
    expect(String(redacted.big)).toContain('[TRUNCATED]')
    expect(String(redacted.big).length).toBeLessThan(long.length)
  })
})
