import { describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'

import {
  KNOWN_FEATURE_FLAGS,
  evaluateFeatureFlag,
  evaluateFeatureFlags,
  rolloutTicket,
} from '../src/lib/featureFlags'
import meRoutes from '../src/routes/me'

describe('feature flag evaluation', () => {
  test('boolean and rule forms evaluate per subject', () => {
    expect(evaluateFeatureFlag('reports.ai_v2', true, 'u1')).toBe(true)
    expect(evaluateFeatureFlag('reports.ai_v2', false, 'u1')).toBe(false)
    expect(evaluateFeatureFlag('reports.ai_v2', undefined, 'u1')).toBe(false)
    expect(evaluateFeatureFlag('reports.ai_v2', { enabled: false, rollout: 100 }, 'u1')).toBe(false)
    expect(evaluateFeatureFlag('reports.ai_v2', { enabled: true }, 'u1')).toBe(true)
    expect(evaluateFeatureFlag('reports.ai_v2', { rollout: 100 }, 'u1')).toBe(true)
    expect(evaluateFeatureFlag('reports.ai_v2', { rollout: 0 }, 'u1')).toBe(false)
    // Percentage rollout without a subject fails closed.
    expect(evaluateFeatureFlag('reports.ai_v2', { rollout: 50 }, null)).toBe(false)
    // Allowlist admits a subject regardless of percentage.
    expect(evaluateFeatureFlag('reports.ai_v2', { rollout: 0, allow: ['qa'] }, 'qa')).toBe(true)
  })

  test('rollout bucketing is deterministic and within the configured share', () => {
    const flag = KNOWN_FEATURE_FLAGS[0]
    expect(rolloutTicket(flag, 'subject-1')).toBe(rolloutTicket(flag, 'subject-1'))
    expect(rolloutTicket(flag, 'subject-1')).not.toBe(rolloutTicket(flag, 'subject-2'))
    const subjects = Array.from({ length: 400 }, (_, i) => `user-${i}`)
    const included = subjects.filter((s) => evaluateFeatureFlag(flag, { rollout: 25 }, s))
    expect(included.length).toBeGreaterThan(60)
    expect(included.length).toBeLessThan(150)
  })

  test('env config is parsed defensively and kill switch disables all flags', () => {
    const env = {
      FEATURE_FLAGS: JSON.stringify({
        'reports.ai_v2': true,
        'analysis.compare_beta': { rollout: 50, allow: ['tester'] },
        'not-a-known-flag': true,
      }),
    }
    const enabled = evaluateFeatureFlags('tester', env)
    expect(enabled['reports.ai_v2']).toBe(true)
    expect(enabled['analysis.compare_beta']).toBe(true)
    expect(enabled['notifications.outbox_v2']).toBe(false)
    expect(Object.keys(enabled).sort()).toEqual([...KNOWN_FEATURE_FLAGS].sort())

    const killed = evaluateFeatureFlags('tester', {
      ...env,
      FEATURE_FLAGS_DISABLED: '1',
    })
    expect(Object.values(killed).every((value) => value === false)).toBe(true)

    // Malformed configuration fails closed.
    const broken = evaluateFeatureFlags('tester', { FEATURE_FLAGS: '{not json' })
    expect(Object.values(broken).every((value) => value === false)).toBe(true)
    for (const rollout of ['25', null, 101, -1]) {
      const malformed = evaluateFeatureFlags('tester', {
        FEATURE_FLAGS: JSON.stringify({ 'reports.ai_v2': { enabled: true, rollout } }),
      })
      expect(malformed['reports.ai_v2']).toBe(false)
    }
    expect(evaluateFeatureFlag('reports.ai_v2', { rollout: 100 }, null)).toBe(false)
  })
})

describe('GET /api/me/features', () => {
  test('requires a verified identity', async () => {
    const app = new Elysia().use(meRoutes)
    const response = await app.handle(new Request('http://localhost/api/me/features'))
    expect(response.status).toBe(403)
  })

  test('returns evaluated flags for the verified account', async () => {
    const previous = process.env.FEATURE_FLAGS
    process.env.FEATURE_FLAGS = JSON.stringify({
      'reports.ai_v2': { allow: ['auth0|canary'] },
    })
    try {
      const app = new Elysia().use(meRoutes)
      const headers: Record<string, string> = { 'x-verified-auth0-id': 'auth0|canary' }
      if (process.env.SERVICE_TOKEN) headers['x-service-token'] = process.env.SERVICE_TOKEN
      const response = await app.handle(
        new Request('http://localhost/api/me/features', { headers }),
      )
      expect(response.status).toBe(200)
      const body = (await response.json()) as { flags: Record<string, boolean> }
      expect(body.flags['reports.ai_v2']).toBe(true)
      expect(body.flags['analysis.compare_beta']).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.FEATURE_FLAGS
      else process.env.FEATURE_FLAGS = previous
    }
  })
})
