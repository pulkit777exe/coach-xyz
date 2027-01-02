import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), handlerGet: vi.fn() }))
vi.mock('@neon/auth/next/server', () => ({
  createNeonAuth: () => ({
    getSession: mocks.getSession,
    handler: () => ({ GET: mocks.handlerGet }),
  }),
}))

import { readSession } from '../neonAuth'
import { GET } from '../../app/api/auth/[...path]/route'

beforeEach(() => {
  vi.stubEnv('NEON_AUTH_BASE_URL', 'https://auth.example.invalid/auth')
  vi.stubEnv('NEON_AUTH_COOKIE_SECRET', 'fixture-secret-at-least-32-characters')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

test('the application identity boundary revalidates revoked sessions upstream', async () => {
  mocks.getSession.mockResolvedValue({ data: null, error: null })
  expect(await readSession()).toBeNull()
  expect(mocks.getSession).toHaveBeenCalledWith({ query: { disableCookieCache: 'true' } })
})

test('browser session introspection bypasses cached signed session data', async () => {
  mocks.handlerGet.mockResolvedValue(new Response('null', { status: 200 }))
  const request = new NextRequest('https://coachxyz.example/api/auth/get-session', {
    headers: { cookie: 'fixture-session=old' },
  })
  const result = await GET(request, { params: Promise.resolve({ path: ['get-session'] }) })
  expect(result.status).toBe(200)
  const [forwarded] = mocks.handlerGet.mock.calls[0]
  expect(forwarded.nextUrl.searchParams.get('disableCookieCache')).toBe('true')
  expect(forwarded.headers.get('cookie')).toBe('fixture-session=old')
})
