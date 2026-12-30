import { Elysia } from 'elysia'
import { buildError } from './errors'
import { getMemberRole, listOrgMembers } from './orgMembers'
import type { OrgMemberRole } from './orgMembers'
import { timingSafeEqual } from 'node:crypto'
import { resolveAuth0Id } from './users'
import { envString } from './env'

// ── Service-to-service identity guard ────────────────────────────────────────
// The web app (Next.js) sits between the browser and this server. The proxy
// injects HEADERS.serviceToken (shared secret) and HEADERS.verifiedAuth0Id
// (the session's verified Auth0 sub). Identity-bearing routes must never trust
// the auth0Id in the path/body alone — this guard enforces that, so a logged-in
// caller cannot read or modify another account's data.
//
// When process.env.SERVICE_TOKEN is **unset**, the guard is inert so local
// development (web pointed straight at the server) keeps working.

export const SERVICE_HEADERS = {
  token: 'x-service-token',
  verifiedAuth0Id: 'x-verified-auth0-id',
} as const

export function serviceGuardEnabled(): boolean {
  return Boolean(envString('SERVICE_TOKEN'))
}

/**
 * Active shared secrets, newest first. `SERVICE_TOKEN_PREVIOUS` lets a deploy
 * accept the outgoing secret during a rotation window without dropping
 * in-flight service calls or attribution tokens. Unset/duplicate entries are
 * ignored; when `SERVICE_TOKEN` is unset the guard stays disabled (local dev).
 */
export function serviceTokenSecrets(): string[] {
  const current = envString('SERVICE_TOKEN')
  if (!current) return []
  const previous = envString('SERVICE_TOKEN_PREVIOUS')
  return previous && previous !== current ? [current, previous] : [current]
}

/** Constant-time check of a presented shared secret against the active secrets. */
export function serviceTokenMatches(presented: string | null | undefined): boolean {
  const secrets = serviceTokenSecrets()
  if (secrets.length === 0) return true // guard disabled (local dev)
  if (!presented) return false
  const provided = Buffer.from(presented)
  let matched = false
  for (const expected of secrets) {
    const candidate = Buffer.from(expected)
    if (provided.length === candidate.length && timingSafeEqual(provided, candidate)) {
      matched = true
    }
  }
  return matched
}

/**
 * Fail-closed boot check: with REQUIRE_SERVICE_TOKEN=1 (set it in every
 * production deploy) the server refuses to boot without SERVICE_TOKEN.
 * Without the secret every guard returns ok — a missing env var would
 * silently open all org/email/auth/me routes. Local dev leaves both unset.
 */
export function assertServiceGuardConfigured(): void {
  if (envString('REQUIRE_SERVICE_TOKEN') === '1' && !serviceGuardEnabled()) {
    throw new Error(
      'REQUIRE_SERVICE_TOKEN=1 but SERVICE_TOKEN is unset — refusing to boot with the identity boundary disabled.',
    )
  }
}

let warnedAboutDisabledGuard = false
function maybeLogDisabled() {
  if (serviceGuardEnabled() || warnedAboutDisabledGuard) return
  warnedAboutDisabledGuard = true
  console.warn(
    JSON.stringify({
      type: 'service_guard_disabled',
      message:
        'SERVICE_TOKEN not set — browser is expected to call this server directly. Set it on both server and web app to enforce the identity boundary.',
      timestamp: new Date().toISOString(),
    }),
  )
}

export type ServiceIdentityCheck =
  { ok: true } | { ok: false; status: 403; body: ReturnType<typeof buildError> }

/**
 * Verifies a request's service headers against the resource owner's auth0Id.
 * Returns `{ ok: true }` when the guard is disabled or the request is legit.
 *
 * `self` routes (/api/me/*) carry no auth0Id in path or body — the verified id
 * is the resource owner by definition, so a present verified id suffices.
 *
 * `memberRole` (from getMemberRole) authorizes a caller who is not the resource
 * owner but holds an ACTIVE org membership for the org named by the resource id
 * (multi-coach data access). It is only meaningful on org-scoped paths, so
 * callers must derive it via getMemberRole for /api/org|email/:id and
 * /api/auth/user/:id — never trust a raw memberRole from the wire.
 */
