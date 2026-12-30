import { getNeonAuth } from '@/lib/neonAuth'
import { type NextRequest, NextResponse } from 'next/server'

type Context = { params: Promise<{ path: string[] }> }

function handler(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') {
  return async (request: NextRequest, context: Context) => {
    const auth = await getNeonAuth()
    if (!auth)
      return NextResponse.json({ message: 'Authentication is unavailable.' }, { status: 503 })
    return auth.handler()[method](request, context)
  }
}

export const GET = handler('GET')
export const POST = handler('POST')
export const PUT = handler('PUT')
export const PATCH = handler('PATCH')
export const DELETE = handler('DELETE')
