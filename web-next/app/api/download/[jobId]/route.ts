import { readSession } from '@/lib/neonAuth'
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
    const upstream = await fetch(
      `${backend.replace(/\/$/, '')}/api/download/${encodeURIComponent(jobId)}`,
      {
        headers,
        cache: 'no-store',
        redirect: 'error',
        signal: request.signal,
      },
    )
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