export function verifyServiceIdentity(
  token: string | null,
  verifiedAuth0Id: string | null,
  resourceAuth0Id: string | null | undefined,
  opts: {
    self?: boolean
    memberRole?: OrgMemberRole | null
    allowedMemberRoles?: readonly OrgMemberRole[]
  } = {},
): ServiceIdentityCheck {
  if (!serviceGuardEnabled()) {
    maybeLogDisabled()
    return { ok: true }
  }

  // Constant-time token compare — accepts the current or rotation-window secret.
  if (!serviceTokenMatches(token)) {
    return {
      ok: false,
      status: 403,
      body: buildError('FORBIDDEN', 'Invalid service credentials', false),
    }
  }

  if (!verifiedAuth0Id) {
    return {
      ok: false,
      status: 403,
      body: buildError('FORBIDDEN', 'Missing verified identity', false),
    }
  }

  if (opts.self) return { ok: true }

  if (!resourceAuth0Id) {
    return {
      ok: false,
      status: 403,
      body: buildError('FORBIDDEN', 'Missing requested account', false),
    }
  }

  if (verifiedAuth0Id === resourceAuth0Id) return { ok: true }

  // Cross-account access via org membership. Some trees (notably
  // /api/auth/user/*, where the resource id is the coach's own account and the
  // rows include full summaries) must not grant player-role members read
  // access to another account — restrict those trees via allowedMemberRoles.
  if (
    opts.memberRole &&
    (!opts.allowedMemberRoles || opts.allowedMemberRoles.includes(opts.memberRole))
  ) {
    return { ok: true }
  }

  return {
    ok: false,
    status: 403,
    body: buildError(
      'FORBIDDEN',
      'Authenticated identity does not match the requested account',
      false,
    ),
  }
}

/** True for identity-bearing paths whose resource id names an ORG (not a self route). */
function isOrgScopedPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/org/') ||
    pathname.startsWith('/api/email/') ||
    pathname.startsWith('/api/auth/user/')
  )
}

export async function resolveMemberRoleForPath(
  pathname: string,
  orgAuth0Id: string,
  verifiedAuth0Id: string,
): Promise<OrgMemberRole | null> {
  if (!isOrgScopedPath(pathname) || !orgAuth0Id || orgAuth0Id === verifiedAuth0Id) return null
  try {
    return await getMemberRole(orgAuth0Id, verifiedAuth0Id)
  } catch {
    // DB unavailable — deny by treating the caller as a non-member.
    return null
  }
}

export type OrgRoleCheck =
  { ok: true } | { ok: false; status: 403; body: ReturnType<typeof buildError> }

export type OrgRoleMember = {
  member_auth0_id: string | null
  role: OrgMemberRole
}

/**
 * Pure decision rule for the org-membership role guard. `members` is the org's
 * member list (documents the org_members rows; passed in so this stays testable
 * without a DB). Access is granted when:
 *  - the service guard is disabled (SERVICE_TOKEN unset — local dev), OR
 *  - the caller has an org_members row for this org with a role in
 *    `requiredRoles`, OR
 *  - the caller owns the org (verifiedAuth0Id === orgAuth0Id) and "owner" is in
 *    `requiredRoles` — owner rows are lazily seeded on first read, so the owner
 *    must pass even before their org_members row exists.
 * Everything else is denied with 403.
 */
export function verifyOrgRole(opts: {
  verifiedAuth0Id: string | null
  orgAuth0Id: string
  requiredRoles: readonly OrgMemberRole[]
  members: OrgRoleMember[] | null
}): OrgRoleCheck {
  const { verifiedAuth0Id, orgAuth0Id, requiredRoles, members } = opts

  if (!serviceGuardEnabled()) {
    maybeLogDisabled()
    return { ok: true }
  }

  if (!verifiedAuth0Id) {
    return {
      ok: false,
      status: 403,
      body: buildError('FORBIDDEN', 'Missing verified identity', false),
    }
  }

  const callerRole = members?.find(
    (m) => m.member_auth0_id && m.member_auth0_id === verifiedAuth0Id,
  )?.role
  if (callerRole && requiredRoles.includes(callerRole)) return { ok: true }

  if (verifiedAuth0Id === orgAuth0Id && requiredRoles.includes('owner')) {
    return { ok: true }
  }

  return {
    ok: false,
    status: 403,
    body: buildError('FORBIDDEN', 'Insufficient role for this organization', false),
  }
}

/**
 * Elysia plugin scoping org-member routes to callers holding at least one of
 * `requiredRoles` on the org named by `params.auth0Id`. Compose it on dedicated
 * (sub-)app route groups — scoped hooks are captured by the instance they are
 * declared on, so mounting one plugin per role group keeps routes isolated.
 */
