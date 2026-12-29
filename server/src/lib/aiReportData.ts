import { retainRows } from './retention'
// ── AI report data layer ─────────────────────────────────────────────────────
// Orchestrates the lifecycle of a one-click AI report between Postgres
// (report_jobs table for polling + reports row for the persisted content).
// The worker in queue.ts imports persistAiReportRecord; routes import the job
// record helpers and the engine adapter below.

import type { SQL } from 'bun'

import { withTimeout, ENGINE_URL, engineServiceHeaders, isConnectivityError } from './engine'
import { buildReportContent, createReportRecord } from './orgReports'
import type { ReportType } from './orgEnums'
import type { CoachAIError } from '../types'
import { withHistoryStore, withTransaction } from './historyStore'
import { completeJob } from './serverJobsStore'
import { envInt } from './env'

function engineError(code: string, message: string, retryable = true): CoachAIError {
  return { code, message, layer: 'engine', retryable }
}

// ── Job records (Postgres) ───────────────────────────────────────────────────

export type AiReportJobStatus = 'queued' | 'running' | 'done' | 'failed'

export type AiReportJob = {
  report_job_id: string
  auth0_id: string
  status: AiReportJobStatus
  report_id: string | null
  error: string | null
  progress: number
  created_at: number
  updated_at: number
}

type AiReportJobRow = {
  report_job_id: string
  auth0_id: string
  status: string
  report_id: string | null
  error: string | null
  progress: number
  created_at: Date | string
  updated_at: Date | string
}

const asJob = (row: AiReportJobRow): AiReportJob => ({
  report_job_id: row.report_job_id,
  auth0_id: row.auth0_id,
  status: row.status as AiReportJobStatus,
  report_id: row.report_id,
  error: row.error,
  progress: row.progress,
  created_at: new Date(row.created_at).getTime(),
  updated_at: new Date(row.updated_at).getTime(),
})

export async function initAiReportJob(
  input: { report_job_id: string; auth0_id: string },
  tx?: SQL,
): Promise<AiReportJob> {
  const write = (db: SQL) =>
    db<AiReportJobRow[]>`
        insert into ai_report_jobs (report_job_id, auth0_id, status, progress, created_at, updated_at)
        values (${input.report_job_id}, ${input.auth0_id}, 'queued', 0, now(), now())
        on conflict (report_job_id) do update set
          auth0_id = excluded.auth0_id,
          updated_at = now()
        returning report_job_id, auth0_id, status, report_id, error, progress, created_at, updated_at;
    `
  const rows = tx ? await write(tx) : await withHistoryStore(write)
  if (!rows?.[0]) throw new Error('ai_report_jobs store unavailable')
  return asJob(rows[0])
}

export async function updateAiReportJob(
  reportJobId: string,
  patch: Partial<Pick<AiReportJob, 'status' | 'report_id' | 'error' | 'progress'>>,
  tx?: SQL,
): Promise<AiReportJob | null> {
  const write = (db: SQL) =>
    db<AiReportJobRow[]>`
        update ai_report_jobs set
          status = coalesce(${(patch.status as AiReportJobStatus | undefined) ?? null}::text, status),
          progress = coalesce(${patch.progress ?? null}::integer, progress),
          error = case when ${patch.error !== undefined} then ${patch.error ?? null}::text else error end,
          report_id = case when ${patch.report_id !== undefined}
                           then ${patch.report_id ?? null}::uuid else report_id end,
          updated_at = now()
        where report_job_id = ${reportJobId} and status <> 'done'
        returning report_job_id, auth0_id, status, report_id, error, progress, created_at, updated_at;
      `
  const rows = tx ? await write(tx) : await withHistoryStore(write)
  return rows?.[0] ? asJob(rows[0]) : null
}

export async function getAiReportJob(reportJobId: string): Promise<AiReportJob | null> {
  const rows = await withHistoryStore(
    (db) =>
      db<AiReportJobRow[]>`
        select report_job_id, auth0_id, status, report_id, error, progress, created_at, updated_at
        from ai_report_jobs where report_job_id = ${reportJobId} limit 1;
      `,
  )
  return rows?.[0] ? asJob(rows[0]) : null
}

export const aiReportJobRetentionDays = (): number =>
  envInt('AI_REPORT_JOB_RETENTION_DAYS', 30, 1, 3650)

/** Prune terminal AI report job rows (the report itself lives in coach_reports). */
export const pruneAiReportJobs = async (days = aiReportJobRetentionDays()): Promise<number> =>
  retainRows('ai_report_jobs', Math.max(1, Math.floor(days)))

// ── Engine adapter ───────────────────────────────────────────────────────────

