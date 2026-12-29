import { Elysia } from 'elysia'

import { auditRoute } from '../../lib/audit'
import { resolveCaller as defaultResolveCaller } from '../../lib/caller'
import {
  findLegacyReviewTarget as defaultFindLegacyReviewTarget,
  saveCoachFindingReview as defaultSaveCoachFindingReview,
} from '../../lib/coachFindingReviews'
import { badRequest, buildError } from '../../lib/errors'
import {
  findingsToCsv,
  getFindingsTrend,
  getStudentFindings as defaultGetStudentFindings,
} from '../../lib/findings'
import { parseFindingsTrendQuery } from '../../lib/findingsPolicy'
import { getStudent as defaultGetStudent } from '../../lib/orgRoster'
import { serviceGuard, serviceGuardEnabled } from '../../lib/serviceGuard'
import { withUserJob } from '../../lib/userJob'
import { UUID_PARAM_RE } from '../../types'

export type FindingsAuthRouteDeps = {
  getStudent?: typeof defaultGetStudent
  getStudentFindings?: typeof defaultGetStudentFindings
  resolveCaller?: typeof defaultResolveCaller
  findLegacyReviewTarget?: typeof defaultFindLegacyReviewTarget
  saveCoachFindingReview?: typeof defaultSaveCoachFindingReview
}

export const findingsAuthRoute = (deps: FindingsAuthRouteDeps = {}) => {
  const getStudent = deps.getStudent ?? defaultGetStudent
  const getStudentFindings = deps.getStudentFindings ?? defaultGetStudentFindings
  const resolveCaller = deps.resolveCaller ?? defaultResolveCaller
  const findLegacyReviewTarget = deps.findLegacyReviewTarget ?? defaultFindLegacyReviewTarget
  const saveCoachFindingReview = deps.saveCoachFindingReview ?? defaultSaveCoachFindingReview

  /**
   * Validate the student id, confirm the student exists, and enforce the
   * caller's roster/team scope. Returns the student or the error response data.
   */
  const resolveFindingsStudent = async (
    auth0Id: string,
    studentId: string,
    request: Request,
  ): Promise<
    | { ok: true; student: NonNullable<Awaited<ReturnType<typeof getStudent>>> }
    | { ok: false; status: 400 | 404; body: ReturnType<typeof buildError> }
  > => {
    if (!UUID_PARAM_RE.test(studentId)) {
      return {
        ok: false,
        status: 400,
        body: buildError('INVALID_REQUEST', 'student_id must be a valid UUID', false),
      }
    }
    const student = await getStudent(auth0Id, studentId)
    if (!student) {
      return {
        ok: false,
        status: 404,
        body: buildError('NOT_FOUND', 'Student not found', false),
      }
    }
    if (serviceGuardEnabled()) {
      const caller = await resolveCaller(auth0Id, request)
      if (
        !caller.studentScope.all &&
        !(student.team_id && caller.studentScope.teamIds.includes(student.team_id))
      ) {
        return {
          ok: false,
          status: 404,
          body: buildError('NOT_FOUND', 'Student not found', false),
        }
      }
    }
    return { ok: true, student }
  }

  return (
    new Elysia()
      .use(serviceGuard)
      .get('/api/auth/user/:auth0Id/findings/trends', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const url = new URL(request.url)
        const trends = await getFindingsTrend(auth0Id, parseFindingsTrendQuery(url.searchParams))
        set.status = 200
        return { trends }
      })
      .get('/api/auth/user/:auth0Id/findings', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const studentId = new URL(request.url).searchParams.get('student_id') ?? ''
        const resolved = await resolveFindingsStudent(auth0Id, studentId, request)
        if (!resolved.ok) {
          set.status = resolved.status
          return resolved.body
        }
        const limitRaw = Number(new URL(request.url).searchParams.get('limit') || 50)
        const limit = Number.isFinite(limitRaw)
          ? Math.min(Math.max(Math.floor(limitRaw), 1), 200)
          : 50
        set.status = 200
        return { findings: await getStudentFindings(auth0Id, studentId, limit) }
      })
      .get('/api/auth/user/:auth0Id/findings/export', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const url = new URL(request.url)
        const studentId = url.searchParams.get('student_id') ?? ''
        const resolved = await resolveFindingsStudent(auth0Id, studentId, request)
        if (!resolved.ok) {
          set.status = resolved.status
          return resolved.body
        }
        const limitRaw = Number(url.searchParams.get('limit') || 200)
        const limit = Number.isFinite(limitRaw)
          ? Math.min(Math.max(Math.floor(limitRaw), 1), 500)
          : 200
        const findings = await getStudentFindings(auth0Id, studentId, limit)
        auditRoute(request, auth0Id, 'findings.exported', 'findings', studentId, {
          student_id: studentId,
          count: findings.length,
        })
        set.status = 200
        set.headers['content-type'] = 'text/csv; charset=utf-8'
        set.headers['content-disposition'] = `attachment; filename="findings-${studentId}.csv"`
        return `\ufeff${findingsToCsv(findings)}`
      })
      // Coach review of a finding (approve/flag). Requires the finding.review
      // permission: owner self-passes; members resolve via org role.
      .patch(
        '/api/auth/user/:auth0Id/findings/:findingId',
        async ({ params, body, request, set }) => {
          const { auth0Id, findingId } = params
          const { review_state } = (body ?? {}) as { review_state?: unknown }
          if (review_state !== 'approved' && review_state !== 'flagged') {
            return badRequest(set, 'review_state must be approved or flagged')
          }
          const target = await findLegacyReviewTarget(auth0Id, findingId)
          if (!target) {
            set.status = 404
            return buildError('NOT_FOUND', 'Finding not found or ambiguous', false)
          }
          return withUserJob(
            request,
            set,
            {
              auth0Id,
              resourceId: findingId,
              resource: { teamId: target.team_id },
              permission: 'Finding review requires the finding.review permission',
            },
            async (caller) => {
              const updated = Boolean(
                caller.verified &&
                (await saveCoachFindingReview(
                  auth0Id,
                  target.server_job_id,
                  findingId,
                  caller.verified,
                  review_state,
                  null,
                )),
              )
              if (!updated) {
                return {
                  status: 404,
                  body: buildError('NOT_FOUND', 'Finding not found or already reviewed', false),
                }
              }
              return { status: 200, body: { id: findingId, review_state } }
            },
          )
        },
      )
  )
}

export default findingsAuthRoute
