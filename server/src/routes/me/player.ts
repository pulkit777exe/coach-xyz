import { Elysia } from 'elysia'

import { badRequest, buildError } from '../../lib/errors'
import { SESSION_TOKEN_RE } from '../../types'
import {
  playerScheduleScope,
  resolvePlayerScope,
  withPlayerScope,
  withVerified,
} from '../../lib/playerScope'
import { attendanceSummary, listAttendance, listSchedule } from '../../lib/orgAttendance'
import {
  getReport,
  getStudentAnalyses,
  getStudentPerformanceSeries,
  listReports,
} from '../../lib/orgReports'
import { applyCoachFindingReviews } from '../../lib/coachFindingReviews'
import { cancelAnalysis, getUserAnalysisById } from '../../lib/analyses'
import { auditRoute } from '../../lib/audit'
import { deliverAnalysisCancellation } from '../../lib/workerLifecycle'
import { listObjectives, submitObjectiveFollowup } from '../../lib/orgObjectives'
import { serviceGuard } from '../../lib/serviceGuard'
import { redactWellness } from '../../lib/permissions'
import { boundedInt } from '../../lib/env'

// Player-facing self-scope routes, extracted from routes/me.ts: attendance,
// schedule, performance, objectives, analyses and reports linked to the
// caller's student row. All paths stay under the identity boundary.
export const mePlayerRoute = () =>
  new Elysia()
    .use(serviceGuard)
    // Own attendance history + summary (joined with the linked player scope)
    .get('/api/me/attendance', async ({ request, set }) => {
      return withPlayerScope(
        request,
        set,
        { records: [], summary: null, linked: false },
        async ({ student, coachAuth0Id }) => {
          const url = new URL(request.url)
          const from = url.searchParams.get('from') ?? undefined
          const to = url.searchParams.get('to') ?? undefined

          const [records, summary] = await Promise.all([
            listAttendance(coachAuth0Id, { from, to, studentId: student.id }),
            attendanceSummary(coachAuth0Id, { from, to, studentId: student.id }),
          ])

          set.status = 200
          return { records, summary, linked: true }
        },
      )
    })

    // Team schedule (all events for the owning coach's org)
    .get('/api/me/schedule', async ({ request, set }) => {
      return withPlayerScope(
        request,
        set,
        { events: [], linked: false },
        async ({ student, coachAuth0Id }) => {
          const url = new URL(request.url)
          const from = url.searchParams.get('from') ?? undefined
          const to = url.searchParams.get('to') ?? undefined

          // Players see only their own team's events (never the whole org).
          // Team-less players get none; org-wide rows with a null team_id are
          // intentionally not exposed to players.
          const scope = playerScheduleScope(student.team_id)
          const events = scope ? await listSchedule(coachAuth0Id, { from, to, scope }) : []
          set.status = 200
          return { events, linked: true }
        },
      )
    })

    // Own performance trends (analysis form scores + any manual metrics)
    .get('/api/me/performance', async ({ request, set }) => {
      return withPlayerScope(
        request,
        set,
        { points: [], linked: false },
        async ({ student, coachAuth0Id }) => {
          const url = new URL(request.url)
          const from = url.searchParams.get('from') ?? undefined
          const to = url.searchParams.get('to') ?? undefined

          const points = await getStudentPerformanceSeries(coachAuth0Id, student.id, {
            from,
            to,
          })
          set.status = 200
          return { points, linked: true }
        },
      )
    })

    // Own training objectives (read-only player view of the coaching loop)
    .get('/api/me/objectives', async ({ request, set }) => {
      return withPlayerScope(
        request,
        set,
        { objectives: [], linked: false },
        async ({ student, coachAuth0Id }) => {
          const objectives = await listObjectives(coachAuth0Id, { studentId: student.id })
          set.status = 200
          return { objectives, linked: true }
        },
      )
    })

    .post('/api/me/objectives/:id/followup', async ({ params, body, request, set }) => {
      const { id } = params
      const jobId = (body as { job_id?: unknown } | null)?.job_id
      if (!SESSION_TOKEN_RE.test(id) || typeof jobId !== 'string' || !jobId || jobId.length > 200) {
        return badRequest(set, 'A valid objective and follow-up analysis are required.')
      }
      return withPlayerScope(
        request,
        set,
        { objective: null, linked: false },
        async ({ student, coachAuth0Id }) => {
          const objective = await submitObjectiveFollowup(coachAuth0Id, student.id, id, jobId)
          if (!objective) {
            set.status = 404
            return buildError('NOT_FOUND', 'Assignment or eligible follow-up not available.', false)
          }
          return { objective, linked: true }
        },
      )
    })

    // Own analyses (analysis_history rows linked to the player's student row)
    .get('/api/me/analyses', async ({ request, set }) => {
      return withPlayerScope(
        request,
        set,
        { analyses: [], linked: false },
        async ({ student, coachAuth0Id }) => {
          const url = new URL(request.url)
          const limit = boundedInt(url.searchParams.get('limit'), 50, 1, 100)

          const analyses = await getStudentAnalyses(coachAuth0Id, student.id, limit)
          // Player scope never carries wellness signals (§5) — strip injury_risk.
          set.status = 200
          return {
            analyses: analyses.map((a) => ({
              ...a,
              summary_json: redactWellness(a.summary_json),
            })),
            linked: true,
          }
        },
      )
    })

    .get('/api/me/analyses/:jobId', async ({ params, request, set }) => {
      return withPlayerScope(
        request,
        set,
        { analysis: null, linked: false },
        async ({ student, coachAuth0Id }) => {
          const analysis = await getUserAnalysisById(coachAuth0Id, params.jobId)
          if (!analysis || analysis.student_id !== student.id) {
            set.status = 404
            return buildError('NOT_FOUND', 'Analysis not found', false)
          }
          const {
            server_job_id,
            display_name,
            requested_at,
            completed_at,
            complete,
            video_ready,
            error_code,
            summary_json,
          } = analysis
          return {
            linked: true,
            analysis: {
              server_job_id,
              display_name,
              requested_at,
              completed_at,
              complete,
              video_ready,
              error_code,
              summary_json: redactWellness(
                await applyCoachFindingReviews(params.jobId, summary_json),
              ),
            },
          }
        },
      )
    })

    // Athletes may cancel only an analysis they personally submitted for their linked student.
    .post('/api/me/analyses/:jobId/cancel', async ({ params, request, set }) => {
      return withVerified(request, set, async (verified) => {
        const scope = await resolvePlayerScope(
          verified,
          undefined,
          request.headers.get('x-player-org'),
        )
        if (!scope.student || !scope.coachAuth0Id) {
          set.status = 403
          return buildError('FORBIDDEN', 'No linked player account.', false)
        }
        const analysis = await getUserAnalysisById(scope.coachAuth0Id, params.jobId)
        if (
          !analysis ||
          analysis.student_id !== scope.student.id ||
          analysis.requested_by !== verified
        ) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found.', false)
        }
        if (analysis.error_code === 'ANALYSIS_CANCELLED') return { cancelled: true }
        const engineId = await cancelAnalysis(scope.coachAuth0Id, params.jobId, {
          studentId: scope.student.id,
          requestedBy: verified,
        })
        if (!engineId) {
          set.status = 409
          return buildError('INVALID_REQUEST', 'This analysis has already finished.', false)
        }
        void deliverAnalysisCancellation(params.jobId, engineId)
        auditRoute(request, scope.coachAuth0Id, 'analysis.cancelled', 'analysis', params.jobId)
        return { cancelled: true }
      })
    })

    // Reports that mention me (student-scoped)
    .get('/api/me/reports', async ({ request, set }) => {
      return withPlayerScope(
        request,
        set,
        { reports: [], linked: false },
        async ({ student, coachAuth0Id }) => {
          const reports = await listReports(coachAuth0Id, { studentId: student.id })
          set.status = 200
          return { reports, linked: true }
        },
      )
    })

    .get('/api/me/reports/:id', async ({ request, params, set }) => {
      return withPlayerScope(
        request,
        set,
        { report: null, linked: false },
        async ({ student, coachAuth0Id }) => {
          const report = await getReport(coachAuth0Id, params.id)
          if (!report || report.student_id !== student.id) {
            set.status = 404
            return buildError('NOT_FOUND', 'Report not found', false)
          }

          set.status = 200
          return { report, linked: true }
        },
      )
    })
