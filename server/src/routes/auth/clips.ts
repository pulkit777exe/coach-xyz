import { Elysia } from 'elysia'

import { getUserAnalysisById as defaultGetUserAnalysisById } from '../../lib/analyses'
import {
  MAX_CLIPS_PER_ANALYSIS,
  countClips,
  createClip,
  deleteClip,
  listClips,
  parseClipInput,
} from '../../lib/clips'
import { badRequest, buildError } from '../../lib/errors'
import { checkClipLimit, getIP } from '../../lib/ratelimit'
import { serviceGuard } from '../../lib/serviceGuard'
import { withUserJob } from '../../lib/userJob'

export type ClipsAuthRouteDeps = {
  getUserAnalysisById?: typeof defaultGetUserAnalysisById
}

// Subclip bookmarks on a rendered analysis video. Curatorial like finding
// review: owner self-passes, org members need finding.review.
export const clipsAuthRoute = (deps: ClipsAuthRouteDeps = {}) => {
  const getUserAnalysisById = deps.getUserAnalysisById ?? defaultGetUserAnalysisById
  return new Elysia()
    .use(serviceGuard)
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
                body: buildError('INVALID_REQUEST', 'Clip limit reached for this analysis', false),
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
}

export default clipsAuthRoute
