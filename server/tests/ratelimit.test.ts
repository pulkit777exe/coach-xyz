import { afterEach, describe, expect, test } from 'bun:test'

import {
  __setLimitBackendForTests,
  checkAnonymousScanCapacity,
  checkLimit,
} from '../src/lib/ratelimit'

afterEach(() => {
  __setLimitBackendForTests(null)
})

describe('checkLimit backend failure', () => {
  test('fails over to the in-memory limiter instead of allowing everything', async () => {
    // The backend throws, so checkLimit must use the in-memory limiter.
    __setLimitBackendForTests({
      rateLimitIncrement: async () => {
        throw new Error('redis_unavailable')
      },
    })

    const key = `test:failover:${Date.now()}`
    // Limit 2 per hour: first two pass, third is rejected.
    expect((await checkLimit({ key, limit: 2, windowSec: 3600 })).allowed).toBe(true)
    expect((await checkLimit({ key, limit: 2, windowSec: 3600 })).allowed).toBe(true)
    const rejected = await checkLimit({ key, limit: 2, windowSec: 3600 })
    expect(rejected.allowed).toBe(false)
    expect(rejected.remaining).toBe(0)
  })
})

describe('checkScanProgressLimit', () => {
  test('is keyed on the session token, not the client IP', async () => {
    const { checkScanProgressLimit } = await import('../src/lib/ratelimit')
    __setLimitBackendForTests({
      rateLimitIncrement: async () => {
        throw new Error('redis_unavailable')
      },
    })
    try {
      // Default 30/min: flood one session, a sibling session is unaffected.
      const victim = `test:session:${Date.now()}-a`
      const sibling = `test:session:${Date.now()}-b`
      for (let i = 0; i < 30; i++) {
        expect((await checkScanProgressLimit(victim)).allowed).toBe(true)
      }
      expect((await checkScanProgressLimit(victim)).allowed).toBe(false)
      expect((await checkScanProgressLimit(sibling)).allowed).toBe(true)
    } finally {
      __setLimitBackendForTests(null)
    }
  })
})

test('a shared counter outage denies requests and global anonymous capacity uses shared keys', async () => {
  const previous = process.env.RATE_LIMIT_BACKEND
  process.env.RATE_LIMIT_BACKEND = 'postgres'
  const keys: string[] = []
  __setLimitBackendForTests({
    async rateLimitIncrement(key) {
      keys.push(key)
      throw new Error('database unavailable')
    },
  })
  try {
    expect(await checkLimit({ key: 'per-ip', limit: 2, windowSec: 60 })).toMatchObject({
      allowed: false,
      remaining: 0,
    })
    expect((await checkAnonymousScanCapacity('scan')).allowed).toBe(false)
    expect((await checkAnonymousScanCapacity('intent')).allowed).toBe(false)
    expect(keys).toEqual(['per-ip', 'rl:anonymous-global:scan', 'rl:anonymous-global:intent'])
  } finally {
    if (previous === undefined) delete process.env.RATE_LIMIT_BACKEND
    else process.env.RATE_LIMIT_BACKEND = previous
  }
})