export const orgRoleGuard = (requiredRoles: readonly OrgMemberRole[]) =>
  new Elysia({
    name: `orgRoleGuard:${requiredRoles.join('|')}`,
  }).onBeforeHandle({ as: 'scoped' }, async ({ request, params, set }) => {
    if (!serviceGuardEnabled()) {
      maybeLogDisabled()
      return
    }
    const auth0Id =
      typeof (params as Record<string, unknown>)?.auth0Id === 'string'
        ? ((params as Record<string, unknown>).auth0Id as string)
        : undefined
    if (!auth0Id) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Missing auth0Id parameter', false)
    }
    const rawId = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
    const verifiedAuth0Id = rawId && rawId !== auth0Id ? await resolveAuth0Id(rawId) : rawId
    // Owner fast-path: the org owner always holds the owner role (rows are
    // lazily seeded), so skip the member-list DB round-trip entirely.
    if (verifiedAuth0Id === auth0Id && requiredRoles.includes('owner')) {
      return
    }
    let members: OrgRoleMember[] | null = null
    try {
      members = await listOrgMembers(auth0Id)
    } catch {
      // DB unavailable — fail the check below on empty membership.
    }
    const outcome = verifyOrgRole({
      verifiedAuth0Id,
      orgAuth0Id: auth0Id,
      requiredRoles,
      members,
    })
    if (!outcome.ok) {
      set.status = outcome.status
      return outcome.body
    }
  })

/** Roles allowed cross-account access on /api/auth/user/* trees. The resource
 * id is the coach's own account (analyses carry full summary_json), so players
 * must not read another account's dashboard — they use self-scoped /api/me/*
 * instead. All staff roles are in: reviewing analyses is their job. */
export const AUTH_USER_ALLOWED_MEMBER_ROLES: readonly OrgMemberRole[] = [
  'owner',
  'head_coach',
  'junior_coach',
]

const isAuthUserPath = (url: string): boolean => {
  try {
    return new URL(url).pathname.startsWith('/api/auth/user/')
  } catch {
    return false
  }
}

/**
 * `/api/me` and `/api/me/...` only. A bare `startsWith('/api/me')` would also
 * classify a future `/api/members` or `/api/metrics` route as self-scoped and
 * skip the resource-owner check entirely.
 */
export const isSelfPath = (url: string): boolean => {
  try {
    const pathname = new URL(url).pathname
    return pathname === '/api/me' || pathname.startsWith('/api/me/')
  } catch {
    return false
  }
}

/**
 * Elysia plugin for identity-bearing route trees. For path-scoped routes the
 * resource owner is `params.auth0Id` (e.g. /api/org/:auth0Id/...); for the
 * onboarding sync route it is `body.sub`.
 */
export const serviceGuard = new Elysia({ name: 'serviceGuard' }).onBeforeHandle(
  { as: 'global' },
  async ({ request, params, body, set }) => {
    if (!serviceGuardEnabled()) {
      maybeLogDisabled()
      return
    }

    const pathAuth0Id =
      typeof (params as Record<string, unknown>)?.auth0Id === 'string'
        ? ((params as Record<string, unknown>).auth0Id as string)
        : undefined
    const bodyAuth0Id =
      body && typeof body === 'object' && typeof (body as Record<string, unknown>).sub === 'string'
        ? ((body as Record<string, unknown>).sub as string)
        : undefined
    const resourceAuth0Id = pathAuth0Id ?? bodyAuth0Id

    const rawId = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
    const pathname = new URL(request.url).pathname
    const verifiedAuth0Id =
      rawId &&
      rawId !== resourceAuth0Id &&
      isOrgScopedPath(pathname) &&
      serviceTokenMatches(request.headers.get(SERVICE_HEADERS.token))
        ? await resolveAuth0Id(rawId)
        : rawId
    const memberRole =
      resourceAuth0Id &&
      verifiedAuth0Id &&
      serviceTokenMatches(request.headers.get(SERVICE_HEADERS.token))
        ? await resolveMemberRoleForPath(
            new URL(request.url).pathname,
            resourceAuth0Id,
            verifiedAuth0Id,
          )
        : null

    const outcome = verifyServiceIdentity(
      request.headers.get(SERVICE_HEADERS.token),
      verifiedAuth0Id,
      resourceAuth0Id,
      {
        self: isSelfPath(request.url),
        memberRole,
        allowedMemberRoles: isAuthUserPath(request.url)
          ? AUTH_USER_ALLOWED_MEMBER_ROLES
          : undefined,
      },
    )
    if (!outcome.ok) {
      set.status = outcome.status
      return outcome.body
    }
  },
)
