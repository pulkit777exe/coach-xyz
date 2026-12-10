import { Elysia } from 'elysia'

import { badRequest, buildError } from '../lib/errors'
import {
  addTeamMember,
  createTeam,
  deleteTeam,
  getTeam,
  listTeamMembers,
  listTeams,
  removeTeamMember,
  renameTeam,
} from '../lib/teams'
import { orgRoleGuard, serviceGuard } from '../lib/serviceGuard'
import { getMemberAccess, ORG_MEMBER_ROLES } from '../lib/orgMembers'
import { getStudent } from '../lib/orgData'
import { UUID_RE, auditOrg, authorizeOrg } from '../lib/orgRoute'
import { resolveCaller } from '../lib/caller'

/** Guard: membership + permission + (for team-scoped routes) team scope. */
const guard = async (
  orgAuth0Id: string,
  request: Request,
  set: { status?: number | string },
  permission: Parameters<typeof authorizeOrg>[2],
  teamId?: string,
) => {
  const auth = await authorizeOrg(request, orgAuth0Id, permission, { teamId: teamId ?? null })
  if (!auth.ok) {
    set.status = auth.status
    return auth.body
  }
  return { caller: auth.caller }
}

// Team management routes. orgRoleGuard keeps every route member-scoped;
// in-handler permission + team-scope checks layer §4 semantics on top.
export default new Elysia()
  .use(serviceGuard)
  .use(
    new Elysia()
      .use(orgRoleGuard(ORG_MEMBER_ROLES))
      .get('/api/org/:auth0Id/teams', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const auth = await authorizeOrg(request, auth0Id, 'team.read')
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const caller = auth.caller
        const all = await listTeams(auth0Id)
        if (caller.role === 'owner') {
          set.status = 200
          return { teams: all }
        }
        const mine = new Set(caller.teamIds)
        set.status = 200
        return { teams: all.filter((t) => mine.has(t.id)) }
      })
      .post('/api/org/:auth0Id/teams', async ({ params, request, body, set }) => {
        const { auth0Id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const g = await guard(auth0Id, request, set, 'team.create')
        if (!('caller' in g)) return g
        const { name, sport } = (body ?? {}) as {
          name?: unknown
          sport?: unknown
        }
        if (typeof name !== 'string' || !name.trim()) {
          return badRequest(set, 'name is required')
        }
        if (sport !== undefined && sport !== null && typeof sport !== 'string') {
          return badRequest(set, 'sport must be a string')
        }
        const team = await createTeam(auth0Id, {
          name,
          sport: typeof sport === 'string' ? sport : null,
        })
        if (!team) {
          return badRequest(set, 'Could not create team')
        }
        audit('team.created', 'team', team.id, {
          name: team.name,
        })
        set.status = 201
        return { team }
      }),
  )
  .use(
    new Elysia()
      .use(orgRoleGuard(['owner', 'head_coach', 'junior_coach', 'player']))
      .get('/api/org/:auth0Id/teams/:teamId', async ({ params, request, set }) => {
        const { auth0Id, teamId } = params
        if (!auth0Id || !teamId || !UUID_RE.test(teamId)) {
          return badRequest(set, 'Invalid team id')
        }
        const g = await guard(auth0Id, request, set, 'team.read', teamId)
        if (!('caller' in g)) return g
        const team = await getTeam(auth0Id, teamId)
        if (!team) {
          set.status = 404
          return buildError('NOT_FOUND', 'Team not found', false)
        }
        set.status = 200
        return { team }
      })
      .patch('/api/org/:auth0Id/teams/:teamId', async ({ params, request, body, set }) => {
        const { auth0Id, teamId } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !teamId || !UUID_RE.test(teamId)) {
          return badRequest(set, 'Invalid team id')
        }
        const g = await guard(auth0Id, request, set, 'team.manage', teamId)
        if (!('caller' in g)) return g
        const { name } = (body ?? {}) as { name?: unknown }
        if (typeof name !== 'string' || !name.trim()) {
          return badRequest(set, 'name is required')
        }
        const team = await renameTeam(auth0Id, teamId, name)
        if (!team) {
          set.status = 404
          return buildError('NOT_FOUND', 'Team not found', false)
        }
        audit('team.renamed', 'team', team.id, {
          name: team.name,
        })
        set.status = 200
        return { team }
      })
      .delete('/api/org/:auth0Id/teams/:teamId', async ({ params, request, set }) => {
        const { auth0Id, teamId } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !teamId || !UUID_RE.test(teamId)) {
          return badRequest(set, 'Invalid team id')
        }
        // Deletion is an owner action; head coaches manage (not destroy) teams.
        const g = await guard(auth0Id, request, set, 'team.delete', teamId)
        if (!('caller' in g)) return g
        const removed = await deleteTeam(auth0Id, teamId)
        if (!removed) {
          set.status = 404
          return buildError('NOT_FOUND', 'Team not found', false)
        }
        audit('team.deleted', 'team', teamId)
        set.status = 200
        return { deleted: true }
      })
      .get('/api/org/:auth0Id/teams/:teamId/members', async ({ params, request, set }) => {
        const { auth0Id, teamId } = params
        if (!auth0Id || !teamId || !UUID_RE.test(teamId)) {
          return badRequest(set, 'Invalid team id')
        }
        const g = await guard(auth0Id, request, set, 'team.read', teamId)
        if (!('caller' in g)) return g
        if (!(await getTeam(auth0Id, teamId))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Team not found', false)
        }
        set.status = 200
        return { members: await listTeamMembers(teamId) }
      })
      .post('/api/org/:auth0Id/teams/:teamId/members', async ({ params, request, body, set }) => {
        const { auth0Id, teamId } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !teamId || !UUID_RE.test(teamId)) {
          return badRequest(set, 'Invalid team id')
        }
        const g = await guard(auth0Id, request, set, 'team.manage_members', teamId)
        if (!('caller' in g)) return g
        if (!(await getTeam(auth0Id, teamId))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Team not found', false)
        }
        const { member_auth0_id, student_id, role } = (body ?? {}) as {
          member_auth0_id?: unknown
          student_id?: unknown
          role?: unknown
        }
        if (
          (typeof member_auth0_id !== 'string' || !member_auth0_id.trim()) &&
          (typeof student_id !== 'string' || !UUID_RE.test(student_id))
        ) {
          return badRequest(set, 'member_auth0_id or a valid student_id is required')
        }
        if (role !== undefined && role !== 'coach' && role !== 'player') {
          return badRequest(set, 'role must be coach or player')
        }
        if (typeof student_id === 'string' && UUID_RE.test(student_id)) {
          const student = await getStudent(auth0Id, student_id)
          if (!student) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found in this organization', false)
          }
        }
        if (typeof member_auth0_id === 'string' && member_auth0_id.trim()) {
          const memberId = member_auth0_id.trim()
          if (memberId !== auth0Id) {
            // member_auth0_id is an Auth0 subject, not an org_members row UUID.
            const orgMember = await getMemberAccess(auth0Id, memberId)
            if (!orgMember) {
              set.status = 404
              return buildError('NOT_FOUND', 'Org member not found', false)
            }
          }
        }
        const member = await addTeamMember(teamId, {
          memberAuth0Id: typeof member_auth0_id === 'string' ? member_auth0_id : null,
          studentId: typeof student_id === 'string' ? student_id : null,
          role: role === 'coach' ? 'coach' : 'player',
        })
        if (!member) {
          return badRequest(set, 'Could not add team member')
        }
        audit('team.member_added', 'team', teamId, {
          membership: member.id,
        })
        set.status = 201
        return { member }
      })
      .delete(
        '/api/org/:auth0Id/teams/:teamId/members/:membershipId',
        async ({ params, request, set }) => {
          const { auth0Id, teamId, membershipId } = params
          const audit = auditOrg(request, auth0Id)
          if (
            !auth0Id ||
            !teamId ||
            !UUID_RE.test(teamId) ||
            !membershipId ||
            !UUID_RE.test(membershipId)
          ) {
            return badRequest(set, 'Invalid team or membership id')
          }
          const g = await guard(auth0Id, request, set, 'team.manage_members', teamId)
          if (!('caller' in g)) return g
          const team = await getTeam(auth0Id, teamId)
          if (!team) {
            set.status = 404
            return buildError('NOT_FOUND', 'Team not found', false)
          }
          const removed = await removeTeamMember(teamId, membershipId)
          if (!removed) {
            set.status = 404
            return buildError('NOT_FOUND', 'Team member not found', false)
          }
          audit('team.member_removed', 'team', teamId, {
            membership: membershipId,
          })
          set.status = 200
          return { deleted: true }
        },
      ),
  )
