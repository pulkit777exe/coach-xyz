// ── Worker lifecycle ─────────────────────────────────────────────────────────
// The durable queue is Postgres (`server_jobs`, SKIP-LOCKED claims). No Redis
// queue broker: boot starts a bounded drain loop, sweeps and signal handlers via
// ONE explicit bootWorkers() call from index.ts. Enqueue must work before
// boot, so the drain timer only starts during boot while stores are usable.
//
// The job adapters (retry mapping, processors, sweeps, shutdown helpers) are
// dependency-injected and live in ./workerJobs so tests can run them without
// live infra. They are re-exported here to keep the single import surface used
// by routes and tests.
import { randomUUID } from 'crypto'

import { DEFAULT_MODEL } from '../types'
import {
  generateAiReport,
  initAiReportJob,
  persistAiReportRecord,
  updateAiReportJob,
} from './aiReportData'
import { reserveAnalysisAdmission } from './analysisPolicy'
import {
  findAnalysisByIdempotencyKey,
  idempotencyScope,
  persistAnalysisStart,
  persistAnalysisStatus,
} from './analyses'
import {
  analyzeVideo,
  cancelEngineAnalysis,
  deleteEngineAnalysis,
  getEngineJobStatus,
  markEngineJobFailed,
} from './engine'
import {
  historyStoreEnabled,
  isUniqueViolation,
  shutdownHistoryStore,
  withTransaction,
} from './historyStore'
import { getJob } from './jobs'
import { logEvent } from './log'
import { notifyAnalysisOutcome } from './notificationsEvents'
import {
  JOB_PRIORITY,
  SHUTDOWN_TIMEOUT_MS,
  STUCK_TIMEOUT_MS,
  classifyProcessorError,
  createIdempotentBoot,
  getAnalysisWorkerConcurrency,
  getReportWorkerConcurrency,
  handleAnalysisFailure,
  handleReportFailure,
  pruneOldAnalyses,
  pruneOldVideoConversations,
  pruneOldAnalysisRequestMeta,
  pruneOldVideos,
  pruneOldAiReportJobs,
  runAiReportProcessor,
  runAnalysisProcessor,
  startSweeps,
  UnrecoverableError,
} from './workerJobs'
import {
  claimDueJobs,
  completeJob,
  renewJobClaim,
  confirmEngineCancellation,
  enqueueDurableJob,
  failJob,
  failStuckJobs,
  pruneTerminalJobs,
  queueCounts,
  reclaimStuckJobs,
  retryDelayMs,
  takePendingCancellations,
} from './serverJobsStore'
import { isDbBackingOff } from './historyStore'
import { envInt } from './env'
import { AUDIT_RETENTION_DAYS, pruneAuditLogs } from './audit'
import { pruneExpiredShareTokens } from './shareTokens'
import { pruneNotifications } from './notificationsStore'
import { pruneOrgInvites } from './invites'
import { reconcileExhaustedClaim, requeueExhaustedClaim } from './stuckRecovery'
import type { AiReportPayload, AnalysisPayload } from './workerJobs'

export * from './workerJobs'

const ANALYSIS_POLL_MS = envInt('ANALYSIS_QUEUE_POLL_MS', 1000, 200, 60_000)
const ANALYSIS_DRAIN_BATCH = envInt('ANALYSIS_DRAIN_BATCH', 4, 1, 100)
const REPORT_DRAIN_BATCH = envInt('REPORT_DRAIN_BATCH', 2, 1, 100)
const TERMINAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

let drainTimer: ReturnType<typeof setInterval> | null = null
let shuttingDown = false
let analysisInFlight = 0
let reportInFlight = 0
let cancellationInFlight = 0
let isDraining = false
let nextCancellationSweepAt = 0
let lastQueuePollAt = 0

export const hasRecentQueuePoll = (): boolean =>
  lastQueuePollAt > 0 && Date.now() - lastQueuePollAt < Math.max(15_000, ANALYSIS_POLL_MS * 5)

// ── Enqueue paths ────────────────────────────────────────────────────────────

/**
 * Store the analysis registry entry and queue job in one transaction.
 * Idempotent per (caller, `record.idempotencyKey`): a retry returns the first
 * job instead of creating a second one.
 */
