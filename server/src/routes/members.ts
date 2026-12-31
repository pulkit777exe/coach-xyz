import { boundedInt } from '../lib/env'
import { Elysia } from 'elysia'

import { badRequest, buildError } from '../lib/errors'
import {
  ORG_MANAGER_ROLES,
  ORG_MEMBER_INVITE_ROLES,
  ORG_MEMBER_ROLES,
  ORG_STAFF_ROLES,
  ensureOrgOwner,
  getOrgMember,
  inviteOrgMember,
  listOrgMembers,
  removeOrgMember,
  setOrgMemberGrants,
  setOrgMemberRole,
  type OrgMemberInviteRole,
  type OrgMemberRole,
} from '../lib/orgMembers'
import { orgRoleGuard, serviceGuard } from '../lib/serviceGuard'
import { listInvites, mintInvite, revokeInvite } from '../lib/invites'
import { deliverOrgInvite } from '../lib/orgInviteEmail'
import { listAuditLogs } from '../lib/audit'
import { GRANTS, type Grant } from '../lib/permissions'
import { EMAIL_RE, UUID_RE, auditOrg, authorizeOrg } from '../lib/orgRoute'

// Org-member management routes. The identity (service) guard applies globally;
// role gates are applied per route group via orgRoleGuard on dedicated (sub-)
// apps so each group's scoped hook never leaks to sibling routes.

const INVITE_ROLE_SET: ReadonlySet<string> = new Set(ORG_MEMBER_INVITE_ROLES)
const ROLE_SET: ReadonlySet<string> = new Set(ORG_MEMBER_ROLES)

