// ── Job-kind adapters ────────────────────────────────────────────────────────
// Dependency-injected, side-effect-free on import: no Postgres, no worker
// timers. `workerLifecycle.ts` wires these to the durable Postgres queue;
// tests exercise them with in-memory fakes.
import { DEFAULT_MODEL } from '../types'
import type { CoachAIError } from '../types'
import { isCoachAIError, isQueueRetryable, wrapEngineError } from './errors'
import { logEvent } from './log'
import { envInt } from './env'
import { getEngineJobStatus, markEngineJobFailed, analyzeVideo } from './engine'
import { getJob } from './jobs'
import {
  persistAnalysisStatus,
  pruneAnalysisRequestMeta,
  pruneVideoConversations,
} from './analyses'
import { pruneRetention } from './analysisPolicy'
import { pruneVideos } from './registry'
import { pruneAiReportJobs } from './aiReportData'
import { generateAiReport, persistAiReportRecord, updateAiReportJob } from './aiReportData'

/**
 * Thrown by processors for errors that will never succeed on retry.
 * The durable queue treats it as a permanent failure without consuming an
 * extra attempt.
 */
export class UnrecoverableError extends Error {
  constructor(
    message: string,
    readonly engineCode?: string,
  ) {
    super(message)
    this.name = 'UnrecoverableError'
  }
}

// ── Names + defaults ─────────────────────────────────────────────────────────

// Job priority (higher number = sooner)
export const JOB_PRIORITY = 0

/** Stuck recovery: reclaim a worker claim after 13 minutes without renewal. */
export const STUCK_TIMEOUT_MS = 13 * 60 * 1000
export const STUCK_SWEEP_INTERVAL_MS = 10 * 60 * 1000
export const STUCK_SWEEP_INITIAL_DELAY_MS = 30_000
/** Retention pruning (§30): daily sweep of analyses past RETENTION_DAYS. */
export const RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000
export const RETENTION_SWEEP_INITIAL_DELAY_MS = 60_000

export const SHUTDOWN_TIMEOUT_MS = 10_000

export const getAnalysisWorkerConcurrency = (): number => envInt('WORKER_CONCURRENCY', 1, 1, 16)
export const getReportWorkerConcurrency = (): number =>
  envInt('REPORT_WORKER_CONCURRENCY', 1, 1, 16)

// ── Caller-shaped payloads (preserved verbatim) ──────────────────────────────

export interface AnalysisPayload {
  server_job_id: string
  engine_job_id: string
  source_job_id?: string
  session_token: string | null
  player_index: number | null
  video_key: string | null
  angle?: string | null
  sport?: string | null
  analysis_role?: string | null
  owner_ids?: string[]
  /** Queue priority (higher = sooner). Signed-in flows outrank anonymous. */
  priority?: number
}

export interface AiReportPayload {
  report_job_id: string
  auth0_id: string
  report_type: string
  period_start?: string | null
  period_end?: string | null
  title?: string | null
  student_id?: string | null
  sport?: string | null
  student_name?: string | null
  report_context: Record<string, unknown>
  /** Present when the reports.ai_v2 flag selected the v2 prompt. */
  prompt_version?: 'v2'
}

// ── Retry mapping ────────────────────────────────────────────────────────────

/** Idempotency: skip jobs already in a terminal queue state. */
export function isTerminalJobState(state: string | null | undefined): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled'
}

/**
 * Retry mapping: the engine owns retryability. Non-retryable errors will
 * never succeed on retry, so callers mark them unrecoverable to stop the
 * Postgres drain loop (attempts: 3) from retrying a doomed job.
 */
export function classifyProcessorError(
  error: unknown,
  fallbackMessage = 'Unknown engine error.',
): { retryable: boolean; code: string; message: string; error: CoachAIError } {
  const engineError = isCoachAIError(error)
    ? error
    : wrapEngineError({
        ...(error instanceof UnrecoverableError && error.engineCode
          ? {
              code: error.engineCode,
              retryable: false,
              message: error.message.replace(`${error.engineCode}: `, ''),
            }
          : { message: error instanceof Error ? error.message : fallbackMessage }),
      })
  return {
    retryable: isQueueRetryable(engineError),
    code: engineError.code,
    message: engineError.message,
    error: engineError,
  }
}