export async function enqueueAnalysis(
  job: AnalysisPayload,
  record: Parameters<typeof persistAnalysisStart>[0],
  orgAuth0Id?: string | null,
): Promise<{ serverJobId: string; duplicate: boolean }> {
  if (!historyStoreEnabled()) throw new Error('QUEUE_UNAVAILABLE')
  const scope = idempotencyScope(record)
  try {
    return await withTransaction(async (tx) => {
      if (record.idempotencyKey) {
        const existing = await findAnalysisByIdempotencyKey(record.idempotencyKey, scope, tx)
        if (existing) return { serverJobId: existing, duplicate: true }
      }
      if (orgAuth0Id) {
        const reserved = await reserveAnalysisAdmission(
          tx,
          orgAuth0Id,
          record.serverJobId,
          record.reanalyzedFromJobId ?? null,
        )
        if (!reserved) return { serverJobId: record.serverJobId, duplicate: true }
      }
      const serverJobId = await persistAnalysisStart(record, tx)
      if (serverJobId !== record.serverJobId) {
        return { serverJobId, duplicate: true }
      }
      await enqueueDurableJob(
        'analysis',
        serverJobId,
        { ...job, server_job_id: serverJobId },
        { priority: job.priority ?? JOB_PRIORITY, maxAttempts: 3 },
        tx,
      )
      return { serverJobId, duplicate: false }
    })
  } catch (error) {
    // Two retries raced past the pre-check: the unique index picked one, and
    // the loser returns the winner's job instead of surfacing a 500.
    if (record.idempotencyKey && isUniqueViolation(error)) {
      const existing = await findAnalysisByIdempotencyKey(record.idempotencyKey, scope)
      if (existing) return { serverJobId: existing, duplicate: true }
    }
    throw error
  }
}

/** Create a queued report job record and enqueue the durable job. */
export const enqueueAiReport = async (
  payload: Omit<AiReportPayload, 'report_job_id'>,
): Promise<string | null> => {
  const reportJobId = randomUUID()
  try {
    if (!historyStoreEnabled()) return null
    await withTransaction(async (tx) => {
      await initAiReportJob({ report_job_id: reportJobId, auth0_id: payload.auth0_id }, tx)
      await enqueueDurableJob(
        'ai_report',
        reportJobId,
        { ...payload, report_job_id: reportJobId },
        { maxAttempts: 3 },
        tx,
      )
    })
    return reportJobId
  } catch (error) {
    if (error instanceof Error && error.message === 'QUEUE_UNAVAILABLE') return null
    throw error
  }
}

// ── Job processing ───────────────────────────────────────────────────────────

type ClaimedAnalysis = {
  key: string
  payload: AnalysisPayload
  attempts: number
  max_attempts: number
}
type ClaimedReport = {
  key: string
  payload: AiReportPayload
  attempts: number
  max_attempts: number
}

const notifyFailure = async (
  payload: AnalysisPayload,
  reason: string,
  attempts = 3,
  maxAttempts = 3,
) => {
  await handleAnalysisFailure(
    { jobId: payload.server_job_id, failedReason: reason },
    async () => ({
      attemptsMade: attempts,
      opts: { attempts: maxAttempts },
      data: payload,
    }),
    { markEngineJobFailed, getJob, persistAnalysisStatus },
    DEFAULT_MODEL,
  )
  const analysis = await getJob(payload.server_job_id)
  if (analysis?.cancellation_progress === undefined) {
    await notifyAnalysisOutcome(payload.server_job_id, payload.engine_job_id, 'failed')
  }
}

async function withClaimHeartbeat(
  kind: 'analysis' | 'ai_report',
  job: { key: string; attempts: number },
  processJob: () => Promise<void>,
): Promise<void> {
  let pending = false
  const timer = setInterval(() => {
    if (pending || shuttingDown) return
    pending = true
    void renewJobClaim(kind, job.key, job.attempts).finally(() => {
      pending = false
    })
  }, STUCK_TIMEOUT_MS / 3)
  timer.unref()
  try {
    await processJob()
  } finally {
    clearInterval(timer)
  }
}

