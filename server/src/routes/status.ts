import { Elysia } from 'elysia'

import { buildError } from '../lib/errors'
import { cancelAnalysis, getAnalysisByServerJobId } from '../lib/analyses'
import { getJob } from '../lib/jobs'
import { deliverAnalysisCancellation } from '../lib/workerLifecycle'
import { resolveJobStatus } from '../lib/jobStatus'
import { capabilityLimitKey } from '../lib/capability'
import { checkLimit, getIP } from '../lib/ratelimit'
import { envInt } from '../lib/env'

/** Status polls can fan out to the engine and database. Bound verified accounts
 *  independently so athletes on academy Wi-Fi do not share one polling budget.
 *  Unverified guests retain the per-IP bucket. */
const JOB_STATUS_LIMIT = envInt('JOB_STATUS_RATE_LIMIT', 120, 1, 100000)

export const checkJobStatusRateLimit = async (request: Request): Promise<boolean> => {
  const { allowed } = await checkLimit({
    key: `rl:jobstatus:${capabilityLimitKey(request)}`,
    limit: JOB_STATUS_LIMIT,
    windowSec: 60,
  })
  return allowed
}

export default new Elysia()
  .get('/api/job-status/:jobId', async ({ params, request, set }) => {
    if (!(await checkJobStatusRateLimit(request))) {
      set.status = 429
      return buildError('RATE_LIMITED', 'Too many status requests. Slow down and retry.', true)
    }
    const outcome = await resolveJobStatus(params.jobId, request)
    set.status = outcome.status
    return outcome.body
  })

  // Anonymous jobs already use an unguessable bearer job id for status/download.
  // Only ownerless persisted jobs can be cancelled through this capability route.
  .post('/api/job-status/:jobId/cancel', async ({ params, request, set }) => {
    const { allowed } = await checkLimit({
      key: `rl:jobcancel:${getIP(request)}`,
      limit: 20,
      windowSec: 60,
    })
    if (!allowed) {
      set.status = 429
      return buildError(
        'RATE_LIMITED',
        'Too many cancellation requests. Slow down and retry.',
        true,
      )
    }
    const [job, analysis] = await Promise.all([
      getJob(params.jobId),
      getAnalysisByServerJobId(params.jobId),
    ])
    if (
      !analysis ||
      analysis.auth0_id ||
      analysis.requested_by ||
      analysis.student_id ||
      job?.owner_ids?.length
    ) {
      set.status = 404
      return buildError('NOT_FOUND', 'Analysis not found.', false)
    }
    if (analysis.error_code === 'ANALYSIS_CANCELLED') return { cancelled: true }
    const engineId = await cancelAnalysis(null, params.jobId)
    if (!engineId) {
      set.status = 409
      return buildError('INVALID_REQUEST', 'This analysis has already finished.', false)
    }
    void deliverAnalysisCancellation(params.jobId, engineId)
    return { cancelled: true }
  })
