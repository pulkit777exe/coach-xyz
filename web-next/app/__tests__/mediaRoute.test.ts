import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }))
vi.mock('@/lib/neonAuth', () => ({ readSession: getSession }))
import { GET } from '../api/download/[jobId]/route'

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://backend.example')
  vi.stubEnv('SERVICE_TOKEN', 'fixture-service-token')
  getSession.mockResolvedValue({ user: { sub: 'fixture|owner' } })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const context = { params: Promise.resolve({ jobId: 'job-1' }) }

test('proxies authorized ranges without URL credentials and preserves streaming response', async () => {
  const upstream = new Response(new Uint8Array([1, 2]), {
    status: 206,
    headers: {
      'content-range': 'bytes 0-1/4',
      'content-length': '2',
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
    },
  })
  const fetchMock = vi.fn().mockResolvedValue(upstream)
  vi.stubGlobal('fetch', fetchMock)
  const request = new NextRequest('http://localhost/api/download/job-1', {
    headers: { range: 'bytes=0-1' },
  })
  const result = await GET(request, context)
  expect(result.status).toBe(206)
  expect(result.headers.get('content-range')).toBe('bytes 0-1/4')
  expect(result.headers.get('cache-control')).toBe('private, no-store')
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2]))
  const [url, opts] = fetchMock.mock.calls[0]
  expect(url).toBe('https://backend.example/api/download/job-1')
  expect(opts.headers.get('x-verified-auth0-id')).toBe('fixture|owner')
  expect(opts.headers.get('range')).toBe('bytes=0-1')
  expect(opts.signal).toBe(request.signal)
})

test('anonymous playback does not trust a client-supplied identity header', async () => {
  getSession.mockResolvedValue(null)
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 403 }))
  vi.stubGlobal('fetch', fetchMock)
  const result = await GET(
    new NextRequest('http://localhost/api/download/job-1', {
      headers: { 'x-verified-auth0-id': 'victim', 'x-service-token': 'fake' },
    }),
    context,
  )
  expect(result.status).toBe(403)
  const opts = fetchMock.mock.calls[0][1]
  expect(opts.headers.has('x-verified-auth0-id')).toBe(false)
  expect(opts.headers.has('x-service-token')).toBe(false)
})

test('authorized direct playback grants are limited to the configured origin', async () => {
  vi.stubEnv('MEDIA_DIRECT_ORIGINS', 'https://private.example')
  const location = 'https://private.example/video.mp4?grant=temporary'
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 302, headers: { location } }))
  vi.stubGlobal('fetch', fetchMock)
  const result = await GET(
    new NextRequest('http://localhost/api/download/job-1?view=source&delivery=direct'),
    context,
  )
  expect(result.status).toBe(302)
  expect(result.headers.get('location')).toBe(location)
  expect(result.headers.get('referrer-policy')).toBe('no-referrer')
  expect(fetchMock.mock.calls[0][0]).toContain('view=source&delivery=direct')
})

test('an unexpected direct origin falls back to the authenticated byte stream', async () => {
  vi.stubEnv('MEDIA_DIRECT_ORIGINS', 'https://private.example')
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'https://unexpected.example/video' },
      }),
    )
    .mockResolvedValueOnce(new Response('video', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  const result = await GET(
    new NextRequest('http://localhost/api/download/job-1?delivery=direct'),
    context,
  )
  expect(result.status).toBe(200)
  expect(await result.text()).toBe('video')
  expect(fetchMock.mock.calls[1][0]).toBe('https://backend.example/api/download/job-1')
})
