import {
  buildReportContent as defaultBuildReportContent,
  createReportRecord as defaultCreateReportRecord,
  deleteReport as defaultDeleteReport,
  getReport as defaultGetReport,
  listReports as defaultListReports,
  updateReportRecord as defaultUpdateReportRecord,
} from '../../lib/orgReports'
import { getStudent as defaultGetStudent } from '../../lib/orgRoster'
import { defaultReportTitle, isCalendarDate, isIsoDate } from '../../lib/orgValidate'
import { REPORT_TYPE_SET } from './shared'
import type { ReportType } from '../../lib/orgEnums'
import { badRequest, buildError } from '../../lib/errors'
import { serviceGuard } from '../../lib/serviceGuard'
import { auditOrg, authorizeOrg as defaultAuthorizeOrg } from '../../lib/orgRoute'
import { resolveCaller as defaultResolveCaller } from '../../lib/caller'
import { Elysia } from 'elysia'

export type ReportsRouteDeps = {
  authorizeOrg?: typeof defaultAuthorizeOrg
  resolveCaller?: typeof defaultResolveCaller
  listReports?: typeof defaultListReports
  getReport?: typeof defaultGetReport
  getStudent?: typeof defaultGetStudent
  createReportRecord?: typeof defaultCreateReportRecord
  updateReportRecord?: typeof defaultUpdateReportRecord
  deleteReport?: typeof defaultDeleteReport
  buildReportContent?: typeof defaultBuildReportContent
}

