import { afterEach, describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'

// ENGINE_URL is read at module load; set it before importing the routes.
process.env.ENGINE_URL ??= 'http://engine.test'
const { healthRoute } = await import('../src/routes/health')
const { sportPositionsRoute } = await import('../src/routes/sports')

const app = new Elysia().use(healthRoute).use(sportPositionsRoute)
const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('public GET cache headers', () => {
  test('health is never cached', async () => {
    const res = await app.handle(new Request('http://localhost/health'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  test('sport vocabulary is publicly cacheable', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ positions: [{ id: 'pg', label: 'PG' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch

    const res = await app.handle(new Request('http://localhost/api/sports/basketball/positions'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=3600, stale-while-revalidate=86400',
    )
    expect(await res.json()).toEqual({
      sport: 'basketball',
      positions: [{ id: 'pg', label: 'PG', description: '' }],
    })
  })

  test('degraded sport vocabulary is cached only briefly', async () => {
    globalThis.fetch = (async () => {
      throw new Error('engine down')
    }) as unknown as typeof fetch

    const res = await app.handle(new Request('http://localhost/api/sports/tennis/positions'))
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
  })
})