/** Extract the `CODE` prefix from an UnrecoverableError `CODE: message`. */
export function extractUnrecoverableCode(failedReason: string | null | undefined): string | null {
  if (!failedReason) return null
  const match = failedReason.match(/^(?:UnrecoverableError:\s*)?([A-Z][A-Z_0-9]+):/)
  return match?.[1] ?? null
}

/** Mark the engine job failed when retries are exhausted OR the error is unrecoverable. */
export function shouldMarkAnalysisFailed(input: {
  attemptsMade?: number
  attempts?: number
  failedReason?: string | null
}): { mark: boolean; unrecoverable: boolean } {
  const unrecoverable = (input.failedReason ?? '').includes('UnrecoverableError')
  const exhausted = (input.attemptsMade ?? 0) >= (input.attempts ?? 3)
  return { mark: unrecoverable || exhausted, unrecoverable }
}

// ── Processors ───────────────────────────────────────────────────────────────

export interface AnalysisProcessorDeps {
  analyzeVideo: typeof analyzeVideo
  getEngineJobStatus: typeof getEngineJobStatus
  getJob: typeof getJob
  persistAnalysisStatus: typeof persistAnalysisStatus
  wait?: (ms: number) => Promise<void>
}

/** Analysis job-kind adapter: idempotency → engine call → completion persist. */
export async function runAnalysisProcessor(
  data: AnalysisPayload,
  getState: () => Promise<string | null | undefined>,
  deps: AnalysisProcessorDeps,
  defaultModel: string = DEFAULT_MODEL,
): Promise<{ ok: boolean; skipped?: string }> {
  if (isTerminalJobState(await getState())) {
    return { ok: true, skipped: 'already_terminal' }
  }

  const {
    engine_job_id,
    source_job_id,
    session_token,
    player_index,
    video_key,
    angle,
    sport,
    analysis_role,
  } = data

  try {
    await deps.analyzeVideo(
      {
        engine_job_id,
        source_job_id,
        session_token,
        player_index,
        video_key,
        angle,
        ...(sport ? { sport } : {}),
        ...(analysis_role ? { analysis_role } : {}),
      },
      data.server_job_id,
    )
  } catch (error) {
    const mapped = classifyProcessorError(error)
    if (!mapped.retryable) {
      throw new UnrecoverableError(`${mapped.code}: ${mapped.message}`, mapped.code)
    }
    throw mapped.error
  }

  // The create request returns immediately. The engine owns computation,
  // while this worker keeps its durable claim alive and monitors completion.
  const wait =
    deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let statusResult = await deps.getEngineJobStatus(engine_job_id, data.server_job_id)
  let transientFailures = 0
  let lastProgress = -1
  let lastAdvance = Date.now()
  while (
    statusResult.status === 'transient_error' ||
    (statusResult.status === 'found' && !statusResult.data.complete)
  ) {
    if (isTerminalJobState(await getState())) return { ok: true, skipped: 'already_terminal' }
    transientFailures = statusResult.status === 'transient_error' ? transientFailures + 1 : 0
    if (statusResult.status === 'found' && (statusResult.data.progress ?? 0) !== lastProgress) {
      lastProgress = statusResult.data.progress ?? 0
      lastAdvance = Date.now()
    }
    if (Date.now() - lastAdvance > envInt('ANALYSIS_IDLE_TIMEOUT_MS', 900_000, 60_000, 7_200_000)) {
      throw new Error('Engine analysis has stopped advancing.')
    }
    if (transientFailures >= 5) throw new Error('Engine status is temporarily unavailable.')
    await wait(transientFailures ? Math.min(30_000, 2_000 * 2 ** transientFailures) : 3_000)
    statusResult = await deps.getEngineJobStatus(engine_job_id, data.server_job_id)
  }
  if (statusResult.status !== 'found') throw new Error('Engine result is not available yet.')
  const engineStatus = statusResult.data
  if (engineStatus.error || engineStatus.state === 'failed') {
    const code = engineStatus.error_code ?? 'ANALYSIS_FAILED'
    const message = engineStatus.error ?? 'Engine analysis failed.'
    if (engineStatus.retryable && code !== 'CANCELLED' && code !== 'ANALYSIS_CANCELLED') {
      throw Object.assign(new Error(message), {
        code,
        layer: 'engine',
        retryable: true,
      } satisfies Omit<CoachAIError, 'message'>)
    }
    throw new UnrecoverableError(`${code}: ${message}`, code)
  }

  const serverJob = await deps.getJob(data.server_job_id)
  await deps.persistAnalysisStatus(
    {
      serverJobId: data.server_job_id,
      engineJobId: engine_job_id,
      sessionToken: data.session_token,
      playerIndex: data.player_index,
      model: serverJob?.model ?? defaultModel,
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

  return { ok: true }
}

export interface AiReportProcessorDeps {
  updateAiReportJob: typeof updateAiReportJob
  generateAiReport: typeof generateAiReport
  publishReport: (
    reportJobId: string,
    input: Parameters<typeof persistAiReportRecord>[0],
  ) => Promise<{ id: string }>
}

/** AI-report job-kind adapter: idempotency → engine /report → persist row. */
export async function runAiReportProcessor(
  data: AiReportPayload,
  getState: () => Promise<string | null | undefined>,
  deps: AiReportProcessorDeps,
): Promise<{ ok: boolean; skipped?: string }> {
  if (isTerminalJobState(await getState())) {
    return { ok: true, skipped: 'already_terminal' }
  }

  const {
    report_job_id,
    auth0_id,
    report_type,
    period_start,
    period_end,
    title,
    student_id,
    sport,
    student_name,
    report_context,
    prompt_version,
  } = data

  try {
    await deps.updateAiReportJob(report_job_id, { status: 'running', progress: 10 })
    const { report, raw } = await deps.generateAiReport(
      {
        report_context,
        report_type,
        sport,
        student_name,
        ...(prompt_version ? { prompt_version } : {}),
      },
      report_job_id,
    )
    await deps.publishReport(report_job_id, {
      auth0_id,
      report_type: report_type as Parameters<typeof persistAiReportRecord>[0]['report_type'],
      title: title ?? 'AI Report',
      period_start: period_start ?? null,
      period_end: period_end ?? null,
      student_id: student_id ?? null,
      report,
      raw,
    })
    return { ok: true }
  } catch (error) {
    const mapped = classifyProcessorError(error, 'Unknown AI report error.')

    await deps.updateAiReportJob(report_job_id, {
      status: 'failed',
      error: `${mapped.code}: ${mapped.message}`,
    })

    if (!mapped.retryable) {
      throw new UnrecoverableError(`${mapped.code}: ${mapped.message}`)
    }
    throw mapped.error
  }
}

// ── Terminal-failure handlers ────────────────────────────────────────────────

export interface AnalysisFailureJob {
  attemptsMade?: number
  opts?: { attempts?: number }
  data: AnalysisPayload
}

export interface AnalysisFailureDeps {
  markEngineJobFailed: typeof markEngineJobFailed
  getJob: typeof getJob
  persistAnalysisStatus: typeof persistAnalysisStatus
}

/** Analysis failed-handler adapter: engine fail-mark + Supabase persist.
 * Called only for terminal durable-job failures (exhausted or permanent). */
export async function handleAnalysisFailure(
  event: { jobId: string; failedReason?: string | null },
  lookup: (jobId: string) => Promise<AnalysisFailureJob | null | undefined>,
  deps: AnalysisFailureDeps,
  defaultModel: string = DEFAULT_MODEL,
): Promise<{ handled: boolean; errorCode?: string; retryable?: boolean }> {
  try {
    const bullJob = await lookup(event.jobId)
    if (!bullJob?.data?.engine_job_id) return { handled: false }

    // Terminal by contract (durable job already failed). Always persist so
    // attempt-1 permanent failures don't leave analyses stuck in-flight (D6).
    const unrecoverable = (event.failedReason ?? '').includes('UnrecoverableError')

    let errorCode = 'ANALYSIS_FAILED'
    const retryable = !unrecoverable
    if (unrecoverable && event.failedReason) {
      const code = extractUnrecoverableCode(event.failedReason)
      if (code) {
        errorCode = code
      }
    }

    const failureMessage =
      unrecoverable && event.failedReason
        ? event.failedReason.replace(/^UnrecoverableError:\s*(?:[A-Z][A-Z_0-9]+:\s*)?/, '')
        : 'Analysis failed after retries. Please try again.'

    // Persist failed status to history so it appears even if the client stops polling.
    try {
      const serverJob = await deps.getJob(bullJob.data.server_job_id)
      await deps.persistAnalysisStatus({
        serverJobId: bullJob.data.server_job_id,
        engineJobId: bullJob.data.engine_job_id,
        sessionToken: bullJob.data.session_token,
        playerIndex: bullJob.data.player_index,
        model: serverJob?.model ?? defaultModel,
        status: {
          stage: -1,
          stage_name: 'Failed',
          progress: 0,
          complete: true,
          video_ready: false,
          summary: null,
          error: failureMessage,
          error_code: errorCode,
          retryable,
        },
      })
    } catch (persistErr) {
      logEvent('error', 'failed_persist_history_error', {
        engine_job_id: bullJob.data.engine_job_id,
        error: persistErr instanceof Error ? persistErr.message : 'unknown',
        timestamp: new Date().toISOString(),
      })
    }

    await deps
      .markEngineJobFailed(
        bullJob.data.engine_job_id,
        failureMessage,
        errorCode,
        retryable,
        bullJob.data.server_job_id,
      )
      .catch(() => {
        logEvent('warn', 'engine_failure_cleanup_pending', {
          engine_job_id: bullJob.data.engine_job_id,
        })
      })

    logEvent('error', unrecoverable ? 'job_unrecoverable' : 'job_exhausted', {
      engine_job_id: bullJob.data.engine_job_id,
      attempts: bullJob.attemptsMade,
      error_code: errorCode,
    })
    return { handled: true, errorCode, retryable }
  } catch (err) {
    logEvent('error', 'failed_event_handler_error', {
      jobId: event.jobId,
      error: err instanceof Error ? err.message : 'unknown',
      timestamp: new Date().toISOString(),
    })
    return { handled: false }
  }
}

export interface ReportFailureJob {
  attemptsMade?: number
  opts?: { attempts?: number }
  data: { report_job_id?: string }
}

export interface ReportFailureDeps {
  updateAiReportJob: typeof updateAiReportJob
}

/** Report failed-handler adapter: mark the report job record failed.
 * Called only for terminal durable-job failures (exhausted or permanent). */
export async function handleReportFailure(
  event: { jobId: string; failedReason?: string | null },
  lookup: (jobId: string) => Promise<ReportFailureJob | null | undefined>,
  deps: ReportFailureDeps,
): Promise<{ handled: boolean }> {
  try {
    const bullJob = await lookup(event.jobId)
    const reportJobId = bullJob?.data?.report_job_id
    if (!reportJobId) return { handled: false }

    await deps.updateAiReportJob(reportJobId, {
      status: 'failed',
      error: event.failedReason ?? 'AI report failed after retries.',
    })
    return { handled: true }
  } catch (err) {
    logEvent('error', 'ai_report_failed_event_error', {
      jobId: event.jobId,
      error: err instanceof Error ? err.message : 'unknown',
      timestamp: new Date().toISOString(),
    })
    return { handled: false }
  }
}

// ── Sweeps ───────────────────────────────────────────────────────────────────

/** Retention sweep (§30): prune analyses past RETENTION_DAYS. */
export async function pruneOldAnalyses(
  prune: () => Promise<number> = pruneRetention,
): Promise<number> {
  try {
    const pruned = await prune()
    if (pruned > 0) {
      logEvent('info', 'retention_pruned', { analyses: pruned })
    }
    return pruned
  } catch (err) {
    logEvent('error', 'retention_prune_error', { error: String(err) })
    return 0
  }
}

/** Retention sweep: prune old scan/upload metadata rows. */
export async function pruneOldVideoConversations(
  prune: () => Promise<number> = pruneVideoConversations,
): Promise<number> {
  try {
    const pruned = await prune()
    if (pruned > 0) {
      logEvent('info', 'video_conversations_pruned', { rows: pruned })
    }
    return pruned
  } catch (err) {
    logEvent('error', 'video_conversations_prune_error', { error: String(err) })
    return 0
  }
}

/** Retention sweep: scrub old request metadata from analysis rows. */
export async function pruneOldAnalysisRequestMeta(
  prune: () => Promise<number> = pruneAnalysisRequestMeta,
): Promise<number> {
  try {
    const pruned = await prune()
    if (pruned > 0) {
      logEvent('info', 'analysis_request_meta_pruned', { rows: pruned })
    }
    return pruned
  } catch (err) {
    logEvent('error', 'analysis_request_meta_prune_error', { error: String(err) })
    return 0
  }
}

/** Retention sweep: prune old upload-registry rows. */
export async function pruneOldVideos(prune: () => Promise<number> = pruneVideos): Promise<number> {
  try {
    const pruned = await prune()
    if (pruned > 0) {
      logEvent('info', 'videos_pruned', { rows: pruned })
    }
    return pruned
  } catch (err) {
    logEvent('error', 'videos_prune_error', { error: String(err) })
    return 0
  }
}

/** Retention sweep: prune terminal AI report job rows. */
export async function pruneOldAiReportJobs(
  prune: () => Promise<number> = pruneAiReportJobs,
): Promise<number> {
  try {
    const pruned = await prune()
    if (pruned > 0) {
      logEvent('info', 'ai_report_jobs_pruned', { rows: pruned })
    }
    return pruned
  } catch (err) {
    logEvent('error', 'ai_report_jobs_prune_error', { error: String(err) })
    return 0
  }
}

export interface SweepClocks {
  setIntervalFn?: typeof setInterval
  setTimeoutFn?: typeof setTimeout
  clearIntervalFn?: typeof clearInterval
}

/** Schedule both sweeps (plus their staggered initial runs). Returns a stopper. */
export function startSweeps(
  runStuckRecovery: () => void | Promise<void>,
  runRetentionPrune: () => void | Promise<void>,
  clocks: SweepClocks = {},
): { stop: () => void } {
  const setI = clocks.setIntervalFn ?? setInterval
  const setT = clocks.setTimeoutFn ?? setTimeout
  const clearI = clocks.clearIntervalFn ?? clearInterval

  const stuckRecoveryInterval = setI(() => {
    void runStuckRecovery()
  }, STUCK_SWEEP_INTERVAL_MS)
  stuckRecoveryInterval.unref()
  setT(() => {
    void runStuckRecovery()
  }, STUCK_SWEEP_INITIAL_DELAY_MS)

  const retentionInterval = setI(() => {
    void runRetentionPrune()
  }, RETENTION_SWEEP_INTERVAL_MS)
  retentionInterval.unref()
  setT(() => {
    void runRetentionPrune()
  }, RETENTION_SWEEP_INITIAL_DELAY_MS)

  return {
    stop: () => {
      clearI(stuckRecoveryInterval)
      clearI(retentionInterval)
    },
  }
}

/** Wrap a boot routine so concurrent/repeat calls run it exactly once. */
export function createIdempotentBoot(start: () => Promise<void>): () => Promise<void> {
  let booted = false
  let pending: Promise<void> | null = null
  return () => {
    if (booted) return Promise.resolve()
    if (pending) return pending
    pending = start().then(
      () => {
        booted = true
        pending = null
      },
      (err) => {
        pending = null
        throw err
      },
    )
    return pending
  }
}
