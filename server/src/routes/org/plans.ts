import {
  createTrainingPlan,
  deleteTrainingPlan,
  getTrainingPlan,
  listTrainingPlans,
  setTrainingPlanStatus,
} from '../../lib/orgObjectives'
import { getStudent } from '../../lib/orgRoster'
import { auditOrg, authorizeOrg } from '../../lib/orgRoute'
import { resolveCaller } from '../../lib/caller'
import { UUID_RE } from './shared'
import { badRequest, buildError } from '../../lib/errors'
import { serviceGuard, serviceGuardEnabled } from '../../lib/serviceGuard'
import { Elysia } from 'elysia'

type ScopedRecord = { team_id: string | null; student_id: string | null }

const canAccessRecord = async (
  auth0Id: string,
  caller: { role: string | null; canAccessTeam: (teamId: string) => boolean },
  record: ScopedRecord,
): Promise<boolean> => {
  if (caller.role === 'owner') return true
  if (record.team_id && caller.canAccessTeam(record.team_id)) return true
  if (record.student_id) {
    const student = await getStudent(auth0Id, record.student_id)
    if (student?.team_id && caller.canAccessTeam(student.team_id)) return true
  }
  return false
}

export default new Elysia()
  .use(serviceGuard)
  // ── Training plans ───────────────────────────────────────────────────────
  .get('/api/org/:auth0Id/plans', async ({ params, request, set }) => {
    const { auth0Id } = params
    if (!auth0Id) {
      return badRequest(set, 'Missing auth0Id parameter')
    }
    const auth = await authorizeOrg(request, auth0Id, 'player.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const pickId = (v: string | null) => (v && UUID_RE.test(v) ? v : null)
    const scopeTeamIds = auth.caller.role === 'owner' ? null : auth.caller.teamIds
    set.status = 200
    return {
      plans: await listTrainingPlans(auth0Id, {
        teamId: pickId(url.searchParams.get('team_id')),
        studentId: pickId(url.searchParams.get('student_id')),
        scopeTeamIds,
      }),
    }
  })
  .post('/api/org/:auth0Id/plans', async ({ params, body, request, set }) => {
    const { auth0Id } = params
    if (!auth0Id) {
      return badRequest(set, 'Missing auth0Id parameter')
    }
    const raw = (body ?? {}) as Record<string, unknown>
    const pickId = (v: unknown) => (typeof v === 'string' && UUID_RE.test(v) ? v : null)
    const title = typeof raw.title === 'string' ? raw.title : ''
    if (!title.trim()) {
      return badRequest(set, 'title is required')
    }
    const teamId = pickId(raw.team_id)
    const studentId = pickId(raw.student_id)
    let authTeamId = teamId
    if (studentId) {
      const student = await getStudent(auth0Id, studentId)
      if (!student) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
      authTeamId = authTeamId ?? student.team_id
    }
    const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
      teamId: authTeamId,
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    if (teamId && !auth.caller.canAccessTeam(teamId)) {
      set.status = 404
      return buildError('NOT_FOUND', 'Team not found', false)
    }
    if (studentId) {
      const student = await getStudent(auth0Id, studentId)
      if (
        !student ||
        (auth.caller.role !== 'owner' &&
          !(student.team_id && auth.caller.canAccessTeam(student.team_id)))
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
    }
    const plan = await createTrainingPlan(auth0Id, auth.caller.verified, {
      team_id: teamId,
      student_id: studentId,
      title,
      description: typeof raw.description === 'string' ? raw.description : null,
    })
    if (!plan) {
      return badRequest(set, 'Could not create plan (unknown student/team?)')
    }
    auditOrg(request, auth0Id)('plan.created', 'plan', plan.id, {
      student_id: plan.student_id,
      team_id: plan.team_id,
    })
    set.status = 201
    return { plan }
  })
  .patch('/api/org/:auth0Id/plans/:id', async ({ params, body, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id || !UUID_RE.test(id)) {
      return badRequest(set, 'Invalid plan id')
    }
    const { status } = (body ?? {}) as { status?: unknown }
    if (status !== 'active' && status !== 'done' && status !== 'archived') {
      set.status = 400
      return buildError('INVALID_REQUEST', 'status must be active, done, or archived', false)
    }
    const existing = await getTrainingPlan(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Plan not found', false)
    }
    let scopeTeamId = existing.team_id
    if (!scopeTeamId && existing.student_id) {
      const student = await getStudent(auth0Id, existing.student_id)
      scopeTeamId = student?.team_id ?? null
    }
    if (serviceGuardEnabled()) {
      const caller = await resolveCaller(auth0Id, request)
      if (!(await canAccessRecord(auth0Id, caller, existing))) {
        set.status = 404
        return buildError('NOT_FOUND', 'Plan not found', false)
      }
      const decision = caller.decide('player.manage', { teamId: scopeTeamId })
      if (!decision.allow) {
        set.status = 403
        return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
      }
    }
    const plan = await setTrainingPlanStatus(auth0Id, id, status)
    if (!plan) {
      set.status = 404
      return buildError('NOT_FOUND', 'Plan not found', false)
    }
    auditOrg(request, auth0Id)('plan.updated', 'plan', id, { status })
    set.status = 200
    return { plan }
  })
  .delete('/api/org/:auth0Id/plans/:id', async ({ params, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id || !UUID_RE.test(id)) {
      return badRequest(set, 'Invalid plan id')
    }
    const existing = await getTrainingPlan(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Plan not found', false)
    }
    let scopeTeamId = existing.team_id
    if (!scopeTeamId && existing.student_id) {
      const student = await getStudent(auth0Id, existing.student_id)
      scopeTeamId = student?.team_id ?? null
    }
    if (serviceGuardEnabled()) {
      const caller = await resolveCaller(auth0Id, request)
      if (!(await canAccessRecord(auth0Id, caller, existing))) {
        set.status = 404
        return buildError('NOT_FOUND', 'Plan not found', false)
      }
      const decision = caller.decide('player.manage', { teamId: scopeTeamId })
      if (!decision.allow) {
        set.status = 403
        return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
      }
    }
    const removed = await deleteTrainingPlan(auth0Id, id)
    if (!removed) {
      set.status = 404
      return buildError('NOT_FOUND', 'Plan not found', false)
    }
    auditOrg(request, auth0Id)('plan.deleted', 'plan', id, {
      student_id: existing.student_id,
      team_id: existing.team_id,
    })
    set.status = 200
    return { deleted: true }
  })
