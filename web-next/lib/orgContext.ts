import { ORG_COOKIE } from './orgCookie'
import type { OrgMemberRole } from './members'

// Org-call scoping role — an alias of the single membership vocabulary
// (ORG_MEMBER_ROLES in lib/members.ts). Kept as a named alias (not a
// second literal union) so a server-side role addition cannot silently
// desync scoping from membership.
export type OrgRole = OrgMemberRole

export type OrgContext = {
  /** The auth0Id to scope every org/email/auth-user call against. */
  auth0Id: string
  /** The caller's role within that org (owner fast-path default). */
  role: OrgRole
}

/**
 * Pure org-context decision: given the caller's own sub and their memberships,
 * pick the primary org. An explicit cookie preference wins when it names an
 * org the caller actually belongs to; a configured personal workspace is
 * the next default. A seeded empty personal workspace does not hide an
 * academy membership. Fresh accounts with no memberships use their own sub.
 * Never trusts the cookie blindly — the
 * caller's role always comes from the membership row.
 *
 * Lives in this pure module (not lib/serverData) so client components — the
 * settings shell in particular — can resolve org context from getMyOrgs()
 * without pulling in server-only react.cache / next/headers.
 */
export function resolveOrgContext(
  ownSub: string | undefined,
  orgs: Array<{ org_auth0_id: string; role: OrgRole; has_workspace_data?: boolean }>,
  preferredOrgId?: string | null,
  accountRole?: string | null,
): OrgContext {
  if (preferredOrgId) {
    const preferred = orgs.find((o) => o.org_auth0_id === preferredOrgId)
    if (preferred) return { auth0Id: preferred.org_auth0_id, role: preferred.role }
  }
  // Player-born accounts may later become coaches. Their auto-seeded personal
  // owner row should not conceal a real staff workspace on a fresh device.
  const owned =
    orgs.find((o) => o.role === 'owner' && o.has_workspace_data !== undefined) ??
    orgs.find((o) => o.org_auth0_id === ownSub && o.role === 'owner')
  if (
    owned?.has_workspace_data !== true &&
    (owned?.has_workspace_data === false || accountRole === 'player')
  ) {
    const personalId = owned?.org_auth0_id ?? ownSub
    const primary =
      orgs.find((o) => o.org_auth0_id !== personalId && o.role !== 'player') ??
      orgs.find((o) => o.org_auth0_id !== personalId && o.role === 'player')
    if (primary) return { auth0Id: primary.org_auth0_id, role: primary.role }
  }
  const primary = owned ?? orgs[0]
  if (primary) return { auth0Id: primary.org_auth0_id, role: primary.role }
  return { auth0Id: ownSub ?? '', role: 'owner' }
}

/** Read the org-switcher preference cookie in the browser (null outside DOM). */
export function preferredOrgCookie(): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${ORG_COOKIE}=([^;]*)`))
  if (match?.[1] === undefined) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}
