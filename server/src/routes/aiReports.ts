// ── AI report routes ────────────────────────────────────────────────────────
// Guarded endpoints for one-click AI report generation:
//   POST /api/org/:auth0Id/reports/ai        — validate, build context, enqueue
//   GET  /api/org/:auth0Id/reports/ai/:id    — poll status + report when done
// The engine call runs in the Postgres-backed AI report worker (queue.ts).
// Deps are injectable so tests stay DB-free.

import { Elysia } from 'elysia'
import { badRequest, buildError } from '../lib/errors'
import type { CoachAIError } from '../types'
import { serviceGuard } from '../lib/serviceGuard'
import { auditOrg, authorizeOrg } from '../lib/orgRoute'
import { checkAiReportLimit } from '../lib/ratelimit'
import { REPORT_TYPES } from '../lib/orgEnums'
import type { ReportType } from '../lib/orgEnums'
import { isCalendarDate, defaultReportTitle } from '../lib/orgValidate'
import { buildReportContent, getAiReportJob } from '../lib/aiReportData'
import type { AiReportJob } from '../lib/aiReportData'
import { getReport } from '../lib/orgReports'
import type { ReportRecord } from '../lib/orgReports'
import { getStudent as defaultGetStudent } from '../lib/orgRoster'
import { enqueueAiReport } from '../lib/workerLifecycle'
import type { AiReportPayload } from '../lib/workerLifecycle'
import { evaluateFeatureFlags } from '../lib/featureFlags'

const REPORT_TYPE_SET: ReadonlySet<string> = new Set(REPORT_TYPES)

export type AiReportRequest = {
  student_id?: string | null
  report_type: ReportType
  period_start?: string | null
  period_end?: string | null
  title?: string | null
}

export function validateAiReportBody(
  body: unknown,
): { ok: true; value: AiReportRequest } | { ok: false; error: CoachAIError } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: badRequest('Body must be a JSON object') }
  }
  const b = body as Record<string, unknown>

  const reportType = typeof b.report_type === 'string' ? b.report_type : ''
  if (!reportType || !REPORT_TYPE_SET.has(reportType)) {
    return { ok: false, error: badRequest(`report_type must be one of ${REPORT_TYPES.join(', ')}`) }
  }
  if (
    b.student_id !== undefined &&
    (typeof b.student_id !== 'string' || !(b.student_id as string).trim())
  ) {
    return { ok: false, error: badRequest('student_id must be a non-empty string') }
  }
  if (b.period_start !== undefined && b.period_start !== null && !isCalendarDate(b.period_start)) {
    return { ok: false, error: badRequest('period_start must be YYYY-MM-DD') }
  }
  if (b.period_end !== undefined && b.period_end !== null && !isCalendarDate(b.period_end)) {
    return { ok: false, error: badRequest('period_end must be YYYY-MM-DD') }
  }
  if (
    b.title !== undefined &&
    b.title !== null &&
    (typeof b.title !== 'string' || !(b.title as string).trim())
  ) {
    return { ok: false, error: badRequest('title must be a non-empty string') }
  }

  return {
    ok: true,
    value: {
      student_id:
        typeof b.student_id === 'string' && (b.student_id as string).trim()
          ? (b.student_id as string).trim()
          : null,
      report_type: reportType as ReportType,
      period_start: isCalendarDate(b.period_start) ? (b.period_start as string) : null,
      period_end: isCalendarDate(b.period_end) ? (b.period_end as string) : null,
      title:
        typeof b.title === 'string' && (b.title as string).trim()
          ? (b.title as string).trim()
          : null,
    },
  }
}

type GetReportById = (
  auth0Id: string,
  id: string,
) => Promise<(ReportRecord & { full_name: string | null }) | null>

export type AiReportsDeps = {
  buildContext?: typeof buildReportContent
  enqueue?: (payload: Omit<AiReportPayload, 'report_job_id'>) => Promise<string | null>
  getJob?: (reportJobId: string) => Promise<AiReportJob | null>
  getReportById?: GetReportById
  getStudentById?: typeof defaultGetStudent
}

