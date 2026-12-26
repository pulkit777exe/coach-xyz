import {
  applyCoachFindingReviews,
  findLegacyReviewTarget,
  saveCoachFindingReview,
} from '../lib/coachFindingReviews'
import { Elysia } from 'elysia'
import { UUID_PARAM_RE } from '../types'
import { upsertUser, getUserByAuth0Id, resolveAuth0Id } from '../lib/users'
import { getStudent as defaultGetStudent } from '../lib/orgRoster'
import {
  getUserAnalyses,
  getUserAnalysisById as defaultGetUserAnalysisById,
  getUserStats,
  getAnalysisStages,
  deleteAnalysis as defaultDeleteAnalysis,
  cancelAnalysis as defaultCancelAnalysis,
  updateAnalysisDisplayName as defaultUpdateAnalysisDisplayName,
} from '../lib/analyses'
import {
  findingsToCsv,
  getFindingsTrend,
  getStudentFindings as defaultGetStudentFindings,
} from '../lib/findings'
import { parseFindingsTrendQuery, type FindingsTrendQuery } from '../lib/findingsPolicy'
export type { FindingsTrendQuery }
import {
  MAX_CLIPS_PER_ANALYSIS,
  countClips,
  createClip,
  deleteClip,
  listClips,
  parseClipInput,
} from '../lib/clips'
import {
  deleteChatMessages as defaultDeleteChatMessages,
  saveChatMessage,
  getChatMessages,
  getChatMessagesPage,
  toChatMessage,
} from '../lib/chatMessages'
import { withUserJob } from '../lib/userJob'
import { resolveCaller as defaultResolveCaller } from '../lib/caller'
import { answerChatTurn, keywordFallback } from '../lib/chatTurn'
import { checkChatLimit, checkClipLimit, getIP } from '../lib/ratelimit'
import { badRequest, buildError } from '../lib/errors'
import { serviceGuard, serviceGuardEnabled, SERVICE_HEADERS } from '../lib/serviceGuard'
import { auditRoute } from '../lib/audit'
import { admitReanalysis } from '../lib/admission'
import { checkEngineAnalysisSource, requestIdFrom } from '../lib/engine'
import { deliverAnalysisCancellation } from '../lib/workerLifecycle'
import { redactWellness, resolveMedicalAccess } from '../lib/permissions'

export function generateSimpleResponse(
  question: string,
  summary: Record<string, unknown> | null,
): string {
  // Single-sourced in lib/chatTurn (the interactor's fallback). This export
  // stays for compatibility; do not fork the logic here.
  return keywordFallback(question, summary)
}

export type AuthRouteDeps = {
  deleteChatMessages?: typeof defaultDeleteChatMessages
  resolveCaller?: import('../lib/userJob').UserJobDeps['resolveCaller']
  getStudent?: typeof defaultGetStudent
  getStudentFindings?: typeof defaultGetStudentFindings
  getUserAnalysisById?: typeof defaultGetUserAnalysisById
  deleteAnalysis?: typeof defaultDeleteAnalysis
  cancelAnalysis?: typeof defaultCancelAnalysis
  deliverCancellation?: typeof deliverAnalysisCancellation
  updateAnalysisDisplayName?: typeof defaultUpdateAnalysisDisplayName
}

