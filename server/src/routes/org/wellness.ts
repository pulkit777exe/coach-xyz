import { createWellnessCheckin, listWellness } from '../../lib/orgObjectives'
import { getStudent } from '../../lib/orgRoster'
import { auditRoute } from '../../lib/audit'
import { buildError } from '../../lib/errors'
import { authorizeOrg } from '../../lib/orgRoute'
import { serviceGuard } from '../../lib/serviceGuard'
import { UUID_RE } from './shared'
import { Elysia } from 'elysia'

export default new Elysia()
  .use(serviceGuard)
  // ── Wellness check-ins (health data, §5) ─────────────────────────────────
  // Reads and writes require the medical permission (owner, or an explicit
  // medical.read grant). TEAM_GATED: team-scoped coaches must be authorized
  // against the student's team. Players record their own check-ins through the
  // self-scoped /api/me routes, never the org tree.
  // The AI layer reports wellness observations verbatim — never diagnoses.
  .get('/api/org/:auth0Id/students/:id/wellness', async ({ params, request, set }) => {
    const { auth0Id, id: studentId } = params
    if (!auth0Id || !studentId || !UUID_RE.test(studentId)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Invalid student id', false)
    }
    const student = await getStudent(auth0Id, studentId)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    const auth = await authorizeOrg(request, auth0Id, 'medical.read', {
      teamId: student.team_id,
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    auditRoute(request, auth0Id, 'health.record_viewed', 'student', studentId)
    set.status = 200
    return { checkins: await listWellness(auth0Id, studentId) }
  })
  .post('/api/org/:auth0Id/students/:id/wellness', async ({ params, body, request, set }) => {
    const { auth0Id, id: studentId } = params
    if (!auth0Id || !studentId || !UUID_RE.test(studentId)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Invalid student id', false)
    }
    const student = await getStudent(auth0Id, studentId)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    const auth = await authorizeOrg(request, auth0Id, 'medical.read', {
      teamId: student.team_id,
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const raw = (body ?? {}) as Record<string, unknown>
    const checkin = await createWellnessCheckin(auth0Id, auth.caller.verified, {
      student_id: studentId,
      sleep_hours: typeof raw.sleep_hours === 'number' ? raw.sleep_hours : null,
      fatigue: typeof raw.fatigue === 'number' ? raw.fatigue : null,
      pain: typeof raw.pain === 'string' ? raw.pain : null,
      availability: typeof raw.availability === 'string' ? raw.availability : null,
      note: typeof raw.note === 'string' ? raw.note : null,
    })
    if (!checkin) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    set.status = 201
    return { checkin }
  })
