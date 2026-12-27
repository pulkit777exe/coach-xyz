import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { Elysia } from 'elysia'

import { scanRoute } from '../src/routes/scan'

type Rate = { allowed: boolean; remaining: number; reset: number }
const allow = (remaining: number): Rate => ({
  allowed: true,
  remaining,
  reset: Date.now() + 60_000,
})
const deny = (): Rate => ({ allowed: false, remaining: 0, reset: Date.now() + 30_000 })

function buildApp(overrides: Parameters<typeof scanRoute>[0] = {}) {
  const scanIntentCalls: string[] = []
  const scanCalls: string[] = []
  const app = new Elysia().use(
    scanRoute({
      checkScanIntentLimit: mock(async (key: string) => {
        scanIntentCalls.push(key)
        return allow(29)
      }),
      checkScanLimit: mock(async (key: string) => {
        scanCalls.push(key)
        return allow(9)
      }),
      requestUploadIntent: mock(async (body: Record<string, unknown>) => ({
        key: 'raw/test-user/abcd1234/0123456789abcdef0123456789abcdef.mp4',
        upload: { mode: 'presigned' as const, url: 'https://storage.example/upload', fields: {} },
        angle: 'primary',
        session_token: (body.session_token as string | null) ?? 'fixture-session',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      })),
      requestIdFrom: () => 'req-test',
      verifyAttributionToken: () => null,
      registerVideo: mock(async () => null),
      listMembershipsForUser: mock(async () => []),
      ...overrides,
    }),
  )
  return { app, scanIntentCalls, scanCalls }
}

function postIntent(body: unknown): Request {
  return new Request('http://localhost/api/scan-intent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const validIntent = { filename: 'clip.mp4', mime_type: 'video/mp4', size_bytes: 1024 }

describe('POST /api/scan-intent rate limiting', () => {
  beforeEach(() => {
    // no shared state; each test builds its own app
  })

  test('allowed intent uses scan-intent bucket and does not consume scan bucket', async () => {
    const { app, scanIntentCalls, scanCalls } = buildApp()
    const res = await app.handle(postIntent(validIntent))

    expect(res.status).toBe(200)
    expect(scanIntentCalls).toHaveLength(1)
    expect(scanCalls).toHaveLength(0)

    const body = (await res.json()) as { key?: string; upload?: { url?: string } }
    expect(body.key).toContain('raw/')
    expect(body.upload?.url).toBe('https://storage.example/upload')
  })

  test('shared anonymous capacity blocks rotating-IP intents without affecting attributed callers', async () => {
    const previous = process.env.SERVICE_TOKEN
    process.env.SERVICE_TOKEN = 'local-scan-rate-fixture'
    try {
      const shared = mock(async () => deny())
      const { app } = buildApp({ checkAnonymousScanCapacity: shared })
      expect((await app.handle(postIntent(validIntent))).status).toBe(429)
      const { app: signed } = buildApp({
        checkAnonymousScanCapacity: shared,
        verifyAttributionToken: () => 'fixture|owner',
      })
      expect((await signed.handle(postIntent(validIntent))).status).toBe(200)
      expect(shared).toHaveBeenCalledTimes(1)
    } finally {
      if (previous === undefined) delete process.env.SERVICE_TOKEN
      else process.env.SERVICE_TOKEN = previous
    }
  })

  test('denied intent returns 429 and does not consume scan bucket', async () => {
    const scanIntentCalls: string[] = []
    const scanCalls: string[] = []
    const { app } = buildApp({
      checkScanIntentLimit: mock(async (key: string) => {
        scanIntentCalls.push(key)
        return deny()
      }),
      checkScanLimit: mock(async (key: string) => {
        scanCalls.push(key)
        return allow(9)
      }),
    })

    const res = await app.handle(postIntent(validIntent))

    expect(res.status).toBe(429)
    const body = (await res.json()) as { code?: string; retry_after?: number }
    expect(body.code).toBe('RATE_LIMITED')
    expect(typeof body.retry_after).toBe('number')
    expect(scanIntentCalls).toHaveLength(1)
    expect(scanCalls).toHaveLength(0)
  })
})
