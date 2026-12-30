import {
  createStudent as defaultCreateStudent,
  deleteStudent as defaultDeleteStudent,
  getStudent as defaultGetStudent,
  importStudents as defaultImportStudents,
  listStudentSports as defaultListStudentSports,
  listStudents as defaultListStudents,
  updateStudent as defaultUpdateStudent,
} from '../../lib/orgRoster'
import {
  createPerformanceMetric as defaultCreatePerformanceMetric,
  getStudentAnalyses as defaultGetStudentAnalyses,
  getStudentPerformanceSeries as defaultGetStudentPerformanceSeries,
} from '../../lib/orgReports'
import {
  MAX_IMPORT_ROWS,
  isCalendarDate,
  isIsoDate,
  validateStudentRow,
} from '../../lib/orgValidate'
import { linkAnalysisToStudent as defaultLinkAnalysisToStudent } from '../../lib/analyses'
import { auditOrg, authorizeOrg as defaultAuthorizeOrg } from '../../lib/orgRoute'
import { resolveCaller as defaultResolveCaller } from '../../lib/caller'
import {
  STUDENT_STATUS_SET,
  parseStudentInput,
  resolveTeamId,
  studentScope as defaultStudentScope,
} from './shared'
import { badRequest, buildError } from '../../lib/errors'
import { checkLimit as defaultCheckLimit } from '../../lib/ratelimit'
import { serviceGuard, serviceGuardEnabled } from '../../lib/serviceGuard'
import { Elysia } from 'elysia'

export type StudentsRouteDeps = {
  authorizeOrg?: typeof defaultAuthorizeOrg
  resolveCaller?: typeof defaultResolveCaller
  studentScope?: typeof defaultStudentScope
  listStudents?: typeof defaultListStudents
  listStudentSports?: typeof defaultListStudentSports
  getStudent?: typeof defaultGetStudent
  createStudent?: typeof defaultCreateStudent
  updateStudent?: typeof defaultUpdateStudent
  deleteStudent?: typeof defaultDeleteStudent
  importStudents?: typeof defaultImportStudents
  checkLimit?: typeof defaultCheckLimit
  getStudentPerformanceSeries?: typeof defaultGetStudentPerformanceSeries
  createPerformanceMetric?: typeof defaultCreatePerformanceMetric
  getStudentAnalyses?: typeof defaultGetStudentAnalyses
  linkAnalysisToStudent?: typeof defaultLinkAnalysisToStudent
}