async function processAnalysisJob(job: ClaimedAnalysis): Promise<void> {
  const payload = job.payload
  try {
    await runAnalysisProcessor(
      payload,
      async () => {
        const analysis = await getJob(payload.server_job_id)
        return analysis?.cancellation_progress !== undefined ? 'cancelled' : 'processing'
      },
      {
        analyzeVideo,
        getEngineJobStatus,
        getJob,
        persistAnalysisStatus: (record, required) =>
          persistAnalysisStatus(record, required, job.attempts),
      },
      DEFAULT_MODEL,
    )
    if (!(await completeJob('analysis', job.key, job.attempts))) return
    await notifyAnalysisOutcome(payload.server_job_id, payload.engine_job_id, 'completed')
  } catch (error) {
    const mapped = classifyProcessorError(error)
    const permanent = error instanceof UnrecoverableError || !mapped.retryable
    const status = await failJob('analysis', job.key, {
      message: `${mapped.code}: ${mapped.message}`,
      permanent,
      attempt: job.attempts,
    })
    if (status === 'failed') {
      // Preserve the UnrecoverableError marker for permanent failures so the
      // handler persists terminal status on attempt 1 (D6) and keeps the
      // retryable=false/code semantics.
      const reason = permanent
        ? `UnrecoverableError: ${mapped.code}: ${mapped.message}`
        : `${mapped.code}: ${mapped.message}`
      await notifyFailure(payload, reason, job.attempts, job.max_attempts)
      logEvent('error', 'analysis_job_failed', {
        engine_job_id: payload.engine_job_id,
        code: mapped.code,
        message: mapped.message,
        server_job_id: payload.server_job_id,
      })
    } else if (status === 'queued') {
      logEvent('warn', 'analysis_job_retry_scheduled', {
        engine_job_id: payload.engine_job_id,
        attempt: job.attempts,
        max_attempts: job.max_attempts,
        retry_in_ms: retryDelayMs(job.attempts + 1),
      })
    }
  }
}

async function processReportJob(job: ClaimedReport): Promise<void> {
  const payload = job.payload
  try {
    await runAiReportProcessor(payload, async () => 'processing', {
      generateAiReport,
      updateAiReportJob,
      persistAiReportRecord,
    })
    await completeJob('ai_report', job.key, job.attempts)
  } catch (error) {
    const mapped = classifyProcessorError(error, 'Unknown AI report error.')
    const permanent = error instanceof UnrecoverableError || !mapped.retryable
    const status = await failJob('ai_report', job.key, {
      message: `${mapped.code}: ${mapped.message}`,
      permanent,
      attempt: job.attempts,
    })
    if (status === 'failed') {
      await handleReportFailure(
        { jobId: job.key, failedReason: `${mapped.code}: ${mapped.message}` },
        async () => ({
          attemptsMade: job.attempts,
          opts: { attempts: job.max_attempts },
          data: { report_job_id: payload.report_job_id },
        }),
        { updateAiReportJob },
      )
      logEvent('error', 'ai_report_job_failed', {
        report_job_id: payload.report_job_id,
        code: mapped.code,
      })
    }
  }
}

export async function deliverAnalysisCancellation(
  key: string,
  engineJobId: string,
  removeArtifacts = false,
): Promise<void> {
  cancellationInFlight += 1
  try {
    try {
      await cancelEngineAnalysis(engineJobId, key)
      if (removeArtifacts) await deleteEngineAnalysis(engineJobId, key)
      await confirmEngineCancellation(key, removeArtifacts)
    } catch (error) {
      logEvent('warn', 'analysis_cancellation_pending', {
        server_job_id: key,
        error: error instanceof Error ? error.message : 'Engine cancellation failed',
      })
    }
  } finally {
    cancellationInFlight = Math.max(0, cancellationInFlight - 1)
  }
}

async function drain(): Promise<void> {
  if (shuttingDown || isDbBackingOff() || isDraining) return
  isDraining = true
  try {
    if (Date.now() >= nextCancellationSweepAt) {
      nextCancellationSweepAt = Date.now() + 15_000
      const pending = await takePendingCancellations()
      for (const { key, engine_job_id, remove_artifacts } of pending) {
        void deliverAnalysisCancellation(key, engine_job_id, remove_artifacts)
      }
    }
    await drainAvailableJobs()
    lastQueuePollAt = Date.now()
  } finally {
    isDraining = false
  }
}

async function drainAvailableJobs(): Promise<void> {
  const analysisCapacity = Math.max(0, getAnalysisWorkerConcurrency() - analysisInFlight)
  const reportCapacity = Math.max(0, getReportWorkerConcurrency() - reportInFlight)
  const analysisBatch = Math.max(0, Math.min(ANALYSIS_DRAIN_BATCH, analysisCapacity))
  const reportBatch = Math.max(0, Math.min(REPORT_DRAIN_BATCH, reportCapacity))
  if (analysisBatch === 0 && reportBatch === 0) return

  const [claimedAnalysis, claimedReports] = await Promise.all([
    analysisBatch > 0
      ? claimDueJobs<AnalysisPayload>('analysis', analysisBatch)
      : Promise.resolve([] as Awaited<ReturnType<typeof claimDueJobs<AnalysisPayload>>>),
    reportBatch > 0
      ? claimDueJobs<AiReportPayload>('ai_report', reportBatch)
      : Promise.resolve([] as Awaited<ReturnType<typeof claimDueJobs<AiReportPayload>>>),
  ])
  if (claimedAnalysis.length === 0 && claimedReports.length === 0) return

  analysisInFlight += claimedAnalysis.length
  reportInFlight += claimedReports.length
  for (const job of claimedAnalysis) {
    void withClaimHeartbeat('analysis', job, () =>
      processAnalysisJob({
        key: job.key,
        payload: job.payload,
        attempts: job.attempts,
        max_attempts: job.max_attempts,
      }),
    ).finally(() => {
      analysisInFlight = Math.max(0, analysisInFlight - 1)
    })
  }
  for (const job of claimedReports) {
    void withClaimHeartbeat('ai_report', job, () =>
      processReportJob({
        key: job.key,
        payload: job.payload,
        attempts: job.attempts,
        max_attempts: job.max_attempts,
      }),
    ).finally(() => {
      reportInFlight = Math.max(0, reportInFlight - 1)
    })
  }
}