export const aiReportsRoute = (deps: AiReportsDeps = {}) => {
  const buildContext = deps.buildContext ?? buildReportContent
  const enqueue = deps.enqueue ?? enqueueAiReport
  const getJob = deps.getJob ?? getAiReportJob
  const fetchReport = deps.getReportById ?? getReport
  const getStudent = deps.getStudentById ?? defaultGetStudent

  return new Elysia({ name: 'aiReports' })
    .use(serviceGuard)
    .post('/api/org/:auth0Id/reports/ai', async ({ params, body, request, set }) => {
      const { auth0Id } = params as { auth0Id: string }
      if (!auth0Id) {
        return badRequest(set, 'Missing auth0Id parameter')
      }
      const validated = validateAiReportBody(body)
      if (!validated.ok) {
        set.status = 400
        return validated.error
      }
      const value = validated.value

      let teamId: string | null = null
      if (value.student_id) {
        const student = await getStudent(auth0Id, value.student_id)
        if (!student) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        teamId = student.team_id
      }
      const authz = await authorizeOrg(request, auth0Id, 'report.create', { teamId })
      if (!authz.ok) {
        set.status = authz.status
        return authz.body
      }
      const { allowed } = await checkAiReportLimit(auth0Id)
      if (!allowed) {
        set.status = 429
        return buildError(
          'RATE_LIMITED',
          'Hourly AI report limit reached for this organization.',
          true,
        )
      }

      const context = await buildContext(auth0Id, {
        student_id: value.student_id ?? undefined,
        from: value.period_start ?? undefined,
        to: value.period_end ?? undefined,
        report_type: value.report_type,
        scope: authz.caller.studentScope,
      })

      const studentBlock =
        context.student && typeof context.student === 'object'
          ? (context.student as Record<string, unknown>)
          : null
      const sport = typeof studentBlock?.sport === 'string' ? (studentBlock.sport as string) : null
      const studentName =
        typeof studentBlock?.full_name === 'string' ? (studentBlock.full_name as string) : null

      const title =
        value.title ??
        defaultReportTitle(value.report_type, studentName ? { full_name: studentName } : null)

      const flags = evaluateFeatureFlags(authz.caller.verified ?? auth0Id)
      const reportJobId = await enqueue({
        auth0_id: auth0Id,
        report_type: value.report_type,
        period_start: value.period_start,
        period_end: value.period_end,
        title,
        student_id: value.student_id ?? null,
        sport,
        student_name: studentName,
        report_context: context,
        ...(flags['reports.ai_v2'] ? { prompt_version: 'v2' as const } : {}),
      })

      if (!reportJobId) {
        set.status = 503
        return buildError(
          'QUEUE_UNAVAILABLE',
          'Job queue is not configured. Please try again later.',
          true,
        )
      }

      auditOrg(request, auth0Id)('report.ai_enqueued', 'ai_report_job', reportJobId, {
        report_type: value.report_type,
        student_id: value.student_id ?? null,
      })
      set.status = 201
      return { report_job_id: reportJobId, status: 'queued' }
    })
    .get('/api/org/:auth0Id/reports/ai/:reportJobId', async ({ params, request, set }) => {
      const { auth0Id, reportJobId } = params as {
        auth0Id: string
        reportJobId: string
      }
      if (!auth0Id || !reportJobId) {
        return badRequest(set, 'Missing auth0Id or reportJobId parameter')
      }
      const authz = await authorizeOrg(request, auth0Id, 'report.read')
      if (!authz.ok) {
        set.status = authz.status
        return authz.body
      }

      const job = await getJob(reportJobId)
      // Same 404 for missing and cross-org ids so account boundaries don't leak.
      if (!job || job.auth0_id !== auth0Id) {
        set.status = 404
        return buildError('NOT_FOUND', 'Report job not found', false)
      }

      if (job.status === 'done' && job.report_id) {
        const report = await fetchReport(auth0Id, job.report_id)
        if (report && !authz.caller.studentScope.all) {
          if (!report.student_id) {
            set.status = 404
            return buildError('NOT_FOUND', 'Report job not found', false)
          }
          const student = await getStudent(auth0Id, report.student_id)
          if (!student?.team_id || !authz.caller.canSeeTeam(student.team_id)) {
            set.status = 404
            return buildError('NOT_FOUND', 'Report job not found', false)
          }
        }
        set.status = 200
        return {
          report_job_id: job.report_job_id,
          status: job.status,
          report,
        }
      }

      set.status = 200
      return {
        report_job_id: job.report_job_id,
        status: job.status,
        report: null,
      }
    })
}

export default aiReportsRoute()