export const studentsRoute = (deps: StudentsRouteDeps = {}) => {
  const authorizeOrg = deps.authorizeOrg ?? defaultAuthorizeOrg
  const resolveCaller = deps.resolveCaller ?? defaultResolveCaller
  const studentScope = deps.studentScope ?? defaultStudentScope
  const listStudents = deps.listStudents ?? defaultListStudents
  const listStudentSports = deps.listStudentSports ?? defaultListStudentSports
  const getStudent = deps.getStudent ?? defaultGetStudent
  const createStudent = deps.createStudent ?? defaultCreateStudent
  const updateStudent = deps.updateStudent ?? defaultUpdateStudent
  const deleteStudent = deps.deleteStudent ?? defaultDeleteStudent
  const importStudents = deps.importStudents ?? defaultImportStudents
  const checkLimit = deps.checkLimit ?? defaultCheckLimit
  const getStudentPerformanceSeries =
    deps.getStudentPerformanceSeries ?? defaultGetStudentPerformanceSeries
  const createPerformanceMetric = deps.createPerformanceMetric ?? defaultCreatePerformanceMetric
  const getStudentAnalyses = deps.getStudentAnalyses ?? defaultGetStudentAnalyses
  const linkAnalysisToStudent = deps.linkAnalysisToStudent ?? defaultLinkAnalysisToStudent

  return (
    new Elysia()
      .use(serviceGuard)
      // ── Students ───────────────────────────────────────────────────────────────
      .get('/api/org/:auth0Id/students', async ({ params, request, set }) => {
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
        const scope = await studentScope(auth0Id, request)
        const students = await listStudents(auth0Id, {
          search: url.searchParams.get('search') ?? '',
          sport: url.searchParams.get('sport') ?? '',
          status: url.searchParams.get('status') ?? '',
          teamId: url.searchParams.get('team_id') ?? '',
          includeArchived: url.searchParams.get('include_archived') === 'true',
          ...(scope.all ? {} : { teamIds: scope.teamIds }),
        })
        set.status = 200
        return { students }
      })
      .get('/api/org/:auth0Id/students/sports', async ({ params, request, set }) => {
        const { auth0Id } = params
        const auth = await authorizeOrg(request, auth0Id, 'player.read')
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const sports = await listStudentSports(auth0Id, auth.caller.studentScope)
        set.status = 200
        return { sports }
      })
      .get('/api/org/:auth0Id/students/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        if (!auth0Id || !id) {
          return badRequest(set, 'Missing required parameters')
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
        // Hierarchy: staff outside the student's team get 404 (not 403 — no
        // membership oracle for roster enumeration).
        const scope = await studentScope(auth0Id, request)
        if (!scope.all && !(student.team_id && scope.teamIds.includes(student.team_id))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        set.status = 200
        return { student }
      })
      .post('/api/org/:auth0Id/students', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        const audit = auditOrg(request, auth0Id)
        if (!body || typeof body !== 'object' || Array.isArray(body))
          return badRequest(set, 'Invalid student request body.')
        const input = parseStudentInput(body as Record<string, unknown>)

        if (typeof input.full_name !== 'string' || !input.full_name.trim()) {
          return badRequest(set, 'Missing required field: full_name')
        }
        if (input.status !== undefined && !STUDENT_STATUS_SET.has(input.status as string)) {
          return badRequest(set, `status must be one of ${[...STUDENT_STATUS_SET].join(', ')}`)
        }
        if (
          input.jersey_number !== undefined &&
          (typeof input.jersey_number !== 'number' ||
            !Number.isInteger(input.jersey_number) ||
            input.jersey_number < 0 ||
            input.jersey_number > 2147483647)
        ) {
          return badRequest(set, 'jersey_number must be a number')
        }
        if (input.date_of_birth !== undefined && !isCalendarDate(input.date_of_birth)) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'date_of_birth must be YYYY-MM-DD', false)
        }
        if (input.joined_on !== undefined && !isCalendarDate(input.joined_on)) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'joined_on must be YYYY-MM-DD', false)
        }
        const team = await resolveTeamId(auth0Id, (body as Record<string, unknown>).team_id)
        if (!team.ok) {
          set.status = 400
          return buildError('INVALID_REQUEST', team.error, false)
        }

        let effectiveTeamId = team.teamId ?? null
        if (!effectiveTeamId) {
          // Hierarchy convenience: a coach with exactly one team creates
          // players under that team unless another is chosen.
          const pre = await authorizeOrg(request, auth0Id, 'player.read')
          if (pre.ok && pre.caller.role !== 'owner' && pre.caller.teamIds.length === 1) {
            effectiveTeamId = pre.caller.teamIds[0] ?? null
          }
        }

        const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
          teamId: effectiveTeamId,
        })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        if (team.teamId && !auth.caller.canAccessTeam(team.teamId)) {
          set.status = 403
          return buildError('FORBIDDEN', 'Cannot assign a team outside your scope', false)
        }
        if (effectiveTeamId) input.team_id = effectiveTeamId

        const student = await createStudent(auth0Id, input)
        if (!student) {
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Failed to create student', true)
        }
        audit('player.created', 'student', student.id, {
          full_name: student.full_name,
        })
        set.status = 201
        return { student }
      })
      .put('/api/org/:auth0Id/students/:id', async ({ params, body, request, set }) => {
        const { auth0Id, id } = params
        const audit = auditOrg(request, auth0Id)
        if (!auth0Id || !id) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'Missing required parameters', false)
        }
        const existing = await getStudent(auth0Id, id)
        if (!existing) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        if (serviceGuardEnabled()) {
          const scope = await studentScope(auth0Id, request)
          if (!scope.all && !(existing.team_id && scope.teamIds.includes(existing.team_id))) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found', false)
          }
        }
        const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
          teamId: existing.team_id,
        })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }

        if (!body || typeof body !== 'object' || Array.isArray(body))
          return badRequest(set, 'Invalid student request body.')
        const input = parseStudentInput(body as Record<string, unknown>)
        if (
          input.full_name !== undefined &&
          (typeof input.full_name !== 'string' || !input.full_name.trim())
        ) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'full_name must be a string', false)
        }
        if (input.status !== undefined && !STUDENT_STATUS_SET.has(input.status as string)) {
          set.status = 400
          return buildError(
            'INVALID_REQUEST',
            `status must be one of ${[...STUDENT_STATUS_SET].join(', ')}`,
            false,
          )
        }
        if (
          input.jersey_number !== undefined &&
          input.jersey_number !== null &&
          (typeof input.jersey_number !== 'number' ||
            !Number.isInteger(input.jersey_number) ||
            input.jersey_number < 0 ||
            input.jersey_number > 2147483647)
        ) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'jersey_number must be a number', false)
        }
        if (
          input.date_of_birth !== undefined &&
          input.date_of_birth !== null &&
          !isCalendarDate(input.date_of_birth)
        ) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'date_of_birth must be YYYY-MM-DD', false)
        }
        if (
          input.joined_on !== undefined &&
          input.joined_on !== null &&
          !isCalendarDate(input.joined_on)
        ) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'joined_on must be YYYY-MM-DD', false)
        }
        if ('team_id' in (body as Record<string, unknown>)) {
          const team = await resolveTeamId(auth0Id, (body as Record<string, unknown>).team_id)
          if (!team.ok) {
            set.status = 400
            return buildError('INVALID_REQUEST', team.error, false)
          }
          // Scoped staff can only assign teams they belong to.
          const scope = await studentScope(auth0Id, request)
          if (!scope.all && team.teamId && !scope.teamIds.includes(team.teamId)) {
            set.status = 403
            return buildError('FORBIDDEN', 'Cannot assign a team outside your scope', false)
          }
          input.team_id = team.teamId
        }

        const student = await updateStudent(auth0Id, id, input)
        if (!student) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        if (existing.status !== 'transferred' && student.status === 'transferred') {
          audit('player.transferred', 'student', id, {
            from_team: existing.team_id,
            to_team: student.team_id,
          })
        }
        set.status = 200
        return { student }
      })
      .delete('/api/org/:auth0Id/students/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        const existing = await getStudent(auth0Id, id)
        if (!existing) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        if (serviceGuardEnabled()) {
          const scope = await studentScope(auth0Id, request)
          if (!scope.all && !(existing.team_id && scope.teamIds.includes(existing.team_id))) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found', false)
          }
        }
        const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
          teamId: existing.team_id,
        })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const deleted = await deleteStudent(auth0Id, id)
        if (!deleted) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        set.status = 200
        return { deleted: true }
      })
      .post('/api/org/:auth0Id/students/import', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        const caller = await resolveCaller(auth0Id, request)
        if (!caller.can('player.manage')) {
          set.status = 403
          return buildError('FORBIDDEN', 'Not allowed', false)
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return badRequest(set, 'Import body must be an object')
        }
        const {
          rows,
          team_id,
          preview = false,
        } = body as {
          rows?: unknown[]
          team_id?: unknown
          preview?: unknown
        }
        if (typeof preview !== 'boolean') return badRequest(set, 'preview must be a boolean')
        const team = await resolveTeamId(auth0Id, team_id)
        if (!team.ok) return badRequest(set, team.error)
        const importTeamId =
          team.teamId ??
          (caller.role !== 'owner' && caller.teamIds.length === 1 ? caller.teamIds[0] : null)
        if (
          (importTeamId && !caller.canAccessTeam(importTeamId)) ||
          (!importTeamId && caller.role !== 'owner')
        ) {
          set.status = 403
          return buildError('FORBIDDEN', 'Choose a team you manage', false)
        }
        const importLimit = await checkLimit({
          key: `rl:import:${auth0Id}`,
          limit: 10,
          windowSec: 3600,
        })
        if (!importLimit.allowed) {
          set.status = 429
          return buildError('RATE_LIMITED', 'Import rate limit reached. Try again later.', true)
        }
        if (!Array.isArray(rows) || rows.length === 0) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'rows must be a non-empty array', false)
        }
        if (rows.length > MAX_IMPORT_ROWS) {
          set.status = 400
          return buildError('INVALID_REQUEST', `Maximum ${MAX_IMPORT_ROWS} rows per import`, false)
        }

        const validated: Array<{ cleaned: Record<string, unknown>; row_index: number }> = []
        const failed: Array<{ row_index: number; reason: string }> = []

        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          const result = validateStudentRow(row)
          if (result.ok) {
            const cleaned = { ...result.cleaned }
            if (importTeamId) cleaned.team_id = importTeamId
            validated.push({ cleaned, row_index: i })
          } else {
            failed.push({ row_index: i, reason: result.reason })
          }
        }

        const importResult = await importStudents(auth0Id, validated, preview)
        if (!preview && importResult.imported > 0) {
          auditOrg(request, auth0Id)('player.created', 'student_import', null, {
            count: importResult.imported,
            team_id: importTeamId,
          })
        }
        const failures = [...failed, ...importResult.failed].sort(
          (a, b) => a.row_index - b.row_index,
        )
        set.status = 200
        return {
          imported: preview ? 0 : importResult.imported,
          ...(preview ? { would_import: importResult.imported } : {}),
          failed: failures,
          duplicates_skipped: importResult.duplicates_skipped,
        }
      })
      // ── Student detail: attendance, performance, analyses ─────────────────────
      .get('/api/org/:auth0Id/students/:id/performance', async ({ params, request, set }) => {
        const { auth0Id, id } = params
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
        const series = await getStudentPerformanceSeries(auth0Id, id, {
          metricKey: url.searchParams.get('metricKey') ?? undefined,
          from: url.searchParams.get('from') ?? undefined,
          to: url.searchParams.get('to') ?? undefined,
        })
        set.status = 200
        return { series }
      })
      .post(
        '/api/org/:auth0Id/students/:id/performance',
        async ({ params, body, request, set }) => {
          const { auth0Id, id } = params
          if (!body || typeof body !== 'object' || Array.isArray(body))
            return badRequest(set, 'Invalid performance metric body.')
          const { metric_key, metric_value, unit, measured_at } = body as Record<string, unknown>
          if (typeof metric_key !== 'string' || !metric_key.trim()) {
            set.status = 400
            return buildError('INVALID_REQUEST', 'Missing required field: metric_key', false)
          }
          if (typeof metric_value !== 'number' || !Number.isFinite(metric_value)) {
            set.status = 400
            return buildError('INVALID_REQUEST', 'metric_value must be a finite number', false)
          }
          if (measured_at !== undefined && !isIsoDate(measured_at)) {
            set.status = 400
            return buildError('INVALID_REQUEST', 'measured_at must be a valid ISO datetime', false)
          }
          const student = await getStudent(auth0Id, id)
          if (!student) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found in this organization', false)
          }
          const auth = await authorizeOrg(request, auth0Id, 'player.manage', {
            teamId: student.team_id,
          })
          if (!auth.ok) {
            set.status = auth.status
            return auth.body
          }
          const metric = await createPerformanceMetric(auth0Id, {
            student_id: id,
            metric_key: metric_key as string,
            metric_value: metric_value as number,
            unit: typeof unit === 'string' ? unit : null,
            measured_at: typeof measured_at === 'string' ? measured_at : null,
          })
          if (!metric) {
            set.status = 409
            return buildError(
              'ALREADY_EXISTS',
              'A metric for this key already exists at that timestamp',
              false,
            )
          }
          set.status = 201
          return { metric }
        },
      )
      .get('/api/org/:auth0Id/students/:id/analyses', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        if (!auth0Id || !id) {
          return badRequest(set, 'Missing required parameters')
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
        const analyses = await getStudentAnalyses(auth0Id, id)
        set.status = 200
        return { analyses }
      })
      .put('/api/org/:auth0Id/analyses/:jobId/student', async ({ params, body, request, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'Missing required parameters', false)
        }
        const { student_id } = body as { student_id?: unknown }
        if (student_id !== undefined && student_id !== null && typeof student_id !== 'string') {
          set.status = 400
          return buildError('INVALID_REQUEST', 'student_id must be a string or null', false)
        }
        let teamId: string | null | undefined
        if (typeof student_id === 'string') {
          const student = await getStudent(auth0Id, student_id)
          if (!student) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found', false)
          }
          teamId = student.team_id
        }
        const auth = await authorizeOrg(request, auth0Id, 'player.manage', { teamId })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const analysis = await linkAnalysisToStudent(
          auth0Id,
          jobId,
          (student_id as string | null) ?? null,
        )
        if (!analysis) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }
        set.status = 200
        return { analysis }
      })
  )
}

export default studentsRoute()