/** Standard 400 response for missing/invalid path params. */
export const authRoute = (deps: AuthRouteDeps = {}) => {
  const deleteChatMessages = deps.deleteChatMessages ?? defaultDeleteChatMessages
  const resolveCaller = deps.resolveCaller ?? defaultResolveCaller
  const getStudent = deps.getStudent ?? defaultGetStudent
  const getStudentFindings = deps.getStudentFindings ?? defaultGetStudentFindings
  const getUserAnalysisById = deps.getUserAnalysisById ?? defaultGetUserAnalysisById
  const deleteAnalysis = deps.deleteAnalysis ?? defaultDeleteAnalysis
  const cancelAnalysis = deps.cancelAnalysis ?? defaultCancelAnalysis
  const deliverCancellation = deps.deliverCancellation ?? deliverAnalysisCancellation
  const updateAnalysisDisplayName =
    deps.updateAnalysisDisplayName ?? defaultUpdateAnalysisDisplayName

  const authorizeAnalysis = async (
    request: Request,
    orgAuth0Id: string,
    analysis: { student_id?: string | null },
    permission: 'analysis.manage' | 'analysis.delete',
  ): Promise<{ ok: true } | { ok: false; status: 403; body: ReturnType<typeof buildError> }> => {
    if (!serviceGuardEnabled()) return { ok: true }
    const caller = await resolveCaller(orgAuth0Id, request)
    const teamId =
      analysis.student_id && typeof analysis.student_id === 'string'
        ? ((await getStudent(orgAuth0Id, analysis.student_id))?.team_id ?? null)
        : null
    const decision = caller.decide(permission, { teamId })
    if (!decision.allow) {
      return {
        ok: false,
        status: 403,
        body: buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false),
      }
    }
    return { ok: true }
  }
  return (
    new Elysia()
      .use(serviceGuard)
      .post('/api/auth/sync', async ({ body, set }) => {
        const { sub, email, name, nickname, picture, email_verified } = body as {
          sub: string
          email?: string
          name?: string
          nickname?: string
          picture?: string
          email_verified?: boolean
        }

        if (!sub) return badRequest(set, 'Missing required field: sub')

        const user = await upsertUser({
          sub,
          email,
          name,
          nickname,
          picture,
          email_verified,
        })

        if (!user) {
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Failed to sync user', true)
        }

        // Resolve to primary auth0_id in case this is a linked account
        const primaryAuth0Id = await resolveAuth0Id(sub)

        // First login forms the org: ensure its registry row exists.
        const { ensureOrg } = await import('../lib/registry')
        await ensureOrg(primaryAuth0Id, name ?? nickname ?? null, sub).catch(() => null)

        set.status = 200
        return { user: { ...user, auth0_id: primaryAuth0Id } }
      })
      .get('/api/auth/user/:auth0Id', async ({ params, set }) => {
        const { auth0Id } = params

        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }

        const user = await getUserByAuth0Id(auth0Id)

        if (!user) {
          set.status = 404
          return buildError('NOT_FOUND', 'User not found', false)
        }

        set.status = 200
        return { user }
      })
      .get('/api/auth/user/:auth0Id/analyses', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }

        const url = new URL(request.url)
        const limit = Math.min(Number(url.searchParams.get('limit') || 20), 100)
        const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0)
        const unlinked = url.searchParams.get('unlinked') === '1'
        const q = (url.searchParams.get('q') || '').trim().slice(0, 120)
        const statusRaw = (url.searchParams.get('status') || '').trim()
        const status =
          statusRaw === 'complete' || statusRaw === 'failed' || statusRaw === 'active'
            ? statusRaw
            : undefined
        const sport = (url.searchParams.get('sport') || '').trim().slice(0, 64)
        const dateFrom = (url.searchParams.get('dateFrom') || '').trim()
        const dateTo = (url.searchParams.get('dateTo') || '').trim()

        const access = serviceGuardEnabled() ? await resolveCaller(auth0Id, request) : null
        if (access && (!access.can('analysis.read') || access.role === 'player')) {
          set.status = 403
          return buildError('FORBIDDEN', 'Staff analysis access required.', false)
        }
        const { analyses, total } = await getUserAnalyses(auth0Id, limit, offset, {
          unlinked,
          scopeTeamIds: access && access.role !== 'owner' ? access.teamIds : null,
          ...(q ? { q } : {}),
          ...(status ? { status } : {}),
          ...(sport ? { sport } : {}),
          ...(dateFrom ? { dateFrom } : {}),
          ...(dateTo ? { dateTo } : {}),
        })
        const caller = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
        const maySee = await resolveMedicalAccess(auth0Id, caller)
        set.status = 200
        return {
          analyses: maySee
            ? analyses
            : analyses.map((a) => ({ ...a, summary_json: redactWellness(a.summary_json) })),
          total,
        }
      })
      .get('/api/auth/user/:auth0Id/analyses/:jobId', async ({ params, request, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          return badRequest(set, 'Missing required parameters')
        }

        const analysis = await getUserAnalysisById(auth0Id, jobId)
        if (!analysis) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }

        if (serviceGuardEnabled()) {
          const access = await resolveCaller(auth0Id, request)
          const athlete = analysis.student_id
            ? await getStudent(auth0Id, analysis.student_id)
            : null
          if (
            !access.can('analysis.read') ||
            access.role === 'player' ||
            (access.role !== 'owner' && (!athlete?.team_id || !access.canSeeTeam(athlete.team_id)))
          ) {
            set.status = 404
            return buildError('NOT_FOUND', 'Analysis not found', false)
          }
        }

        // Wellness signals stay behind the medical boundary (§5).
        const caller = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
        const maySee = await resolveMedicalAccess(auth0Id, caller)
        set.status = 200
        return {
          analysis: {
            ...analysis,
            summary_json: await applyCoachFindingReviews(jobId, analysis.summary_json).then(
              (summary) => (maySee ? summary : redactWellness(summary)),
            ),
          },
        }
      })
      .get('/api/auth/user/:auth0Id/stats', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }

        const access = serviceGuardEnabled() ? await resolveCaller(auth0Id, request) : null
        if (access && (!access.can('analysis.read') || access.role === 'player')) {
          set.status = 403
          return buildError('FORBIDDEN', 'Staff analysis access required.', false)
        }
        const stats = await getUserStats(
          auth0Id,
          access && access.role !== 'owner' ? access.teamIds : null,
        )
        set.status = 200
        return { stats }
      })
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
        const url = new URL(request.url)
        const studentId = url.searchParams.get('student_id') ?? ''
        if (!UUID_PARAM_RE.test(studentId)) {
          return badRequest(set, 'student_id must be a valid UUID')
        }
        const student = await getStudent(auth0Id, studentId)
        if (!student) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        if (serviceGuardEnabled()) {
          const caller = await resolveCaller(auth0Id, request)
          if (
            !caller.studentScope.all &&
            !(student.team_id && caller.studentScope.teamIds.includes(student.team_id))
          ) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found', false)
          }
        }
        const limitRaw = Number(url.searchParams.get('limit') || 50)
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
        if (!UUID_PARAM_RE.test(studentId)) {
          return badRequest(set, 'student_id must be a valid UUID')
        }
        const student = await getStudent(auth0Id, studentId)
        if (!student) {
          set.status = 404
          return buildError('NOT_FOUND', 'Student not found', false)
        }
        if (serviceGuardEnabled()) {
          const caller = await resolveCaller(auth0Id, request)
          if (
            !caller.studentScope.all &&
            !(student.team_id && caller.studentScope.teamIds.includes(student.team_id))
          ) {
            set.status = 404
            return buildError('NOT_FOUND', 'Student not found', false)
          }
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
      // Clips (subclip bookmarks on the rendered video). Curatorial like finding
      // review: owner self-passes, members need finding.review.
      .get('/api/auth/user/:auth0Id/analyses/:jobId/clips', async ({ params, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          return badRequest(set, 'Missing required parameters')
        }
        set.status = 200
        return { clips: await listClips(auth0Id, jobId) }
      })
      .post(
        '/api/auth/user/:auth0Id/analyses/:jobId/clips',
        async ({ params, body, request, set }) => {
          const { auth0Id, jobId } = params
          return withUserJob(
            request,
            set,
            {
              auth0Id,
              resourceId: jobId,
              permission: 'Clip creation requires the finding.review permission',
            },
            async (caller) => {
              const { allowed, reset } = await checkClipLimit(caller.verified ?? getIP(request))
              if (!allowed) {
                return {
                  status: 429,
                  body: {
                    ...buildError('RATE_LIMITED', 'Too many clip writes. Try again later.', true),
                    retry_after: Math.ceil((reset - Date.now()) / 1000),
                  },
                }
              }
              const parsed = parseClipInput((body ?? {}) as Record<string, unknown>)
              if (!parsed.ok) {
                return { status: 400, body: buildError('INVALID_REQUEST', parsed.reason, false) }
              }
              const existing = await getUserAnalysisById(auth0Id, jobId)
              if (!existing) {
                return { status: 404, body: buildError('NOT_FOUND', 'Analysis not found', false) }
              }
              if ((await countClips(auth0Id, jobId)) >= MAX_CLIPS_PER_ANALYSIS) {
                return {
                  status: 409,
                  body: buildError(
                    'INVALID_REQUEST',
                    'Clip limit reached for this analysis',
                    false,
                  ),
                }
              }
              const clip = await createClip(auth0Id, jobId, parsed.cleaned, caller.verified)
              if (!clip) {
                return {
                  status: 400,
                  body: buildError(
                    'INVALID_REQUEST',
                    'Could not create clip (unknown finding?)',
                    false,
                  ),
                }
              }
              return {
                status: 201,
                body: { clip },
                audit: { action: 'clip.created', entity: 'clip', id: clip.id, meta: { jobId } },
              }
            },
          )
        },
      )
      .delete(
        '/api/auth/user/:auth0Id/analyses/:jobId/clips/:clipId',
        async ({ params, request, set }) => {
          const { auth0Id, jobId, clipId } = params
          return withUserJob(
            request,
            set,
            {
              auth0Id,
              resourceId: clipId,
              jobId,
              permission: 'Clip deletion requires the finding.review permission',
            },
            async (caller) => {
              const { allowed, reset } = await checkClipLimit(caller.verified ?? getIP(request))
              if (!allowed) {
                return {
                  status: 429,
                  body: {
                    ...buildError('RATE_LIMITED', 'Too many clip writes. Try again later.', true),
                    retry_after: Math.ceil((reset - Date.now()) / 1000),
                  },
                }
              }
              const removed = await deleteClip(auth0Id, jobId, clipId)
              if (!removed) {
                return { status: 404, body: buildError('NOT_FOUND', 'Clip not found', false) }
              }
              return {
                status: 200,
                body: { deleted: true },
                audit: { action: 'clip.deleted', entity: 'clip', id: clipId, meta: { jobId } },
              }
            },
          )
        },
      )
      .get('/api/auth/user/:auth0Id/analyses/:jobId/stages', async ({ params, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          return badRequest(set, 'Missing required parameters')
        }
        const analysis = await getUserAnalysisById(auth0Id, jobId)
        if (!analysis) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }
        set.status = 200
        return { stages: await getAnalysisStages(auth0Id, jobId) }
      })
      .patch('/api/auth/user/:auth0Id/analyses/:jobId', async ({ params, body, request, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          return badRequest(set, 'Missing required parameters')
        }

        const { display_name } = body as { display_name?: string }
        if (display_name !== undefined && typeof display_name !== 'string') {
          return badRequest(set, 'display_name must be a string')
        }

        const existing = await getUserAnalysisById(auth0Id, jobId)
        if (!existing) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }
        const authz = await authorizeAnalysis(request, auth0Id, existing, 'analysis.manage')
        if (!authz.ok) {
          set.status = authz.status
          return authz.body
        }

        if (display_name !== undefined) {
          const analysis = await updateAnalysisDisplayName(auth0Id, jobId, display_name)
          if (!analysis) {
            set.status = 404
            return buildError('NOT_FOUND', 'Analysis not found', false)
          }
          set.status = 200
          return { analysis }
        }

        set.status = 200
        return { analysis: existing }
      })
      // Coach review of a finding (approve/flag). Requires the finding.review  // permission: owner self-passes; members resolve via org role.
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
      .post('/api/auth/user/:auth0Id/analyses/:jobId/cancel', async ({ params, request, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          return badRequest(set, 'Missing required parameters')
        }
        const analysis = await getUserAnalysisById(auth0Id, jobId)
        if (!analysis) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }
        const authz = await authorizeAnalysis(request, auth0Id, analysis, 'analysis.manage')
        if (!authz.ok) {
          set.status = authz.status
          return authz.body
        }
        if (analysis.error_code === 'ANALYSIS_CANCELLED') return { cancelled: true }
        if (analysis.complete) return badRequest(set, 'Analysis is already complete')
        const engineJobId = await cancelAnalysis(auth0Id, jobId)
        if (!engineJobId) {
          const current = await getUserAnalysisById(auth0Id, jobId)
          if (current?.error_code === 'ANALYSIS_CANCELLED') return { cancelled: true }
          set.status = 409
          return buildError('BAD_REQUEST', 'Analysis changed before cancellation.', false)
        }
        void deliverCancellation(jobId, engineJobId)
        auditRoute(request, auth0Id, 'analysis.cancelled', 'analysis', jobId)
        set.status = 200
        return { cancelled: true }
      }) // Delete an analysis and its derived rows (retention §30).
      .delete('/api/auth/user/:auth0Id/analyses/:jobId', async ({ params, request, set }) => {
        const { auth0Id, jobId } = params
        if (!auth0Id || !jobId) {
          return badRequest(set, 'Missing required parameters')
        }
        const analysis = await getUserAnalysisById(auth0Id, jobId)
        if (!analysis) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }
        const authz = await authorizeAnalysis(request, auth0Id, analysis, 'analysis.delete')
        if (!authz.ok) {
          set.status = authz.status
          return authz.body
        }
        const removed = await deleteAnalysis(auth0Id, jobId)
        if (!removed) {
          set.status = 404
          return buildError('NOT_FOUND', 'Analysis not found', false)
        }
        void deliverCancellation(jobId, analysis.engine_job_id, true)
        auditRoute(request, auth0Id, 'analysis.deleted', 'analysis', jobId)
        set.status = 200
        return { deleted: true }
      })
      .post(
        '/api/auth/user/:auth0Id/analyses/:jobId/reanalyze',
        async ({ params, request, set }) => {
          const { auth0Id, jobId } = params
          if (!auth0Id || !jobId) {
            return badRequest(set, 'Missing required parameters')
          }
          const analysis = await getUserAnalysisById(auth0Id, jobId)
          if (!analysis) {
            set.status = 404
            return buildError('NOT_FOUND', 'Analysis not found', false)
          }

          const authz = await authorizeAnalysis(request, auth0Id, analysis, 'analysis.manage')
          if (!authz.ok) {
            set.status = authz.status
            return authz.body
          }

          if (!analysis.complete || analysis.error_code || analysis.error_message) {
            set.status = 409
            return buildError(
              'ANALYSIS_NOT_READY',
              'The original analysis must have finished successfully before it can be run again.',
              false,
            )
          }

          const available = await checkEngineAnalysisSource(
            analysis.engine_job_id,
            requestIdFrom(request),
          ).catch(() => null)
          if (available === null) {
            set.status = 503
            return buildError(
              'ENGINE_UNAVAILABLE',
              'Could not check the original clip. Try again shortly.',
            )
          }
          if (!available) {
            set.status = 409
            return buildError(
              'SOURCE_VIDEO_UNAVAILABLE',
              'Source video is unavailable for reanalysis. Re-upload the video to run a new analysis.',
              false,
            )
          }

          const requestedBy = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id) ?? null
          const outcome = await admitReanalysis({
            request,
            source: {
              jobId,
              engineJobId: analysis.engine_job_id,
              auth0Id,
              requestedBy,
              sessionToken: analysis.session_token ?? null,
              playerIndex: analysis.player_index ?? null,
              model: (analysis.model as string) || '',
              studentId: analysis.student_id ?? null,
              videoKey: analysis.video_key ?? null,
            },
          })
          if (!outcome.ok) {
            set.status = outcome.status
            return outcome.body
          }

          auditRoute(request, auth0Id, 'analysis.reanalyzed', 'analysis', jobId, {
            new_job_id: outcome.serverJobId,
          })
          set.status = 202
          return { job_id: outcome.serverJobId, reanalyzed_from_job_id: jobId }
        },
      )
      .get(
        '/api/auth/user/:auth0Id/analyses/:jobId/chat',
        async ({ params, query, request, set }) => {
          const { auth0Id, jobId } = params
          return withUserJob(
            request,
            set,
            {
              auth0Id,
              resourceId: jobId,
              permission: 'Analysis chat requires the analysis.read permission',
              requiredPermission: 'analysis.read',
            },
            async (caller) => {
              const rate = await checkChatLimit(
                `auth:${caller.verified ?? getIP(request)}:${auth0Id}:read`,
              )
              if (!rate.allowed) {
                return {
                  status: 429,
                  body: {
                    ...buildError(
                      'RATE_LIMITED',
                      'Too many chat requests. Please slow down.',
                      true,
                    ),
                    retry_after: Math.ceil((rate.reset - Date.now()) / 1000),
                  },
                }
              }
              const limitRaw = (query as Record<string, string | undefined> | undefined)?.limit
              const offsetRaw = (query as Record<string, string | undefined> | undefined)?.offset
              const hasPaging = limitRaw !== undefined || offsetRaw !== undefined
              if (hasPaging) {
                const limit = limitRaw !== undefined ? Number(limitRaw) : undefined
                const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined
                const page = await getChatMessagesPage(jobId, auth0Id, {
                  limit: Number.isFinite(limit) ? limit : undefined,
                  offset: Number.isFinite(offset) ? offset : undefined,
                })
                return {
                  status: 200,
                  body: {
                    messages: page.messages.map(toChatMessage),
                    total: page.total,
                    hasMore: page.hasMore,
                  },
                }
              }
              const messages = await getChatMessages(jobId, auth0Id)
              return { status: 200, body: { messages: messages.map(toChatMessage) } }
            },
          )
        },
      )
      .post(
        '/api/auth/user/:auth0Id/analyses/:jobId/chat',
        async ({ params, body, request, set }) => {
          const { auth0Id, jobId } = params
          return withUserJob(
            request,
            set,
            {
              auth0Id,
              resourceId: jobId,
              permission: 'Analysis chat requires the analysis.read permission',
              requiredPermission: 'analysis.read',
            },
            async (caller) => {
              const { message } = body as { message?: string }
              if (!message || typeof message !== 'string' || !message.trim()) {
                return {
                  status: 400,
                  body: buildError('INVALID_REQUEST', 'Missing message', false),
                }
              }
              if (message.length > 4000) {
                return {
                  status: 400,
                  body: buildError(
                    'INVALID_REQUEST',
                    'message must be under 4000 characters',
                    false,
                  ),
                }
              }

              // Rate limit by verified caller identity and target org/resource, not by IP+target only.
              const rate = await checkChatLimit(
                `auth:${caller.verified ?? getIP(request)}:${auth0Id}`,
              )
              if (!rate.allowed) {
                return {
                  status: 429,
                  body: {
                    ...buildError(
                      'RATE_LIMITED',
                      'Too many chat requests. Please slow down.',
                      true,
                    ),
                    retry_after: Math.ceil((rate.reset - Date.now()) / 1000),
                  },
                }
              }

              const analysis = await getUserAnalysisById(auth0Id, jobId)
              if (!analysis) {
                return { status: 404, body: buildError('NOT_FOUND', 'Analysis not found', false) }
              }

              const trimmed = message.trim()
              await saveChatMessage({
                serverJobId: jobId,
                auth0Id,
                role: 'user',
                content: trimmed,
              })

              const summary = analysis.summary_json as Record<string, unknown> | null
              const history = await getChatMessages(jobId, auth0Id)
              const assistantMessage = await answerChatTurn({
                message: trimmed,
                summary,
                engineJobId: analysis.engine_job_id,
                conversationHistory: history.map((m) => ({
                  role: m.role,
                  content: m.content,
                })),
              })

              await saveChatMessage({
                serverJobId: jobId,
                auth0Id,
                role: 'assistant',
                content: assistantMessage,
              })

              return {
                status: 200,
                body: { message: assistantMessage, role: 'assistant' },
                audit: {
                  action: 'chat.message_created',
                  entity: 'analysis',
                  id: jobId,
                  meta: { targetAuth0Id: auth0Id, jobId },
                },
              }
            },
          )
        },
      )
      .delete('/api/auth/user/:auth0Id/analyses/:jobId/chat', async ({ params, request, set }) => {
        const { auth0Id, jobId } = params
        return withUserJob(
          request,
          set,
          {
            auth0Id,
            resourceId: jobId,
            permission: 'Analysis chat requires the analysis.read permission',
            requiredPermission: 'analysis.read',
          },
          async () => {
            const deleted = await deleteChatMessages(jobId, auth0Id)
            return {
              status: 200,
              body: { deleted },
              audit: {
                action: 'chat.cleared',
                entity: 'analysis',
                id: jobId,
                meta: { targetAuth0Id: auth0Id, jobId, deleted },
              },
            }
          },
          deps.resolveCaller ? { resolveCaller: deps.resolveCaller } : undefined,
        )
      })
  )
}

export default authRoute()