export const reportsRoute = (deps: ReportsRouteDeps = {}) => {
  const authorizeOrg = deps.authorizeOrg ?? defaultAuthorizeOrg
  const resolveCaller = deps.resolveCaller ?? defaultResolveCaller
  const listReports = deps.listReports ?? defaultListReports
  const getReport = deps.getReport ?? defaultGetReport
  const getStudent = deps.getStudent ?? defaultGetStudent
  const createReportRecord = deps.createReportRecord ?? defaultCreateReportRecord
  const updateReportRecord = deps.updateReportRecord ?? defaultUpdateReportRecord
  const deleteReport = deps.deleteReport ?? defaultDeleteReport
  const buildReportContent = deps.buildReportContent ?? defaultBuildReportContent

  return (
    new Elysia()
      .use(serviceGuard)
      // ── Reports ────────────────────────────────────────────────────────────────
      .get('/api/org/:auth0Id/reports', async ({ params, request, set }) => {
        const { auth0Id } = params
        const auth = await authorizeOrg(request, auth0Id, 'report.read')
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const url = new URL(request.url)
        const reports = await listReports(auth0Id, {
          studentId: url.searchParams.get('studentId') ?? undefined,
          scope: auth.caller.studentScope,
        })
        set.status = 200
        return { reports }
      })
      .get('/api/org/:auth0Id/reports/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        const auth = await authorizeOrg(request, auth0Id, 'report.read')
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }
        const report = await getReport(auth0Id, id)
        if (!report) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }
        if (!auth.caller.studentScope.all) {
          if (!report.student_id) {
            set.status = 404
            return buildError('NOT_FOUND', 'Report not found', false)
          }
          const student = await getStudent(auth0Id, report.student_id)
          if (!student?.team_id || !auth.caller.canSeeTeam(student.team_id)) {
            set.status = 404
            return buildError('NOT_FOUND', 'Report not found', false)
          }
        }
        set.status = 200
        return { report }
      })
      .post('/api/org/:auth0Id/reports', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        const { student_id, report_type, period_start, period_end, title } = body as Record<
          string,
          unknown
        >

        if (!report_type || !REPORT_TYPE_SET.has(report_type as string)) {
          return badRequest(set, `report_type must be one of ${[...REPORT_TYPE_SET].join(', ')}`)
        }
        if (period_start !== undefined && !isCalendarDate(period_start)) {
          return badRequest(set, 'period_start must be YYYY-MM-DD')
        }
        if (period_end !== undefined && !isCalendarDate(period_end)) {
          return badRequest(set, 'period_end must be YYYY-MM-DD')
        }

        let student = null
        if (student_id !== undefined && student_id !== null) {
          if (typeof student_id !== 'string') {
            return badRequest(set, 'student_id must be a string')
          }
          student = await getStudent(auth0Id, student_id)
          if (!student) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found', false)
          }
        }

        const auth = await authorizeOrg(request, auth0Id, 'report.create', {
          teamId: student?.team_id ?? null,
        })
        if (!auth.ok) {
          set.status = auth.status
          return auth.body
        }

        const from = isCalendarDate(period_start) ? period_start : undefined
        const to = isCalendarDate(period_end) ? period_end : undefined
        const nextType = report_type as ReportType

        const content = await buildReportContent(auth0Id, {
          student_id: student ? student.id : null,
          from,
          to,
          report_type: nextType,
          scope: auth.caller.studentScope,
        })

        const report = await createReportRecord(auth0Id, {
          student_id: student ? student.id : null,
          report_type: nextType,
          title: typeof title === 'string' && title ? title : defaultReportTitle(nextType, student),
          period_start: from ?? null,
          period_end: to ?? null,
          content_json: content,
        })
        if (!report) {
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Failed to create report', true)
        }
        auditOrg(request, auth0Id)('report.created', 'report', report.id, {
          report_type: nextType,
          student_id: report.student_id,
        })
        set.status = 201
        return { report }
      })
      .put('/api/org/:auth0Id/reports/:id', async ({ params, body, request, set }) => {
        const { auth0Id, id } = params
        const existing = await getReport(auth0Id, id)
        if (!existing) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }

        const caller = await resolveCaller(auth0Id, request)
        let teamId: string | null = null
        if (existing.student_id) {
          const student = await getStudent(auth0Id, existing.student_id)
          teamId = student?.team_id ?? null
        } else if (!caller.studentScope.all) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }
        if (!caller.studentScope.all && (!teamId || !caller.canSeeTeam(teamId))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }
        const decision = caller.decide('report.create', { teamId })
        if (!decision.allow) {
          set.status = 403
          return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
        }

        if (!body || typeof body !== 'object' || Array.isArray(body))
          return badRequest(set, 'Invalid report request body.')
        const { report_type, period_start, period_end, title } = body as Record<string, unknown>

        const toYmd = (v: unknown): string | null =>
          v === null || v === undefined
            ? null
            : typeof v === 'string'
              ? v
              : v instanceof Date
                ? v.toISOString().slice(0, 10)
                : String(v)

        const nextType = (
          report_type === undefined ? existing.report_type : String(report_type)
        ) as ReportType
        if (!REPORT_TYPE_SET.has(nextType)) {
          return badRequest(set, `report_type must be one of ${[...REPORT_TYPE_SET].join(', ')}`)
        }
        if (period_start !== undefined && period_start !== null && !isCalendarDate(period_start)) {
          return badRequest(set, 'period_start must be YYYY-MM-DD')
        }
        if (
          period_end !== undefined &&
          period_end !== null &&
          !isIsoDate(period_end) &&
          !isCalendarDate(period_end)
        ) {
          return badRequest(set, 'period_end must be YYYY-MM-DD')
        }

        const from =
          period_start === undefined
            ? toYmd(existing.period_start)
            : isCalendarDate(period_start)
              ? period_start
              : null
        const to =
          period_end === undefined
            ? toYmd(existing.period_end)
            : isCalendarDate(period_end)
              ? period_end
              : null

        const content = await buildReportContent(auth0Id, {
          student_id: existing.student_id,
          from,
          to,
          report_type: nextType,
          scope: caller.studentScope,
        })

        const report = await updateReportRecord(auth0Id, id, {
          report_type: nextType,
          title: typeof title === 'string' && title.trim() ? title.trim() : existing.title,
          period_start: from ?? null,
          period_end: to ?? null,
          content_json: content,
        })
        if (!report) {
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Failed to update report', true)
        }
        auditOrg(request, auth0Id)('report.updated', 'report', report.id, {
          report_type: nextType,
          student_id: report.student_id,
        })
        set.status = 200
        return { report }
      })
      .delete('/api/org/:auth0Id/reports/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        const existing = await getReport(auth0Id, id)
        if (!existing) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }

        const caller = await resolveCaller(auth0Id, request)
        let teamId: string | null = null
        if (existing.student_id) {
          const student = await getStudent(auth0Id, existing.student_id)
          teamId = student?.team_id ?? null
        } else if (!caller.studentScope.all) {
          // Org-wide reports are outside team-scoped coach visibility.
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }
        if (!caller.studentScope.all && (!teamId || !caller.canSeeTeam(teamId))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }
        const decision = caller.decide('report.delete', { teamId })
        if (!decision.allow) {
          set.status = 403
          return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
        }

        const deleted = await deleteReport(auth0Id, id)
        if (!deleted) {
          set.status = 404
          return buildError('NOT_FOUND', 'Report not found', false)
        }
        auditOrg(request, auth0Id)('report.deleted', 'report', id, {
          student_id: existing.student_id,
          report_type: existing.report_type,
        })
        set.status = 200
        return { deleted: true }
      })
  )
}

export default reportsRoute()
