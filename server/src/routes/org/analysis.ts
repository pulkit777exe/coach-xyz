import { Elysia } from 'elysia'
import { serviceGuard } from '../../lib/serviceGuard'
import { authorizeOrg, isUuid } from '../../lib/orgRoute'
import { getStudent } from '../../lib/orgRoster'
import { getUserAnalysisById } from '../../lib/analyses'
import { saveCoachFindingReview } from '../../lib/coachFindingReviews'
import { admitAnalysis } from '../../lib/admission'
import { badRequest, buildError } from '../../lib/errors'

export default new Elysia()
  .use(serviceGuard)
  .post('/api/org/:auth0Id/analyze', async ({ params, body, request, set }) => {
    const input = body as Record<string, unknown> | null
    if (!input || !isUuid(input.student_id)) return badRequest(set, 'Choose a roster athlete.')
    const student = await getStudent(params.auth0Id, input.student_id)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Athlete not found.', false)
    }
    const auth = await authorizeOrg(request, params.auth0Id, 'analysis.create', {
      teamId: student.team_id,
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    if (!auth.caller.verified || auth.caller.role === 'player') {
      set.status = 403
      return buildError('FORBIDDEN', 'Staff access required.', false)
    }
    try {
      const outcome = await admitAnalysis({
        request,
        body: input as unknown as NonNullable<Parameters<typeof admitAnalysis>[0]['body']>,
        roster: {
          coachAuth0Id: params.auth0Id,
          requestedBy: auth.caller.verified,
          studentId: student.id,
        },
      })
      if (!outcome.ok) {
        set.status = outcome.status
        return outcome.body
      }
      return { job_id: outcome.serverJobId }
    } catch {
      set.status = 503
      return buildError(
        'ENGINE_UNAVAILABLE',
        'Analysis could not be queued. Please try again.',
        true,
      )
    }
  })
  .patch(
    '/api/org/:auth0Id/analyses/:jobId/findings/:findingId',
    async ({ params, body, request, set }) => {
      const input = body as Record<string, unknown> | null
      const state = input?.review_state
      const correction = input?.correction
      if (
        (state !== 'approved' && state !== 'flagged') ||
        (correction !== null &&
          correction !== undefined &&
          (typeof correction !== 'string' || correction.length > 2000))
      )
        return badRequest(set, 'Invalid finding review.')
      const analysis = await getUserAnalysisById(params.auth0Id, params.jobId)
      const student = analysis?.student_id
        ? await getStudent(params.auth0Id, analysis.student_id)
        : null
      const auth = await authorizeOrg(request, params.auth0Id, 'finding.review', {
        teamId: student?.team_id ?? null,
      })
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }
      if (
        !analysis ||
        !auth.caller.verified ||
        !(await saveCoachFindingReview(
          params.auth0Id,
          params.jobId,
          params.findingId,
          auth.caller.verified,
          state,
          typeof correction === 'string' ? correction.trim() || null : null,
        ))
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Finding unavailable or already reviewed.', false)
      }
      return { review_state: state }
    },
  )
