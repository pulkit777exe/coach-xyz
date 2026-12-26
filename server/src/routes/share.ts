// ── Share routes ─────────────────────────────────────────────────────────────
// Two concerns in one module:
//   1. orgShareRoute  — guarded POST that mints a share token for an analysis.
//   2. publicShareRoute — UNGUARDED GET that resolves a token to read-only
//      analysis data for players (no auth, no service identity).
// The default export mounts both; index.ts wires it in (reserved edit).

import { Elysia } from 'elysia'
import { badRequest, buildError } from '../lib/errors'
import { orgRoleGuard, serviceGuard, serviceGuardEnabled } from '../lib/serviceGuard'
import { createShareTokenStore, hashShareToken } from '../lib/shareTokens'
import type { ShareTokenStore } from '../lib/shareTokens'
import { getAnalysisByServerJobId } from '../lib/analyses'
import type { DashboardAnalysis } from '../lib/analyses'
import { redactWellness } from '../lib/permissions'
import { readRequestMeta } from '../lib/requestMeta'
import { checkLimit } from '../lib/ratelimit'
import { auditOrg } from '../lib/orgRoute'
import { resolveCaller as defaultResolveCaller } from '../lib/caller'
import { getStudent as defaultGetStudent } from '../lib/orgRoster'

const defaultStore = createShareTokenStore()

export type ShareRouteDeps = {
  store?: ShareTokenStore
  getAnalysis?: (serverJobId: string) => Promise<DashboardAnalysis | null>
  resolveCaller?: typeof defaultResolveCaller
  getStudent?: typeof defaultGetStudent
}

export const orgShareRoute = (deps: ShareRouteDeps = {}) => {
  const store = deps.store ?? defaultStore
  const getAnalysis = deps.getAnalysis ?? getAnalysisByServerJobId
  const resolveCaller = deps.resolveCaller ?? defaultResolveCaller
  const getStudent = deps.getStudent ?? defaultGetStudent

  const canAccessAnalysis = async (
    auth0Id: string,
    request: Request,
    analysis: DashboardAnalysis,
  ): Promise<boolean> => {
    if (!serviceGuardEnabled()) return true
    const caller = await resolveCaller(auth0Id, request)
    if (caller.role === 'owner') return true
    if (!analysis.student_id) return false
    const student = await getStudent(auth0Id, analysis.student_id)
    return Boolean(student?.team_id && caller.canSeeTeam(student.team_id))
  }

  return new Elysia({ name: 'orgShare' })
    .use(serviceGuard)
    .use(orgRoleGuard(['owner', 'head_coach', 'junior_coach']))
    .post('/api/org/:auth0Id/analyses/:jobId/share-token', async ({ params, request, set }) => {
      const { auth0Id, jobId } = params as { auth0Id: string; jobId: string }
      if (!auth0Id || !jobId) {
        return badRequest(set, 'Missing auth0Id or jobId parameter')
      }

      const analysis = await getAnalysis(jobId)
      if (!analysis) {
        set.status = 404
        return buildError('NOT_FOUND', 'Analysis not found', false)
      }

      // orgRoleGuard already established that the caller is the org owner or
      // an active coach-role member. The analysis must belong to the org named
      // by the path — comparing against the *verified* id here would wrongly
      // block a junior/head coach sharing an analysis owned by the org owner.
      if (serviceGuardEnabled() && analysis.auth0_id !== auth0Id) {
        set.status = 403
        return buildError('FORBIDDEN', 'Not authorized to share this analysis', false)
      }
      if (!(await canAccessAnalysis(auth0Id, request, analysis))) {
        set.status = 404
        return buildError('NOT_FOUND', 'Analysis not found', false)
      }

      const issue = await store.createShareToken({
        auth0_id: auth0Id,
        server_job_id: jobId,
      })
      auditOrg(request, auth0Id)('share.created', 'analysis', jobId, {
        expires_at: issue.expires_at,
      })
      set.status = 201
      return {
        token: issue.token,
        expires_at: issue.expires_at,
        url: `/share/${issue.token}`,
      }
    })
    .delete('/api/org/:auth0Id/share-tokens/:token', async ({ params, request, set }) => {
      const { auth0Id, token } = params as { auth0Id: string; token: string }
      if (!token) {
        return badRequest(set, 'Missing share token')
      }
      const record = await store.getShareToken(token)
      if (!record) {
        set.status = 404
        return buildError('NOT_FOUND', 'Share link not found', false)
      }
      // Same org-resource rule as minting: staff roles may revoke shares for
      // analyses owned by the org they administer.
      if (serviceGuardEnabled() && record.auth0_id !== auth0Id) {
        set.status = 403
        return buildError('FORBIDDEN', 'Not authorized to revoke this share', false)
      }
      const analysis = await getAnalysis(record.server_job_id)
      if (analysis) {
        if (!(await canAccessAnalysis(auth0Id, request, analysis))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Share link not found', false)
        }
      } else if (serviceGuardEnabled()) {
        const caller = await resolveCaller(auth0Id, request)
        if (caller.role !== 'owner') {
          set.status = 404
          return buildError('NOT_FOUND', 'Share link not found', false)
        }
      }
      await store.deleteShareToken(token)
      auditOrg(request, auth0Id)('share.revoked', 'share_token', record.server_job_id, {
        token_hash_prefix: hashShareToken(token).slice(0, 12),
      })
      set.status = 200
      return { deleted: true }
    })
}

export const publicShareRoute = (deps: ShareRouteDeps = {}) => {
  const store = deps.store ?? defaultStore
  const getAnalysis = deps.getAnalysis ?? getAnalysisByServerJobId

  return new Elysia({ name: 'publicShare' }).get(
    '/api/share/:token',
    async ({ params, request, set }) => {
      const { token } = params as { token: string }
      // Token-scoped, read-only analysis data: never store in a shared cache.
      set.headers['Cache-Control'] = 'private, no-store'
      if (!token) {
        return badRequest(set, 'Missing share token')
      }

      const meta = readRequestMeta(request)
      const { allowed, reset } = await checkLimit({
        key: `rl:share:public:${meta.clientIp ?? 'unknown'}`,
        limit: 120,
        windowSec: 60,
      })
      if (!allowed) {
        const retryAfter = Math.ceil((reset - Date.now()) / 1000)
        set.status = 429
        return {
          ...buildError('RATE_LIMITED', 'Too many share requests. Try again later.', true),
          retry_after: retryAfter,
        }
      }

      // Raw read first so we can distinguish 404 (never existed) from 410 (expired).
      const record = await store.getShareToken(token)
      if (!record) {
        set.status = 404
        return buildError('NOT_FOUND', 'Share link not found or was removed', false)
      }
      if (Date.parse(record.expires_at) <= Date.now()) {
        set.status = 410
        return buildError('SHARE_EXPIRED', 'This share link has expired.', false)
      }

      const analysis = await getAnalysis(record.server_job_id)
      if (!analysis) {
        set.status = 404
        return buildError('NOT_FOUND', 'Analysis not found', false)
      }

      set.status = 200
      return {
        server_job_id: record.server_job_id,
        expires_at: record.expires_at,
        analysis: {
          // Public link = non-medical audience: strip wellness signals from the
          // shared slice, matching /api/me and the dashboard read path.
          summary_json: redactWellness(analysis.summary_json),
          display_name: analysis.display_name,
          requested_at: analysis.requested_at,
          model: analysis.model,
          video_ready: analysis.video_ready,
        },
      }
    },
  )
}

export default new Elysia({ name: 'share' }).use(orgShareRoute()).use(publicShareRoute())