export type EngineReportPayload = {
  report_context: Record<string, unknown>
  report_type: string
  sport?: string | null
  student_name?: string | null
  /** Optional prompt generation; omitted preserves the legacy v1 prompt. */
  prompt_version?: 'v2'
}

export type EngineReportResult = {
  report: Record<string, unknown>
  raw: string
}

export const generateAiReport = async (
  payload: EngineReportPayload,
  requestId?: string | null,
): Promise<EngineReportResult> => {
  try {
    const res = await withTimeout(
      `${ENGINE_URL}/report`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...engineServiceHeaders(requestId),
        },
        body: JSON.stringify(payload),
      },
      120_000,
    ) // 2 min — long prompt, single Gemini round-trip

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      throw engineError(
        typeof body.code === 'string'
          ? body.code
          : res.status === 429
            ? 'GEMINI_QUOTA_EXCEEDED'
            : 'UNKNOWN',
        typeof body.message === 'string' ? body.message : 'AI report generation failed.',
        res.status >= 500,
      )
    }

    return (await res.json()) as EngineReportResult
  } catch (error) {
    if (isConnectivityError(error)) {
      throw engineError('ENGINE_UNAVAILABLE', 'AI engine is temporarily unavailable.')
    }
    throw error
  }
}

// ── Persistence ──────────────────────────────────────────────────────────────

export type PersistAiReportInput = {
  auth0_id: string
  report_type: ReportType
  title: string
  period_start?: string | null
  period_end?: string | null
  student_id?: string | null
  report: Record<string, unknown>
  raw: string
}

export const persistAiReportRecord = async (
  input: PersistAiReportInput,
  tx?: SQL,
): Promise<{ id: string }> => {
  const { auth0_id, report, raw, ...meta } = input
  // Keep the raw Gemini output alongside the parsed report so the history row
  // is a durable source of truth for re-generation without re-calling Gemini.
  const contentJson: Record<string, unknown> = { ...report, raw_report: raw }
  const record = await createReportRecord(
    auth0_id,
    {
      ...meta,
      content_json: contentJson,
    },
    tx,
  )
  if (!record) {
    throw new Error('Failed to persist AI report (history store unavailable)')
  }
  return { id: record.id }
}

// Re-exported so routes can build the context fed to the engine without
// touching orgReports directly (keeps the org route file read-only).
export { buildReportContent }

export type ReportClaim = { key: string; attempts: number; lease_token?: string | null }

async function withReportClaim<T>(
  claim: ReportClaim,
  operation: (tx: SQL) => Promise<T>,
): Promise<T> {
  return withTransaction(async (tx) => {
    const [current] =
      await tx`select key from server_jobs where kind='ai_report' and key=${claim.key}
      and status='processing' and attempts=${claim.attempts}
      and lease_token is not distinct from ${claim.lease_token ?? null}::text
      and lease_expires_at > now() for update;`
    if (!current) throw new Error('AI report queue claim expired.')
    return operation(tx)
  })
}

export const updateClaimedAiReportJob = (
  claim: ReportClaim,
  reportJobId: string,
  patch: Parameters<typeof updateAiReportJob>[1],
) =>
  withReportClaim(claim, async (tx) => {
    if (reportJobId !== claim.key) throw new Error('AI report queue identity mismatch')
    const updated = await updateAiReportJob(reportJobId, patch, tx)
    if (!updated) throw new Error('AI report job unavailable or already completed')
    return updated
  })

/** One transaction publishes the report, polling status, and fenced queue completion. */
export const publishClaimedAiReport = (
  claim: ReportClaim,
  reportJobId: string,
  input: PersistAiReportInput,
) =>
  withReportClaim(claim, async (tx) => {
    if (reportJobId !== claim.key) throw new Error('AI report queue identity mismatch')
    const [job] = await tx<{ auth0_id: string; status: string; report_id: string | null }[]>`
      select auth0_id, status, report_id from ai_report_jobs where report_job_id=${reportJobId} for update;`
    if (!job || job.auth0_id !== input.auth0_id) throw new Error('AI report job ownership mismatch')
    const report =
      job.status === 'done' && job.report_id
        ? { id: job.report_id }
        : await persistAiReportRecord(input, tx)
    if (job.status !== 'done') {
      const updated = await updateAiReportJob(
        reportJobId,
        { status: 'done', progress: 100, report_id: report.id, error: null },
        tx,
      )
      if (!updated) throw new Error('AI report publication failed')
    }
    if (
      !(await completeJob('ai_report', claim.key, claim.attempts, claim.lease_token, undefined, tx))
    ) {
      throw new Error('AI report queue completion failed')
    }
    return report
  })
