import { randomUUID } from 'node:crypto'

import { afterEach, beforeAll, describe, expect, test } from 'bun:test'

import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { checkLimit, pruneRateLimitBuckets } from '../src/lib/ratelimit'

const previousBackend = process.env.RATE_LIMIT_BACKEND

afterEach(() => {
  if (previousBackend === undefined) delete process.env.RATE_LIMIT_BACKEND
  else process.env.RATE_LIMIT_BACKEND = previousBackend
})

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')(
  'shared Postgres rate-limit backend',
  () => {
    beforeAll(ensureInitialized, 30_000)

    test('enforces a shared window across callers and resets after expiry', async () => {
      process.env.RATE_LIMIT_BACKEND = 'postgres'
      const key = `rl:test:${randomUUID()}`
      const first = await checkLimit({ key, limit: 2, windowSec: 60 })
      expect(first).toMatchObject({ allowed: true, remaining: 1 })
      const second = await checkLimit({ key, limit: 2, windowSec: 60 })
      expect(second).toMatchObject({ allowed: true, remaining: 0 })
      const third = await checkLimit({ key, limit: 2, windowSec: 60 })
      expect(third.allowed).toBe(false)
      expect(third.remaining).toBe(0)
      expect(third.reset).toBeGreaterThan(Date.now() - 1000)

      await withHistoryStoreOrThrow(async (db) => {
        await db`update rate_limit_buckets set reset_at = now() - interval '1 second' where key = ${key};`
      })
      const afterReset = await checkLimit({ key, limit: 2, windowSec: 60 })
      expect(afterReset).toMatchObject({ allowed: true, remaining: 1 })

      await withHistoryStoreOrThrow(async (db) => {
        await db`update rate_limit_buckets set reset_at = now() - interval '2 hours' where key = ${key};`
      })
      const retention = process.env.RETENTION_MODE
      try {
        process.env.RETENTION_MODE = 'preview'
        expect(await pruneRateLimitBuckets()).toBe(0)
        process.env.RETENTION_MODE = 'apply'
        expect(await pruneRateLimitBuckets()).toBeGreaterThanOrEqual(1)
      } finally {
        if (retention === undefined) delete process.env.RETENTION_MODE
        else process.env.RETENTION_MODE = retention
      }
      const remaining = await withHistoryStoreOrThrow(
        (db) =>
          db<
            { count: number }[]
          >`select count(*)::int as count from rate_limit_buckets where key = ${key};`,
      )
      expect(remaining[0]?.count).toBe(0)
    })

    test('in-memory remains the default when the shared backend is not selected', async () => {
      delete process.env.RATE_LIMIT_BACKEND
      const key = `rl:default:${randomUUID()}`
      const result = await checkLimit({ key, limit: 1, windowSec: 60 })
      expect(result.allowed).toBe(true)
    })
  },
)
