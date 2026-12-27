import { retainRows } from './retention'
import { createHash, randomBytes } from 'node:crypto'
import type { SQL } from 'bun'

import { withHistoryStoreOrThrow } from './historyStore'
import { inviteOrgMember, type OrgMemberInviteRole } from './orgMembers'
import { envInt } from './env'

// ── Organization invitations (§7) ───────────────────────────────────────────
// Staff invites are token-based: cryptographically random, stored hashed,
// short-lived (7 days), single-use, revocable. The raw token is returned once
// at mint time (for the invite email link) and never stored.

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type OrgInvite = {
  id: string
  org_auth0_id: string
  email: string
  role: OrgMemberInviteRole
  created_by: string | null
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
  created_at: string
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export const mintInvite = async (
  orgAuth0Id: string,
  createdBy: string,
  input: { email: string; role: OrgMemberInviteRole },
): Promise<{ invite: OrgInvite; token: string } | null> => {
  const email = input.email.trim().toLowerCase()
  if (!email) return null
  const token = randomBytes(32).toString('hex')
  const created = await withHistoryStoreOrThrow(async (db) => {
    const rows = await db<OrgInvite[]>`
      insert into org_invites (org_auth0_id, email, role, token_hash, created_by, expires_at)
      values (
        ${orgAuth0Id},
        ${email},
        ${input.role},
        ${hashToken(token)},
        ${createdBy},
        now() + (${INVITE_TTL_MS} || ' milliseconds')::interval
      )
      returning id, org_auth0_id, email, role, created_by, expires_at,
        accepted_at, revoked_at, created_at;
    `
    return rows?.[0] ?? null
  })
  if (!created) return null
  return { invite: created, token }
}

export const listInvites = async (orgAuth0Id: string): Promise<OrgInvite[]> => {
  return (
    (await withHistoryStoreOrThrow(async (db) => {
      const rows = await db<OrgInvite[]>`
      select id, org_auth0_id, email, role, created_by, expires_at,
        accepted_at, revoked_at, created_at
      from org_invites
      where org_auth0_id = ${orgAuth0Id}
      order by created_at desc;
    `
      return rows ?? []
    })) ?? []
  )
}

export const revokeInvite = async (orgAuth0Id: string, inviteId: string): Promise<boolean> => {
  return (
    (await withHistoryStoreOrThrow(async (db) => {
      const rows = await db<{ id: string }[]>`
      update org_invites set revoked_at = now()
      where org_auth0_id = ${orgAuth0Id}
        and id = ${inviteId}
        and accepted_at is null
        and revoked_at is null
      returning id;
    `
      return Boolean(rows?.[0])
    })) ?? false
  )
}

export type AcceptInviteResult =
  { ok: true; orgAuth0Id: string; role: OrgMemberInviteRole } | { ok: false; error: string }

class InviteLinkError extends Error {
  constructor(message = 'Invitation could not be accepted') {
    super(message)
    this.name = 'InviteLinkError'
  }
}

/**
 * Redeem an invite token for the verified caller. Single-use: the row is
 * marked accepted and the member link is created in the same transaction so a
 * link failure rolls the token back (it is not consumed without membership).
 * Expired/revoked/consumed tokens are rejected uniformly.
 */
export const acceptInvite = async (
  token: string,
  callerAuth0Id: string,
): Promise<AcceptInviteResult> => {
  if (!token || typeof token !== 'string')
    return { ok: false, error: 'Invalid or expired invitation' }
  try {
    return await withHistoryStoreOrThrow(async (db) =>
      db.begin(async (tx) => {
        const rows = await tx<OrgInvite[]>`
      update org_invites set accepted_at = now()
      where token_hash = ${hashToken(token)}
        and accepted_at is null
        and revoked_at is null
        and expires_at > now()
      returning org_auth0_id, email, role, created_by;
    `
        const invite = rows?.[0]
        if (!invite) return { ok: false as const, error: 'Invalid or expired invitation' }
        const [account] = await tx<
          { auth0_id: string; email: string | null; email_verified: boolean }[]
        >`
          select auth0_id, email, email_verified from coach_users
          where auth0_id = ${callerAuth0Id} or ${callerAuth0Id} = any(linked_auth0_ids)
          order by (auth0_id = ${callerAuth0Id}) desc limit 1
        `
        if (
          !account?.email_verified ||
          account.email?.trim().toLowerCase() !== invite.email.trim().toLowerCase()
        ) {
          throw new InviteLinkError('Sign in with the verified email address on your invitation.')
        }
        // Link the verified account that owns the invited email.
        const linked = await inviteOrgMember(
          invite.org_auth0_id,
          invite.created_by ?? callerAuth0Id,
          {
            email: invite.email,
            role: invite.role as OrgMemberInviteRole,
          },
          tx as unknown as SQL,
        )
        if (!linked || linked.member_auth0_id !== account.auth0_id) {
          // Force rollback so the invite token is not consumed.
          throw new InviteLinkError()
        }
        if (invite.role === 'player') {
          // A player may explicitly join different academies. Only link a
          // unique roster record in the invited academy, never another academy.
          const candidates = await tx<{ id: string }[]>`
            select id from students where auth0_id = ${invite.org_auth0_id}
              and lower(trim(email)) = lower(trim(${invite.email}))
              and (account_auth0_id is null or account_auth0_id = ${account.auth0_id})
            limit 2 for update
          `
          if (candidates.length === 1 && candidates[0]) {
            await tx`update students set account_auth0_id = ${account.auth0_id}, updated_at = now()
              where id = ${candidates[0].id}`
            await tx`update coach_users set role = 'player', updated_at = now()
              where auth0_id = ${account.auth0_id}`
          }
        }
        return {
          ok: true as const,
          orgAuth0Id: invite.org_auth0_id,
          role: invite.role as OrgMemberInviteRole,
        }
      }),
    )
  } catch (error) {
    if (error instanceof InviteLinkError) {
      return { ok: false, error: error.message }
    }
    return { ok: false, error: 'Invitation service unavailable' }
  }
}

export const orgInviteRetentionDays = (): number => envInt('ORG_INVITE_RETENTION_DAYS', 30, 1, 3650)

/**
 * Delete old terminal/expired invites. Never deletes a pending unexpired invite.
 */
export const pruneOrgInvites = async (days = orgInviteRetentionDays()): Promise<number> =>
  retainRows('org_invites', Math.max(1, Math.floor(days)))