function startDrainTimer(): void {
  if (drainTimer) return
  drainTimer = setInterval(() => {
    void drain().catch((err) => {
      logEvent('error', 'queue_drain_error', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }, ANALYSIS_POLL_MS)
  drainTimer.unref()
}

// ── Boot / shutdown ──────────────────────────────────────────────────────────

let sweeps: { stop: () => void } | null = null

type InFlightSnapshot = {
  analysis: number
  report: number
  cancellations: number
  draining: boolean
}

export const waitUntilIdle = async (
  getCounts: () => InFlightSnapshot,
  timeoutMs: number,
  pollMs = 50,
): Promise<boolean> => {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (true) {
    const { analysis, report, cancellations, draining } = getCounts()
    if (analysis === 0 && report === 0 && cancellations === 0 && !draining) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

const runStuckRecovery = async () => {
  if (isDbBackingOff()) return
  let reclaimed = 0
  for (const kind of ['analysis', 'ai_report'] as const) {
    reclaimed += (await reclaimStuckJobs(kind, STUCK_TIMEOUT_MS)).length
  }
  for (const job of await failStuckJobs('analysis', STUCK_TIMEOUT_MS)) {
    // A Free instance can spin down mid-job while the paid engine keeps
    // running. If the engine already completed this job, persist the result
    // instead of marking it failed; if the engine cannot be reached, leave
    // the claim recoverable for the next drain.
    const outcome = await reconcileExhaustedClaim(job, {
      getEngineJobStatus: (engineJobId) => getEngineJobStatus(engineJobId),
      getJob,
      persistAnalysisStatus,
      requeueClaim: requeueExhaustedClaim,
    })
    if (outcome === 'completed' || outcome === 'deferred') {
      if (outcome === 'completed') {
        await completeJob('analysis', job.key, job.attempts)
        // The engine is already finished, so nothing else will notify the user.
        await notifyAnalysisOutcome(
          (job.payload as unknown as AnalysisPayload).server_job_id,
          (job.payload as unknown as AnalysisPayload).engine_job_id,
          'completed',
        )
      }
      reclaimed += 1
      continue
    }
    const payload = job.payload as unknown as AnalysisPayload
    await notifyFailure(
      payload,
      'Job exceeded the 13 minute timeout.',
      job.attempts,
      job.max_attempts,
    )
    reclaimed += 1
  }
  for (const job of await failStuckJobs('ai_report', STUCK_TIMEOUT_MS)) {
    await handleReportFailure(
      { jobId: job.key, failedReason: 'AI report exceeded the 13 minute timeout.' },
      async () => ({
        attemptsMade: job.attempts,
        opts: { attempts: job.max_attempts },
        data: { report_job_id: (job.payload as { report_job_id?: string }).report_job_id },
      }),
      { updateAiReportJob },
    )
    reclaimed += 1
  }
  if (reclaimed > 0) {
    logEvent('info', 'stuck_jobs_reclaimed', { count: reclaimed })
  }
  await pruneTerminalJobs(TERMINAL_RETENTION_MS)
}

function registerSignalHandlers(): void {
  const handle = (signal: string) => {
    void shutdownWorkers(signal)
  }
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => handle(signal))
  }
}

export type BootRuntimeSteps = {
  recoverStuck: () => Promise<void>
  startDrain: () => void
  startSweeps: () => { stop: () => void }
  registerSignals: () => void
  drain: () => Promise<void>
}

/**
 * Boot sequence, exported for its ordering test. Recovery runs BEFORE the
 * first drain: a Free instance can spin down mid-job, leaving `server_jobs`
 * rows claimed by a dead process, and the drain cannot see them until the
 * stuck sweep requeues them.
 */
export async function bootWorkerRuntime(steps: BootRuntimeSteps): Promise<void> {
  // Recovery is best-effort at boot: it must never prevent the drain timer,
  // sweeps or signal handlers from starting. The 30s stuck sweep re-runs the
  // same recovery once the instance is up, so a failed attempt only defers it.
  try {
    await steps.recoverStuck()
  } catch (error) {
    logEvent('error', 'worker_boot_recovery_failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  steps.startDrain()
  sweeps = steps.startSweeps()
  steps.registerSignals()
  void steps.drain().catch((error) => {
    logEvent('error', 'queue_drain_error', {
      error: error instanceof Error ? error.message : String(error),
    })
  })
}

const doBootReal = async () => {
  await bootWorkerRuntime({
    recoverStuck: runStuckRecovery,
    startDrain: startDrainTimer,
    startSweeps: () =>
      startSweeps(
        () => {
          void runStuckRecovery()
        },
        () => {
          if (isDbBackingOff()) return
          void pruneOldAnalyses()
          void pruneOldVideoConversations()
          void pruneOldAnalysisRequestMeta()
          void pruneOldVideos()
          void pruneOldAiReportJobs()
          void pruneExpiredShareTokens()
            .then((pruned) => {
              if (pruned > 0) logEvent('info', 'share_tokens_pruned', { rows: pruned })
            })
            .catch((err) => {
              logEvent('error', 'share_tokens_prune_error', {
                error: err instanceof Error ? err.message : String(err),
              })
            })
          void pruneNotifications()
            .then((pruned) => {
              if (pruned > 0) logEvent('info', 'notifications_pruned', { rows: pruned })
            })
            .catch((err) => {
              logEvent('error', 'notifications_prune_error', {
                error: err instanceof Error ? err.message : String(err),
              })
            })
          void pruneOrgInvites()
            .then((pruned) => {
              if (pruned > 0) logEvent('info', 'org_invites_pruned', { rows: pruned })
            })
            .catch((err) => {
              logEvent('error', 'org_invites_prune_error', {
                error: err instanceof Error ? err.message : String(err),
              })
            })
          if (process.env.AUDIT_PRUNE_ENABLED === 'true') {
            void pruneAuditLogs(AUDIT_RETENTION_DAYS)
              .then((pruned) => {
                if (pruned > 0)
                  logEvent('info', 'audit_retention_pruned', {
                    rows: pruned,
                    retention_days: AUDIT_RETENTION_DAYS,
                  })
              })
              .catch((err) => {
                logEvent('error', 'audit_retention_prune_error', {
                  error: err instanceof Error ? err.message : String(err),
                })
              })
          }
        },
      ),
    registerSignals: registerSignalHandlers,
    // Drain immediately so work enqueued before boot does not wait for the first tick.
    drain,
  })
}

export const bootWorkers = createIdempotentBoot(async () => {
  try {
    await doBootReal()
  } catch (err) {
    logEvent('error', 'worker_boot_error', {
      error: err instanceof Error ? err.message : 'unknown',
    })
  }
})

export async function shutdownWorkers(signal: string): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  logEvent('info', 'shutdown_start', {
    signal,
    analysis_in_flight: analysisInFlight,
    report_in_flight: reportInFlight,
    cancellations_in_flight: cancellationInFlight,
    timestamp: new Date().toISOString(),
  })

  const forceExit = setTimeout(() => {
    logEvent('error', 'shutdown_timeout', {
      signal,
      analysis_in_flight: analysisInFlight,
      report_in_flight: reportInFlight,
      cancellations_in_flight: cancellationInFlight,
    })
    process.exit(1)
  }, SHUTDOWN_TIMEOUT_MS)
  forceExit.unref()

  try {
    if (drainTimer) {
      clearInterval(drainTimer)
      drainTimer = null
    }
    sweeps?.stop()
    const drained = await waitUntilIdle(
      () => ({
        analysis: analysisInFlight,
        report: reportInFlight,
        cancellations: cancellationInFlight,
        draining: isDraining,
      }),
      Math.max(0, SHUTDOWN_TIMEOUT_MS - 1000),
    )
    if (!drained) {
      logEvent('warn', 'shutdown_drain_incomplete', {
        signal,
        analysis_in_flight: analysisInFlight,
        report_in_flight: reportInFlight,
        cancellations_in_flight: cancellationInFlight,
      })
    }
    await shutdownHistoryStore()
    logEvent('info', 'shutdown_complete', { signal, timestamp: new Date().toISOString() })
  } catch (err) {
    logEvent('error', 'shutdown_error', {
      error: err instanceof Error ? err.message : 'unknown',
    })
  }
  process.exit(0)
}

export async function getAnalysisQueueStats(): Promise<{ waiting: number; failed: number }> {
  return queueCounts('analysis')
}
