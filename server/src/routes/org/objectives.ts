import {
  createObjective,
  deleteObjective,
  getObjective,
  listObjectives,
  setObjectiveStatus,
} from '../../lib/orgObjectives'
import { isCalendarDate } from '../../lib/orgValidate'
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
  // Records with neither team nor student are owner-only (conservative).
  return false
}

export default new Elysia()
  .use(serviceGuard)
  // ── Training objectives (§26 loop) ───────────────────────────────────────
  .get('/api/org/:auth0Id/objectives', async ({ params, request, set }) => {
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
    const objectives = await listObjectives(auth0Id, {
      studentId: pickId(url.searchParams.get('student_id')),
      teamId: pickId(url.searchParams.get('team_id')),
      status: url.searchParams.get('status'),
      scopeTeamIds,
    })
    set.status = 200
    return { objectives }
  })
  .post('/api/org/:auth0Id/objectives', async ({ params, body, request, set }) => {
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
    if (raw.due_on !== undefined && raw.due_on !== null && !isCalendarDate(raw.due_on)) {
      return badRequest(set, 'due_on must be YYYY-MM-DD')
    }
    for (const key of ['team_id', 'student_id']) {
      if (raw[key] !== undefined && raw[key] !== null && !pickId(raw[key])) {
        return badRequest(set, `${key} must be a UUID or null`)
      }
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
      if (teamId && teamId !== student.team_id) {
        return badRequest(set, 'Student does not belong to the selected team')
      }
      authTeamId = student.team_id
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
    const objective = await createObjective(auth0Id, auth.caller.verified, {
      student_id: studentId,
      team_id: teamId,
      finding_id: typeof raw.finding_id === 'string' ? raw.finding_id : null,
      analysis_job_id: typeof raw.analysis_job_id === 'string' ? raw.analysis_job_id : null,
      title,
      description: typeof raw.description === 'string' ? raw.description : null,
      due_on: typeof raw.due_on === 'string' ? raw.due_on : null,
    })
    if (!objective) {
      set.status = 400
      return buildError(
        'INVALID_REQUEST',
        'Could not create objective (unknown student/team?)',
        false,
      )
    }
    auditOrg(request, auth0Id)('objective.created', 'objective', objective.id, {
      student_id: objective.student_id,
      team_id: objective.team_id,
    })
    set.status = 201
    return { objective }
  })
  .patch('/api/org/:auth0Id/objectives/:id', async ({ params, body, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id || !UUID_RE.test(id)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Invalid objective id', false)
    }
    const { status } = (body ?? {}) as { status?: unknown }
    if (status !== 'active' && status !== 'done' && status !== 'archived') {
      return badRequest(set, 'status must be active, done, or archived')
    }
    const existing = await getObjective(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Objective not found', false)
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
        return buildError('NOT_FOUND', 'Objective not found', false)
      }
      const decision = caller.decide('player.manage', { teamId: scopeTeamId })
      if (!decision.allow) {
        set.status = 403
        return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
      }
    }
    const objective = await setObjectiveStatus(auth0Id, id, status)
    if (!objective) {
      set.status = 404
      return buildError('NOT_FOUND', 'Objective not found', false)
    }
    auditOrg(request, auth0Id)('objective.updated', 'objective', id, { status })
    set.status = 200
    return { objective }
  })
  .delete('/api/org/:auth0Id/objectives/:id', async ({ params, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id || !UUID_RE.test(id)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Invalid objective id', false)
    }
    const existing = await getObjective(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Objective not found', false)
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
        return buildError('NOT_FOUND', 'Objective not found', false)
      }
      const decision = caller.decide('player.manage', { teamId: scopeTeamId })
      if (!decision.allow) {
        set.status = 403
        return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
      }
    }
    const removed = await deleteObjective(auth0Id, id)
    if (!removed) {
      set.status = 404
      return buildError('NOT_FOUND', 'Objective not found', false)
    }
    auditOrg(request, auth0Id)('objective.deleted', 'objective', id, {
      student_id: existing.student_id,
      team_id: existing.team_id,
    })
    set.status = 200
    return { deleted: true }
  })
