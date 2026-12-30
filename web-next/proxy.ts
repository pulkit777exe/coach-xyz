import { NextResponse, NextRequest } from 'next/server'
import { getNeonAuth } from './lib/neonAuth'
import { buildCsp } from './lib/securityHeaders'

const publicRoutes = [
  '/',
  '/api',
  '/auth',
  '/login',
  '/signup',
  '/about',
  '/analyze',
  '/blog',
  '/contact',
  '/features',
  '/invite',
  '/match-demo',
  '/pricing',
  '/privacy',
  '/share',
  '/terms',
  '/images',
  '/coachxyz-mark.svg',
  '/fonts',
]

export async function proxy(request: NextRequest) {
  const nonce = crypto.randomUUID().replace(/-/g, '')
  const csp = buildCsp(nonce)
  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('content-security-policy', csp)
  const forwarded = new NextRequest(request, { headers })
  const auth = await getNeonAuth()
  const response = auth
    ? await auth.middleware({ loginUrl: '/auth/login', publicRoutes })(forwarded)
    : NextResponse.next({ request: { headers } })
  response.headers.set('content-security-policy', csp)
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)'],
}
