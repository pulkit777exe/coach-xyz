import { readSession } from '@/lib/neonAuth'
import { ORG_COOKIE } from '@/lib/orgCookie'
import { isIdentityPath, sanitizeServicePath } from '@/lib/serviceProxy'
import { NextRequest, NextResponse } from 'next/server'

// ── Service proxy for identity-bearing backend routes ──────────────────────
// The browser only talks to these through this same-origin handler. It reads
// the verified Neon Auth session, then injects x-service-token + x-verified-auth0-id
// (the session's sub) before forwarding to the backend (which authorizes both
// the owner and active org members via serviceGuard's membership check).
//
// Only identity-bearing routes are proxied. Capability-token routes
// (scan/analyze/job-status/chat) stay direct-browser→backend so
// uploads and analysis SSE streams stay off the identity proxy.

const BACKEND = process.env.NEXT_PUBLIC_API_URL

// A sleeping Free backend takes about a minute to wake; let the proxy wait for
// it instead of being killed at the platform's short default duration.
export const maxDuration = 60

// Identity-bearing payloads are JSON documents (org rows, reports, invites).
// The backend upload cap is 150 MB, but nothing proxied through this
// handler is an upload — cap the body here so an authenticated caller cannot
// make Vercel buffer an arbitrary payload. Override only if a real proxied
// endpoint needs more.
const configuredBodyLimit = Number(process.env.SERVICE_PROXY_MAX_BODY_BYTES ?? 2 * 1024 * 1024)
const MAX_PROXY_BODY_BYTES =
  Number.isSafeInteger(configuredBodyLimit) && configuredBodyLimit > 0
    ? Math.min(configuredBodyLimit, 64 * 1024 * 1024)
    : 2 * 1024 * 1024

async function readLimitedBody(request: Request): Promise<ArrayBuffer | null> {
  const reader = request.body?.getReader()
  if (!reader) return new ArrayBuffer(0)
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_PROXY_BODY_BYTES) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body.buffer
}

/**
 * Proxy-own failures (misconfiguration, non-identity paths, missing
 * session, unreachable backend) in the canonical CoachAIError shape so
 * apiFetch preserves their messages instead of falling back to
 * `Request failed (<status>)`. Backend error bodies stream through
 * untouched below — only these four are synthesized here.
 */
function proxyError(code: string, message: string, status: number, retryable: boolean) {
  return NextResponse.json({ code, message, layer: 'server', retryable }, { status })
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'proxy-authorization',
  'proxy-authenticate',
])

type RouteContext = { params: Promise<{ path?: string[] }> }

async function proxy(request: NextRequest, ctx: RouteContext) {
  if (!BACKEND) {
    return proxyError('BACKEND_NOT_CONFIGURED', 'Backend not configured.', 500, false)
  }

  const path = (await ctx.params).path ?? []
  if (!isIdentityPath(path)) {
    return proxyError('NOT_FOUND', 'Not found.', 404, false)
  }

  // Reject traversal: decoded segments must be plain names, no ../ or slashes.
  const safePath = sanitizeServicePath(path)
  if (!safePath) {
    return proxyError('NOT_FOUND', 'Not found.', 404, false)
  }

  const session = await readSession()
  const verifiedSub = session?.user?.sub
  if (!verifiedSub) {
    return proxyError('UNAUTHORIZED', 'Unauthorized.', 401, false)
  }

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  let body: ArrayBuffer | string | undefined
  if (hasBody) {
    const declaredLength = Number(request.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_PROXY_BODY_BYTES) {
      return proxyError('FILE_TOO_LARGE', 'Request body is too large.', 413, false)
    }
    try {
      const bounded = await readLimitedBody(request)
      if (bounded === null)
        return proxyError('FILE_TOO_LARGE', 'Request body is too large.', 413, false)
      body = bounded
    } catch {
      return proxyError('INVALID_REQUEST', 'Could not read the request body.', 400, false)
    }
  }

  // Account linking must use verified identity claims. A browser can edit the JSON
  // submitted to this proxy, including its claimed email verification status.
  const isAuthSync = request.method === 'POST' && safePath.join('/') === 'api/auth/sync'
  if (isAuthSync && session) {
    const { sub, email, name, nickname, picture, email_verified } = session.user
    body = JSON.stringify({ sub, email, name, nickname, picture, email_verified })
  }

  // The backend is the authorizer: it accepts the org owner OR any active
  // org_members row for the org named by the path. Path-scoped ids are no
  // longer compared against the session sub here — the session sub is the
  // caller's true identity and membership is resolved server-side.
  const headers = new Headers()
  const contentType = request.headers.get('content-type')
  if (isAuthSync) headers.set('content-type', 'application/json')
  else if (contentType) headers.set('content-type', contentType)
  // End-to-end trace correlation: the client stamps every call, and the
  // backend forwards it to the engine — don't drop it at the proxy hop.
  const requestId = request.headers.get('x-request-id')
  if (requestId) headers.set('x-request-id', requestId)
  // Retry key for the job POSTs: the backend dedupes it per caller.
  const idempotencyKey = request.headers.get('idempotency-key')
  if (idempotencyKey) headers.set('idempotency-key', idempotencyKey)
  if (process.env.SERVICE_TOKEN) headers.set('x-service-token', process.env.SERVICE_TOKEN)
  headers.set('x-verified-auth0-id', verifiedSub)
  const preferredOrg = request.cookies.get(ORG_COOKIE)?.value
  if (preferredOrg && safePath[1] === 'me') headers.set('x-player-org', preferredOrg)

  let backendRes: Response
  try {
    // Forward the query string — pagination/filter params live there.
    const search = request.nextUrl.search ?? ''
    backendRes = await fetch(`${BACKEND}/${safePath.join('/')}${search}`, {
      method: request.method,
      headers,
      body: hasBody ? body : undefined,
      redirect: 'manual',
      cache: 'no-store',
      signal: request.signal,
    })
  } catch {
    return proxyError('BAD_GATEWAY', 'Backend service is temporarily unavailable.', 502, true)
  }

  const responseHeaders = new Headers(backendRes.headers)
  for (const name of HOP_BY_HOP) responseHeaders.delete(name)
  // This handler is an identity proxy, not a cookie surface: the backend
  // authenticates the web app with headers, never by setting browser cookies.
  // Strip Set-Cookie so a compromised/misconfigured backend cannot plant one
  // on the app origin.
  responseHeaders.delete('set-cookie')
  responseHeaders.delete('server')
  responseHeaders.delete('x-powered-by')
  responseHeaders.set('cache-control', 'private, no-store')
  if (responseHeaders.has('content-encoding')) {
    // Fetch has already decoded the upstream content.
    responseHeaders.delete('content-encoding')
    responseHeaders.delete('content-length')
  }

  return new Response(backendRes.body, {
    status: backendRes.status,
    headers: responseHeaders,
  })
}

export async function GET(request: NextRequest, ctx: RouteContext) {
  return proxy(request, ctx)
}
export async function POST(request: NextRequest, ctx: RouteContext) {
  return proxy(request, ctx)
}
export async function PUT(request: NextRequest, ctx: RouteContext) {
  return proxy(request, ctx)
}
export async function PATCH(request: NextRequest, ctx: RouteContext) {
  return proxy(request, ctx)
}
export async function DELETE(request: NextRequest, ctx: RouteContext) {
  return proxy(request, ctx)
}
