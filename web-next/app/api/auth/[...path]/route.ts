import { getNeonAuth } from '@/lib/neonAuth'
import { NextRequest, NextResponse } from 'next/server'

type Context = { params: Promise<{ path: string[] }> }

function handler(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') {
  return async (request: NextRequest, context: Context) => {
    const auth = await getNeonAuth()
    if (!auth)
      return NextResponse.json({ message: 'Authentication is unavailable.' }, { status: 503 })
    // Session introspection must reflect revocation immediately, including when
    // a browser still holds an SDK session-data cookie minted before reset.
    if (method === 'GET' && (await context.params).path.join('/') === 'get-session') {
      const url = request.nextUrl.clone()
      url.searchParams.set('disableCookieCache', 'true')
      return auth
        .handler()
        .GET(new NextRequest(url.toString(), { headers: request.headers }), context)
    }
    return auth.handler()[method](request, context)
  }
}

export const GET = handler('GET')
export const POST = handler('POST')
export const PUT = handler('PUT')
export const PATCH = handler('PATCH')
export const DELETE = handler('DELETE')
