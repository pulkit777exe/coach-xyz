// ── Exhausted-claim reconciliation ──────────────────────────────────────────
// A Free web service can spin down mid-job, killing the process that owned a
// `server_jobs` claim while the paid engine keeps working. The stuck sweep
// eventually sees exhausted `processing` rows. Before marking one failed, ask
// the engine whether it actually finished: if so, persist the completed result
// instead of losing it; if the engine is unreachable, leave the row recoverable.

import { DEFAULT_MODEL } from '../types'
import { type EngineStatusResult } from './engine'
import { persistAnalysisStatus } from './analyses'
import { getJob } from './jobs'
import { logEvent } from './log'
import { withHistoryStore } from './historyStore'
import { completeJob } from './serverJobsStore'
import type { DurableJob } from './serverJobsStore'
import type { AnalysisPayload } from './workerJobs'

export type ExhaustedClaimOutcome = 'completed' | 'failed' | 'deferred'

export type ExhaustedClaimDeps = {
  getEngineJobStatus: (engineJobId: string) => Promise<EngineStatusResult>
  getJob: typeof getJob
  persistAnalysisStatus: typeof persistAnalysisStatus
  requeueClaim: (job: DurableJob) => Promise<void>
}

/**
 * Reconcile one exhausted `processing` analysis claim.
 *
 * - engine `found` + complete without error → persist the completed status and
 *   complete the queue row (no duplicate engine work, no lost result).
 * - engine `found` + still active or failed → allow the normal failure path.
 * - engine unreachable (`transient_error`, throw, or `not_found` while offline)
 *   → requeue the claim so the next drain tries again instead of failing it.
 */
export async function reconcileExhaustedClaim(
  job: DurableJob<Record<string, unknown>>,
  deps: ExhaustedClaimDeps,
): Promise<ExhaustedClaimOutcome> {
  const payload = job.payload as unknown as AnalysisPayload
  let status: EngineStatusResult
  try {
    status = await deps.getEngineJobStatus(payload.engine_job_id)
  } catch (error) {
    logEvent('warn', 'stuck_recovery_engine_unreachable', {
      server_job_id: job.key,
      engine_job_id: payload.engine_job_id,
      error: error instanceof Error ? error.message : 'unknown',
    })
    await deps.requeueClaim(job)
    return 'deferred'
  }

  if (status.status === 'transient_error') {
    await deps.requeueClaim(job)
    return 'deferred'
  }

  if (status.status === 'found' && status.data.complete && !status.data.error) {
    const engineStatus = status.data
    const serverJob = await deps.getJob(job.key)
    await deps.persistAnalysisStatus(
      {
        serverJobId: job.key,
        engineJobId: payload.engine_job_id,
        sessionToken: payload.session_token,
        playerIndex: payload.player_index,
        model: serverJob?.model ?? DEFAULT_MODEL,
        status: {
          stage: engineStatus.stage ?? 6,
          stage_name: engineStatus.stage_name ?? 'Complete',
          progress: engineStatus.progress ?? 100,
          complete: true,
          video_ready: engineStatus.video_ready ?? false,
          summary: engineStatus.summary ?? null,
          error: null,
          error_code: null,
          retryable: false,
        },
      },
      true,
    )
    logEvent('info', 'stuck_recovery_recovered_completed_engine_job', {
      server_job_id: job.key,
      engine_job_id: payload.engine_job_id,
    })
    return 'completed'
  }

  return 'failed'
}

/** Put an exhausted claim back in the queue for a later drain attempt. */
export const requeueExhaustedClaim = async (job: DurableJob): Promise<boolean> => {
  const rows = await withHistoryStore(
    (db) =>
      db<{ key: string }[]>`
      update server_jobs
      set status = 'queued',
          next_attempt_at = now(),
          max_attempts = greatest(max_attempts, ${job.attempts + 1}),
          lease_token = null,
          lease_expires_at = null,
          updated_at = now()
      where kind = 'analysis' and key = ${job.key} and status = 'processing'
        and attempts = ${job.attempts}
        and lease_token is not distinct from ${job.lease_token ?? null}::text
      returning key;
    `,
  )
  return Boolean(rows?.[0])
}

