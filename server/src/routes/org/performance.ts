import {
  compareStudents,
  deletePerformanceMetric,
  getPerformanceMetric,
  getStudentTrends,
  listPerformance,
  updatePerformanceMetric,
} from '../../lib/orgReports'
import { getStudent } from '../../lib/orgRoster'
import { DEFAULT_COMPARISON_METRIC_KEY } from '../../lib/orgValidate'
import { badRequest, buildError } from '../../lib/errors'
import { serviceGuard, serviceGuardEnabled } from '../../lib/serviceGuard'
import { authorizeOrg } from '../../lib/orgRoute'
import { studentScope } from './shared'
import { Elysia } from 'elysia'

export default new Elysia()
  .use(serviceGuard)
  // ── Performance metrics (cross-student) ────────────────────────────────────
  .get('/api/org/:auth0Id/performance', async ({ params, request, set }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'player.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const studentId = url.searchParams.get('studentId')
    if (!studentId) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Missing studentId parameter', false)
    }
    const student = await getStudent(auth0Id, studentId)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    const scope = await studentScope(auth0Id, request)
    if (!scope.all && !(student.team_id && scope.teamIds.includes(student.team_id))) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    const metrics = await listPerformance(auth0Id, studentId, {
      metricKey: url.searchParams.get('metricKey') ?? undefined,
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
    })
    set.status = 200
    return { metrics }
  })
  .delete('/api/org/:auth0Id/performance/:id', async ({ params, request, set }) => {
    const { auth0Id, id } = params
    const existing = await getPerformanceMetric(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Performance metric not found', false)
    }
    const student = await getStudent(auth0Id, existing.student_id)
    if (serviceGuardEnabled()) {
      const scope = await studentScope(auth0Id, request)
      if (!scope.all && !(student?.team_id && scope.teamIds.includes(student.team_id))) {
        set.status = 404
        return buildError('NOT_FOUND', 'Performance metric not found', false)
      }
    }
    const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
      teamId: student?.team_id ?? null,
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const deleted = await deletePerformanceMetric(auth0Id, id)
    if (!deleted) {
      set.status = 404
      return buildError('NOT_FOUND', 'Performance metric not found', false)
    }
    set.status = 200
    return { deleted: true }
  })
  .put('/api/org/:auth0Id/performance/:id', async ({ params, body, request, set }) => {
    const { auth0Id, id } = params
    const existing = await getPerformanceMetric(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Performance metric not found or is analysis-linked', false)
    }
    const student = await getStudent(auth0Id, existing.student_id)
    if (serviceGuardEnabled()) {
      const scope = await studentScope(auth0Id, request)
      if (!scope.all && !(student?.team_id && scope.teamIds.includes(student.team_id))) {
        set.status = 404
        return buildError('NOT_FOUND', 'Performance metric not found or is analysis-linked', false)
      }
    }
    const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
      teamId: student?.team_id ?? null,
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return badRequest(set, 'Invalid metric request body.')
    const { metric_value, unit } = body as Record<string, unknown>
    if (typeof metric_value !== 'number' || !Number.isFinite(metric_value)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'metric_value must be a finite number', false)
    }
    const metric = await updatePerformanceMetric(auth0Id, id, {
      metric_value: metric_value as number,
      unit: typeof unit === 'string' ? unit : null,
    })
    if (!metric) {
      set.status = 404
      return buildError('NOT_FOUND', 'Performance metric not found or is analysis-linked', false)
    }
    set.status = 200
    return { metric }
  })
  // ── Student trends ────────────────────────────────────────────────────────
  .get('/api/org/:auth0Id/students/:id/trends', async ({ params, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Missing required parameters', false)
    }
    const auth = await authorizeOrg(request, auth0Id, 'player.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const student = await getStudent(auth0Id, id)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    const scope = await studentScope(auth0Id, request)
    if (!scope.all && !(student.team_id && scope.teamIds.includes(student.team_id))) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found', false)
    }
    const url = new URL(request.url)
    const trends = await getStudentTrends(auth0Id, id, {
      metricKey: url.searchParams.get('metricKey') ?? undefined,
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
    })
    set.status = 200
    return { trends }
  })
  // ── Student comparison ────────────────────────────────────────────────────
  .get('/api/org/:auth0Id/students/comparison', async ({ params, request, set }) => {
    const { auth0Id } = params
    if (!auth0Id) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Missing auth0Id', false)
    }
    const auth = await authorizeOrg(request, auth0Id, 'player.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const idsParam = url.searchParams.get('ids')
    if (!idsParam) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Missing ids query parameter', false)
    }
    const ids = idsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (ids.length === 0 || ids.length > 10) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'Provide 1-10 student ids', false)
    }
    const scope = await studentScope(auth0Id, request)
    if (!scope.all) {
      for (const sid of ids) {
        const student = await getStudent(auth0Id, sid)
        if (!student || !(student.team_id && scope.teamIds.includes(student.team_id))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
      }
    }
    const metricKey = url.searchParams.get('metricKey') ?? DEFAULT_COMPARISON_METRIC_KEY
    const comparison = await compareStudents(auth0Id, ids, metricKey, scope)
    set.status = 200
    return { comparison }
  })
