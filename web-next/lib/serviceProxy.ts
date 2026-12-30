// Pure helpers for the identity proxy route handler. Kept framework-free so
// they can be unit-tested without spinning up Next.

/**
 * /api/org/:auth0Id/...   → ["api", "org", :auth0Id, ...]
 * /api/auth/user/:auth0Id/... → ["api", "auth", "user", :auth0Id, ...]
 * /api/email/:auth0Id/... → ["api", "email", :auth0Id, ...]
 */
export function resourceAuth0Id(path: string[]): string | undefined {
  if (path.length >= 3 && path[0] === 'api' && path[1] === 'org') return path[2]
  if (path.length >= 3 && path[0] === 'api' && path[1] === 'email') return path[2]
  if (path.length >= 4 && path[0] === 'api' && path[1] === 'auth' && path[2] === 'user') {
    return path[3]
  }
  return undefined
}

/**
 * Self-scoped routes (/api/me/*) carry no auth0Id in the path — the verified
 * session identity is the resource owner by definition.
 */
export function isSelfPath(path: string[]): boolean {
  return path.length >= 2 && path[0] === 'api' && path[1] === 'me'
}

/** /api/auth/sync has no path-scoped id — identity comes from body.sub. */
export function isIdentityPath(path: string[]): boolean {
  const syncMatch =
    path.length === 3 && path[0] === 'api' && path[1] === 'auth' && path[2] === 'sync'
  return (
    syncMatch || isStaticVocabPath(path) || resourceAuth0Id(path) !== undefined || isSelfPath(path)
  )
}

/**
 * Static vocab paths (no identity content — same bytes for every caller).
 * Currently only sport vocabularies: /api/sports/:sport/positions. The
 * backend still validates the sport segment; the session gate stays on
 * (signed-in users only) even though nothing identity-bearing is served.
 */
export function isStaticVocabPath(path: string[]): boolean {
  return (
    path.length === 4 &&
    path[0] === 'api' &&
    path[1] === 'sports' &&
    /^[a-z]+$/i.test(path[2] ?? '') &&
    path[3] === 'positions'
  )
}

/** Decode a percent-encoded identity path. */
export function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Decode + validate catch-all path segments for the identity proxy.
 * Returns null when any segment decodes to something unsafe — dot segments,
 * embedded slashes (%2F in raw segments is what URL-decoding produces), or
 * backslashes — so the backend can never see a reconstituted traversal path.
 */
export function sanitizeServicePath(path: string[]): string[] | null {
  const out: string[] = []
  for (const raw of path) {
    const decoded = decodePathSegment(raw)
    if (
      decoded.length === 0 ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\')
    ) {
      return null
    }
    out.push(decoded)
  }
  return out
}