export const failExhaustedClaim = async (job: DurableJob, reason: string): Promise<boolean> => {
  const rows = await withHistoryStore(
    (db) =>
      db<{ key: string }[]>`
      update server_jobs
      set status = 'failed',
          finished_at = now(),
          lease_token = null,
          lease_expires_at = null,
          last_error = ${reason.slice(0, 2000)},
          updated_at = now()
      where kind = 'analysis' and key = ${job.key} and status = 'processing'
        and attempts = ${job.attempts}
        and lease_token is not distinct from ${job.lease_token ?? null}::text
      returning key;
    `,
  )
  return Boolean(rows?.[0])
}

export type ExhaustedRecoveryDeps = {
  getEngineJobStatus: (engineJobId: string) => Promise<EngineStatusResult>
  getJob: typeof getJob
  persistAnalysisStatus: typeof persistAnalysisStatus
  requeueClaim?: (job: DurableJob) => Promise<boolean>
  completeClaim?: (job: DurableJob) => Promise<boolean>
  failClaim?: (job: DurableJob, reason: string) => Promise<boolean>
  notify?: (
    job: DurableJob<Record<string, unknown>>,
    outcome: 'completed' | 'failed',
  ) => Promise<void>
}

export async function recoverExhaustedAnalysisClaim(
  job: DurableJob<Record<string, unknown>>,
  deps: ExhaustedRecoveryDeps,
): Promise<ExhaustedClaimOutcome> {
  const payload = job.payload as unknown as AnalysisPayload
  const requeue = deps.requeueClaim ?? ((j: DurableJob) => requeueExhaustedClaim(j))
  const complete =
    deps.completeClaim ??
    ((j: DurableJob) => completeJob('analysis', j.key, j.attempts, j.lease_token))
  const fail = deps.failClaim ?? ((j: DurableJob, reason: string) => failExhaustedClaim(j, reason))
  let status: EngineStatusResult
  try {
    status = await deps.getEngineJobStatus(payload.engine_job_id)
  } catch (error) {
    logEvent('warn', 'stuck_recovery_engine_unreachable', {
      server_job_id: job.key,
      engine_job_id: payload.engine_job_id,
      error: error instanceof Error ? error.message : 'unknown',
    })
    await requeue(job)
    return 'deferred'
  }

  if (status.status === 'transient_error') {
    await requeue(job)
    return 'deferred'
  }

  if (status.status === 'found' && status.data.complete && !status.data.error) {
    const engineStatus = status.data
    const serverJob = await deps.getJob(job.key)
    await deps.persistAnalysisStatus(
      {
        serverJobId: job.key,
        engineJobId: payload.engine_job_id,
        sessionToken: payload.session_token,
        playerIndex: payload.player_index,
        model: serverJob?.model ?? DEFAULT_MODEL,
        status: {
          stage: engineStatus.stage ?? 6,
          stage_name: engineStatus.stage_name ?? 'Complete',
          progress: engineStatus.progress ?? 100,
          complete: true,
          video_ready: engineStatus.video_ready ?? false,
          summary: engineStatus.summary ?? null,
          error: null,
          error_code: null,
          retryable: false,
        },
      },
      true,
    )
    const changed = await complete(job)
    if (changed) {
      await deps.notify?.(job, 'completed')
      logEvent('info', 'stuck_recovery_recovered_completed_engine_job', {
        server_job_id: job.key,
        engine_job_id: payload.engine_job_id,
      })
    }
    return 'completed'
  }

  const changed = await fail(job, 'Job exceeded the 13 minute timeout.')
  if (changed) {
    await deps.notify?.(job, 'failed')
  }
  return 'failed'
}
