import { readSession } from '@/lib/neonAuth'
import { configuredOrigins } from '@/lib/securityHeaders'
import { type NextRequest, NextResponse } from 'next/server'

export const maxDuration = 60

const MEDIA_HEADERS = [
  'content-type',
  'content-disposition',
  'content-length',
  'content-range',
  'accept-ranges',
  'retry-after',
]

export async function GET(request: NextRequest, context: { params: Promise<{ jobId: string }> }) {
  const backend = process.env.NEXT_PUBLIC_API_URL
  if (!backend)
    return NextResponse.json({ message: 'Media service is unavailable.' }, { status: 503 })
  const { jobId } = await context.params
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(jobId) || jobId === '.' || jobId === '..') {
    return NextResponse.json({ message: 'Invalid analysis identifier.' }, { status: 400 })
  }

  const headers = new Headers()
  const range = request.headers.get('range')
  if (range) headers.set('range', range)
  const session = await readSession().catch(() => null)
  if (session?.user.sub && process.env.SERVICE_TOKEN) {
    headers.set('x-service-token', process.env.SERVICE_TOKEN)
    headers.set('x-verified-auth0-id', session.user.sub)
  }

  // Preserve existing short-lived capability links while new playback uses
  // the verified session. The token never enters the upstream URL.
  const legacyToken = request.nextUrl.searchParams.get('attribution')
  if (legacyToken && !session?.user.sub) headers.set('x-attribution', legacyToken)

  try {
    const origins = configuredOrigins(process.env.MEDIA_DIRECT_ORIGINS ?? '')
    const target = new URL(
      `${backend.replace(/\/$/, '')}/api/download/${encodeURIComponent(jobId)}`,
    )
    if (request.nextUrl.searchParams.get('view') === 'source')
      target.searchParams.set('view', 'source')
    if (origins.length && request.nextUrl.searchParams.get('delivery') === 'direct')
      target.searchParams.set('delivery', 'direct')
    const fetchMedia = () =>
      fetch(target.toString(), {
        headers,
        cache: 'no-store',
        redirect: 'manual',
        signal: request.signal,
      })
    let upstream = await fetchMedia()
    if (upstream.status === 302 && target.searchParams.get('delivery') === 'direct') {
      const location = upstream.headers.get('location')
      if (location) {
        const signed = new URL(location)
        if (origins.includes(signed.origin) && !signed.username && !signed.password) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: signed.toString(),
              'Cache-Control': 'private, no-store',
              'Referrer-Policy': 'no-referrer',
            },
          })
        }
      }
      target.searchParams.delete('delivery')
      upstream = await fetchMedia()
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      return NextResponse.json(
        { message: 'Media service returned an invalid redirect.' },
        { status: 502 },
      )
    }
    const responseHeaders = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    for (const name of MEDIA_HEADERS) {
      const value = upstream.headers.get(name)
      if (value !== null) responseHeaders.set(name, value)
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders })
  } catch {
    return NextResponse.json(
      { message: 'Media service is temporarily unavailable.' },
      { status: 502 },
    )
  }
}
