import { Elysia } from 'elysia'

import { engineVideoExport, getDownloadStream, requestIdFrom } from '../lib/engine'
import { buildError, isCoachAIError } from '../lib/errors'
import { capabilityLimitKey, gateRateLimit, resolveJobRoute } from '../lib/capability'
import { resolveJobCaller } from '../lib/jobAccess'
import { checkDownloadLimit } from '../lib/ratelimit'
import { markAnalysisDownloaded, getAnalysisByServerJobId } from '../lib/analyses'
import { auditRoute } from '../lib/audit'

async function exportForJob(
  jobId: string,
  request: Request,
  set: Parameters<typeof gateRateLimit>[1],
  start: boolean,
) {
  const resolved = await resolveJobRoute(jobId, request, set)
  if (!resolved.ok) return resolved.body
  const job = resolved.serverJob
  if (job.cancellation_progress !== undefined) {
    set.status = 404
    return buildError('JOB_NOT_FOUND', 'Analysis is no longer available.', false)
  }
  const gate = await gateRateLimit(request, set, {
    check: () => checkDownloadLimit(capabilityLimitKey(request)),
    deniedMessage: 'Too many video requests. Try again later.',
  })
  if (!gate.proceed) return gate.body
  try {
    return await engineVideoExport(job.engine_job_id, start, requestIdFrom(request))
  } catch (error) {
    set.status = isCoachAIError(error) && error.code === 'JOB_NOT_FOUND' ? 404 : 503
    return buildError('ENGINE_UNAVAILABLE', 'Video export is temporarily unavailable.', true)
  }
}

export default new Elysia()
  .get('/api/download/:jobId', async ({ params, request, set }) => {
    // Downloads are the one headerless consumer (<video>/<a> cannot send
    // x-attribution), so this is the only capability route that honors
    // ?attribution= — every other route is header-only (see jobAccess).
    const queryCaller = { allowQuery: true } as const
    const resolved = await resolveJobRoute(params.jobId, request, set, undefined, queryCaller)
    if (!resolved.ok) {
      return resolved.body
    }
    const serverJob = resolved.serverJob
    if (serverJob.cancellation_progress !== undefined) {
      set.status = 404
      return buildError('JOB_NOT_FOUND', 'Video is unavailable for a cancelled analysis.', false)
    }

    const gate = await gateRateLimit(request, set, {
      check: () => checkDownloadLimit(capabilityLimitKey(request, queryCaller)),
      deniedMessage: 'Too many download requests. Try again later.',
    })
    if (!gate.proceed) {
      set.status = gate.status
      return gate.body
    }

    try {
      const query = new URL(request.url).searchParams
      const view = query.get('view') === 'source' ? 'source' : 'annotated'
      const engineResponse = await getDownloadStream(
        serverJob.engine_job_id,
        requestIdFrom(request),
        request.headers.get('range'),
        request.signal,
        { view, direct: query.get('delivery') === 'direct' },
      )
      const contentType = engineResponse.headers?.get('content-type') ?? 'video/mp4'
      // The stream is gated by an attribution token / service identity. A shared
      // or browser cache must never replay one caller's video to another, so
      // this is explicitly private and uncacheable.
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Content-Disposition':
          view === 'source'
            ? 'inline; filename="coachxyz_original.mp4"'
            : 'inline; filename="coachai_analysis.mp4"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      }
      for (const name of ['accept-ranges', 'content-length', 'content-range']) {
        const value = engineResponse.headers.get(name)
        if (value !== null) headers[name] = value
      }
      const response =
        engineResponse.status === 302
          ? engineResponse
          : new Response(engineResponse.body, { status: engineResponse.status, headers })
      if ((!engineResponse.ok && engineResponse.status !== 302) || request.headers.has('range'))
        return response

      // A range read is normally a player fetching another buffer window.
      await markAnalysisDownloaded(serverJob.server_job_id)
      // Video export is a sensitive action (§29) — audit the verified caller
      // against the owning org.
      const persisted = await getAnalysisByServerJobId(serverJob.server_job_id).catch(() => null)
      auditRoute(
        request,
        persisted?.auth0_id ?? 'unknown',
        'video.exported',
        'analysis',
        serverJob.server_job_id,
        null,
        resolveJobCaller(request, queryCaller),
      )
      return response
    } catch (error) {
      if (isCoachAIError(error)) {
        if (error.code === 'JOB_NOT_FOUND') {
          set.status = 404
          return buildError('JOB_NOT_FOUND', 'Analysis not complete or video not available.', false)
        }
        if (error.code === 'VIDEO_EXPIRED') {
          set.status = 404
          return buildError(
            'VIDEO_EXPIRED',
            'This video is no longer available. The server may have restarted. Please upload your video again.',
            false,
          )
        }
        if (error.code === 'ENGINE_UNAVAILABLE') {
          set.status = 503
          return buildError(
            'ENGINE_UNAVAILABLE',
            'Analysis engine is temporarily unavailable.',
            true,
          )
        }
      }

      const routeError = error as { code?: string; message?: string }
      console.error(
        JSON.stringify({
          type: 'download_error',
          code: routeError?.code ?? 'UNKNOWN',
          message: routeError?.message ?? 'unknown',
          timestamp: new Date().toISOString(),
        }),
      )
      set.status = 503
      return buildError('ENGINE_UNAVAILABLE', 'Could not download video. Please try again.', true)
    }
  })
  .get('/api/download/:jobId/export', ({ params, request, set }) =>
    exportForJob(params.jobId, request, set, false),
  )
  .post('/api/download/:jobId/export', ({ params, request, set }) =>
    exportForJob(params.jobId, request, set, true),
  )
