import { getSession } from '@/lib/session'
import { type NextRequest, NextResponse } from 'next/server'

type Context = { params: Promise<{ jobId: string }> }

async function relay(request: NextRequest, context: Context, start: boolean) {
  const { jobId } = await context.params
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(jobId) || jobId === '.' || jobId === '..') {
    return NextResponse.json({ message: 'Invalid analysis identifier.' }, { status: 400 })
  }
  const backend = process.env.NEXT_PUBLIC_API_URL
  if (!backend) return NextResponse.json({ message: 'Media service unavailable.' }, { status: 503 })
  if (
    start &&
    request.headers.get('origin') &&
    request.headers.get('origin') !== request.nextUrl.origin
  ) {
    return NextResponse.json({ message: 'Invalid request origin.' }, { status: 403 })
  }
  const headers = new Headers()
  const session = await getSession().catch(() => null)
  if (session?.user.sub && process.env.SERVICE_TOKEN) {
    headers.set('x-service-token', process.env.SERVICE_TOKEN)
    headers.set('x-verified-auth0-id', session.user.sub)
  }
  try {
    const response = await fetch(
      `${backend.replace(/\/$/, '')}/api/download/${encodeURIComponent(jobId)}/export`,
      {
        method: start ? 'POST' : 'GET',
        headers,
        cache: 'no-store',
        redirect: 'error',
        signal: request.signal,
      },
    )
    return new Response(response.body, {
      status: response.status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
      },
    })
  } catch {
    return NextResponse.json({ message: 'Video export unavailable.' }, { status: 502 })
  }
}

export function GET(request: NextRequest, context: Context) {
  return relay(request, context, false)
}
export function POST(request: NextRequest, context: Context) {
  return relay(request, context, true)
}