export default new Elysia()
  .use(serviceGuard)
  .use(
    new Elysia()
      .use(orgRoleGuard(ORG_STAFF_ROLES))
      .get('/api/org/:auth0Id/members', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        await ensureOrgOwner(auth0Id)
        const members = await listOrgMembers(auth0Id)
        const verifiedAuth0Id = request.headers.get('x-verified-auth0-id')
        const current =
          members.find((m) => m.member_auth0_id && m.member_auth0_id === verifiedAuth0Id) ??
          (verifiedAuth0Id === auth0Id ? { role: 'owner' as const } : null)
        set.status = 200
        return {
          members,
          roles: [...ORG_MEMBER_ROLES],
          current_user_role: current?.role ?? null,
        }
      }),
  )
  .use(
    new Elysia()
      .use(orgRoleGuard(ORG_MANAGER_ROLES))
      .post('/api/org/:auth0Id/members', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const { email, role, send_email } = (body ?? {}) as {
          email?: unknown
          role?: unknown
          send_email?: unknown
        }
        if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
          return badRequest(set, 'A valid email is required')
        }
        if (typeof role !== 'string' || !INVITE_ROLE_SET.has(role)) {
          return badRequest(set, 'role must be one of ' + [...INVITE_ROLE_SET].join(', '))
        }
        const auth = await authorizeOrg(request, auth0Id, 'org.invite', {
          inviteRole: role as OrgMemberRole,
        })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const inviterAuth0Id = request.headers.get('x-verified-auth0-id') ?? auth0Id
        const member = await inviteOrgMember(auth0Id, inviterAuth0Id, {
          email: email as string,
          role: role as OrgMemberInviteRole,
        })
        if (!member) {
          return badRequest(set, 'Cannot invite the org owner')
        }
        audit(
          'member.invited',
          'org_member',
          member.id,
          {
            email: member.member_email,
            role: member.role,
            direct: true,
          },
          inviterAuth0Id,
        )
        set.status = 201
        const email_delivery =
          send_email === true
            ? await deliverOrgInvite(auth0Id, email.trim().toLowerCase())
            : undefined
        return { member, ...(email_delivery ? { email_delivery } : {}) }
      }),
  )
  .use(
    new Elysia()
      .use(orgRoleGuard(ORG_MANAGER_ROLES))
      // Token-based invites (§7): mint a single-use link instead of adding
      // the row directly. The raw token is returned once for the invite
      // email; only its hash is stored.
      .post('/api/org/:auth0Id/invites', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const { email, role, send_email } = (body ?? {}) as {
          email?: unknown
          role?: unknown
          send_email?: unknown
        }
        if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
          return badRequest(set, 'A valid email is required')
        }
        if (typeof role !== 'string' || !INVITE_ROLE_SET.has(role)) {
          return badRequest(set, 'role must be one of ' + [...INVITE_ROLE_SET].join(', '))
        }
        const auth = await authorizeOrg(request, auth0Id, 'org.invite', {
          inviteRole: role as OrgMemberRole,
        })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const createdBy = request.headers.get('x-verified-auth0-id') ?? auth0Id
        const minted = await mintInvite(auth0Id, createdBy, {
          email,
          role: role as OrgMemberInviteRole,
        })
        if (!minted) {
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Could not create invitation', true)
        }
        set.status = 201
        const email_delivery =
          send_email === true
            ? await deliverOrgInvite(auth0Id, minted.invite.email, minted.token)
            : undefined
        return {
          invite: minted.invite,
          token: minted.token,
          ...(email_delivery ? { email_delivery } : {}),
        }
      })
      .get('/api/org/:auth0Id/invites', async ({ params, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        set.status = 200
        return { invites: await listInvites(auth0Id) }
      })
      .post('/api/org/:auth0Id/invites/:id/revoke', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !id || !UUID_RE.test(id)) {
          return badRequest(set, 'Invalid invite id')
        }
        const revoked = await revokeInvite(auth0Id, id)
        if (!revoked) {
          set.status = 404
          return buildError('NOT_FOUND', 'Invitation not found or already used', false)
        }
        audit('member.invite_revoked', 'org_invite', id)
        set.status = 200
        return { revoked: true }
      })
      .get('/api/org/:auth0Id/audit', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const auth = await authorizeOrg(request, auth0Id, 'org.audit')
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const url = new URL(request.url)
        const limit = boundedInt(url.searchParams.get('limit'), 50, 1, 200)
        set.status = 200
        return { logs: await listAuditLogs(auth0Id, limit) }
      }),
  )
  .use(
    new Elysia()
      .use(orgRoleGuard(['owner']))
      .patch('/api/org/:auth0Id/members/:id/role', async ({ params, body, request, set }) => {
        const { auth0Id, id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !id) {
          return badRequest(set, 'Missing auth0Id or member id')
        }
        if (!UUID_RE.test(id)) {
          return badRequest(set, 'Invalid member id')
        }
        const { role } = (body ?? {}) as { role?: unknown }
        if (typeof role !== 'string' || !ROLE_SET.has(role) || role === 'owner') {
          return badRequest(
            set,
            'role must be one of ' + [...ROLE_SET].filter((r) => r !== 'owner').join(', '),
          )
        }
        const target = await getOrgMember(auth0Id, id)
        if (!target) {
          set.status = 404
          return buildError('NOT_FOUND', 'Member not found', false)
        }
        if (target.role === 'owner') {
          return badRequest(set, "The owner's role cannot be changed")
        }
        const updated = await setOrgMemberRole(auth0Id, id, role as OrgMemberRole)
        if (!updated) {
          set.status = 404
          return buildError('NOT_FOUND', 'Member not found', false)
        }
        audit('member.role_changed', 'org_member', id, {
          from: target.role,
          to: role,
        })
        set.status = 200
        return { member: updated }
      }),
  )
  .use(
    new Elysia()
      .use(orgRoleGuard(['owner']))
      // Permission flags on a person (e.g. medical.read, billing.view) — the
      // replacement for the old analyst/medical roles. Owner-granted, audited.
      .patch('/api/org/:auth0Id/members/:id/grants', async ({ params, body, request, set }) => {
        const { auth0Id, id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !id || !UUID_RE.test(id)) {
          return badRequest(set, 'Invalid member id')
        }
        const { grants } = (body ?? {}) as { grants?: unknown }
        if (!Array.isArray(grants) || grants.some((g) => typeof g !== 'string')) {
          return badRequest(set, 'grants must be an array of strings')
        }
        const known: ReadonlySet<string> = new Set(GRANTS)
        const unknown = grants.filter((g) => !known.has(g as string))
        if (unknown.length > 0) {
          return badRequest(
            set,
            `Unknown grant(s): ${unknown.join(', ')}. Allowed: ${GRANTS.join(', ')}`,
          )
        }
        const target = await getOrgMember(auth0Id, id)
        if (!target) {
          set.status = 404
          return buildError('NOT_FOUND', 'Member not found', false)
        }
        const updated = await setOrgMemberGrants(auth0Id, id, grants as Grant[])
        if (!updated) {
          set.status = 404
          return buildError('NOT_FOUND', 'Member not found', false)
        }
        audit('member.grants_changed', 'org_member', id, {
          from: target.grants,
          to: updated.grants,
        })
        set.status = 200
        return { member: updated }
      }),
  )
  .use(
    new Elysia()
      .use(orgRoleGuard(['owner']))
      .delete('/api/org/:auth0Id/members/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !id) {
          return badRequest(set, 'Missing auth0Id or member id')
        }
        if (!UUID_RE.test(id)) {
          return badRequest(set, 'Invalid member id')
        }
        const members = await listOrgMembers(auth0Id)
        const target = members.find((m) => m.id === id)
        if (!target) {
          set.status = 404
          return buildError('NOT_FOUND', 'Member not found', false)
        }
        const ownerCount = members.filter((m) => m.role === 'owner').length
        if (target.role === 'owner' && ownerCount <= 1) {
          return badRequest(set, 'Cannot remove the last owner')
        }
        const removed = await removeOrgMember(auth0Id, id)
        if (!removed) {
          set.status = 404
          return buildError('NOT_FOUND', 'Member not found', false)
        }
        audit('member.removed', 'org_member', id, {
          email: target.member_email,
          role: target.role,
        })
        set.status = 200
        return { deleted: true }
      }),
  )
