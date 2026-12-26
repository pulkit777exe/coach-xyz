// ── Durable job queue (Postgres) ─────────────────────────────────────────────
// Postgres carries all durable state in this app. A `server_jobs` table with
// `FOR UPDATE SKIP LOCKED` claims gives at-least-once semantics with fewer moving
// parts, transactional enqueue, and crash recovery for free.
//
// Kinds: 'analysis' (engine submissions) and 'ai_report' (engine report calls).
// Terminal rows are kept for auditability; completed rows are eligible for
// pruning by the retention sweep.

import type { SQL } from 'bun'

import { withHistoryStore } from './historyStore'

export type DurableJobKind = 'analysis' | 'ai_report'
export type DurableJobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled'

export interface DurableJob<T = Record<string, unknown>> {
  kind: DurableJobKind
  key: string
  payload: T
  priority: number
  status: DurableJobStatus
  attempts: number
  max_attempts: number
  next_attempt_at: Date | string
  last_error: string | null
  started_at: Date | string | null
  finished_at: Date | string | null
}

export const DEFAULT_MAX_ATTEMPTS = 3
export const RETRY_BACKOFF_MS = 5_000
export const RETRY_BACKOFF_CAP_MS = 5 * 60_000

export const retryDelayMs = (attempts: number): number =>
  Math.min(RETRY_BACKOFF_CAP_MS, RETRY_BACKOFF_MS * 2 ** Math.max(0, attempts - 1))

export interface EnqueueOptions {
  priority?: number
  maxAttempts?: number
}

/** The first submission owns its queue key and subsequent deliveries reuse it. */
export const enqueueDurableJob = async <T extends Record<string, unknown>>(
  kind: DurableJobKind,
  key: string,
  payload: T,
  opts: EnqueueOptions = {},
  tx?: SQL,
): Promise<void> => {
  const maxAttempts =
    opts.maxAttempts && opts.maxAttempts > 0 ? Math.floor(opts.maxAttempts) : DEFAULT_MAX_ATTEMPTS
  const write = async (db: SQL) => {
    await db`
      insert into server_jobs (kind, key, payload, priority, status, max_attempts, next_attempt_at, created_at, updated_at)
      values (${kind}, ${key}, ${JSON.stringify(payload)}::text::jsonb, ${opts.priority ?? 0},
              'queued', ${maxAttempts}, now(), now(), now())
      on conflict (kind, key) do nothing;
    `
    return true as const
  }
  const result = tx ? await write(tx) : await withHistoryStore(write)
  if (result === null) {
    throw new Error('QUEUE_UNAVAILABLE')
  }
}

/** Claim up to `limit` due jobs atomically. Jobs claimed stay `processing`
 * until a worker completes/fails/releases them. */
export const claimDueJobs = async <T = Record<string, unknown>>(
  kind: DurableJobKind,
  limit: number,
): Promise<DurableJob<T>[]> => {
  const claimed = await withHistoryStore(
    (db) =>
      db<DurableJob<T>[]>`
        update server_jobs set
          status = 'processing',
          attempts = attempts + 1,
          started_at = now(),
          updated_at = now()
        where (kind, key) in (
          select kind, key from server_jobs
          where kind = ${kind} and status = 'queued' and next_attempt_at <= now()
          order by priority desc, next_attempt_at asc
          limit ${Math.max(1, Math.floor(limit))}
          for update skip locked
        )
        returning kind, key, payload, priority, status, attempts, max_attempts,
                  next_attempt_at, last_error, started_at, finished_at;
      `,
  )
  return claimed ?? []
}

/** Renew the recovery deadline only while this attempt still owns the job. */
export const renewJobClaim = async (
  kind: DurableJobKind,
  key: string,
  attempt: number,
): Promise<void> => {
  await withHistoryStore(async (db) => {
    await db`
      update server_jobs set started_at = now(), updated_at = now()
      where kind = ${kind} and key = ${key} and status = 'processing' and attempts = ${attempt};
    `
  })
}

export const completeJob = async (
  kind: DurableJobKind,
  key: string,
  attempt?: number,
): Promise<boolean> => {
  const rows = await withHistoryStore(
    (db) =>
      db<{ key: string }[]>`
      update server_jobs
      set status = 'completed', finished_at = now(), updated_at = now(), last_error = null
      where kind = ${kind} and key = ${key} and status = 'processing'
        and (${attempt ?? null}::int is null or attempts = ${attempt ?? null})
      returning key;
    `,
  )
  return Boolean(rows?.[0])
}

export interface JobFailure {
  message: string
  /** When true the job goes straight to failed; otherwise it sleeps and retries. */
  permanent?: boolean
  attempt?: number
}

/** Record a failure; returns the new status so the caller can mirror it.
 * Retry backoff is computed in SQL from the attempts counter (exponential,
 * capped at RETRY_BACKOFF_CAP_MS) — one statement, no read-modify-write. */
export const failJob = async (
  kind: DurableJobKind,
  key: string,
  failure: JobFailure,
): Promise<DurableJobStatus | 'lease_lost'> => {
  const permanent = failure.permanent ?? false
  const rows = await withHistoryStore(
    (db) =>
      db<{ status: string }[]>`
        update server_jobs set
          status = case when ${permanent} or attempts >= max_attempts then 'failed' else 'queued' end,
          next_attempt_at = case when ${permanent} or attempts >= max_attempts then next_attempt_at
                                  else greatest(
                                    next_attempt_at,
                                    now() + (
                                      least(${RETRY_BACKOFF_CAP_MS}::bigint,
                                            ${RETRY_BACKOFF_MS}::bigint *
                                            power(2, greatest(attempts - 1, 0)))::bigint
                                      || ' milliseconds')::interval
                                  ) end,
          finished_at = case when ${permanent} or attempts >= max_attempts then now() end,
          last_error = ${failure.message.slice(0, 2000)},
          updated_at = now()
        where kind = ${kind} and key = ${key} and status = 'processing'
          and (${failure.attempt ?? null}::int is null or attempts = ${failure.attempt ?? null})
        returning status;
      `,
  )
  return (rows?.[0]?.status as DurableJobStatus | undefined) ?? 'lease_lost'
}

/** Requeue jobs stuck in `processing` past the timeout (worker died mid-job). */
export const reclaimStuckJobs = async (
  kind: DurableJobKind,
  olderThanMs: number,
  limit = 50,
): Promise<DurableJob<Record<string, unknown>>[]> => {
  const rows = await withHistoryStore(
    (db) =>
      db<DurableJob<Record<string, unknown>>[]>`
        update server_jobs set
          status = 'queued',
          next_attempt_at = now(),
          last_error = coalesce(last_error, '') || '; requeued by stuck-job sweep',
          updated_at = now()
        where (kind, key) in (
          select kind, key from server_jobs
          where kind = ${kind} and status = 'processing'
            and started_at is not null
            and started_at < now() - (${Math.max(1, olderThanMs)} || ' milliseconds')::interval
            and attempts < max_attempts
          limit ${Math.max(1, Math.floor(limit))}
          for update skip locked
        )
        returning kind, key, payload, priority, status, attempts, max_attempts,
                  next_attempt_at, last_error, started_at, finished_at;
      `,
  )
  return rows ?? []
}

/**
 * Atomically claim exhausted processing jobs for reconciliation. Keeps them in
 * `processing` but renews the lease so another sweeper will not pick them up.
 */
export const claimExhaustedJobs = async (
  kind: DurableJobKind,
  olderThanMs: number,
  limit = 50,
): Promise<DurableJob<Record<string, unknown>>[]> => {
  const rows = await withHistoryStore(
    (db) =>
      db<DurableJob<Record<string, unknown>>[]>`
        update server_jobs set
          started_at = now(),
          last_error = coalesce(last_error, '') || '; claimed by stuck-job sweep',
          updated_at = now()
        where (kind, key) in (
          select kind, key from server_jobs
          where kind = ${kind} and status = 'processing'
            and started_at is not null
            and started_at < now() - (${Math.max(1, olderThanMs)} || ' milliseconds')::interval
            and attempts >= max_attempts
          limit ${Math.max(1, Math.floor(limit))}
          for update skip locked
        )
        returning kind, key, payload, priority, status, attempts, max_attempts,
                  next_attempt_at, last_error, started_at, finished_at;
      `,
  )
  return rows ?? []
}

/** Fail jobs that exhausted attempts in `processing` (sweep target). */
export const failStuckJobs = async (
  kind: DurableJobKind,
  olderThanMs: number,
  limit = 50,
): Promise<DurableJob<Record<string, unknown>>[]> => {
  const rows = await withHistoryStore(
    (db) =>
      db<DurableJob<Record<string, unknown>>[]>`
        update server_jobs set
          status = 'failed',
          finished_at = now(),
          last_error = coalesce(last_error, '') || '; failed by stuck-job sweep',
          updated_at = now()
        where (kind, key) in (
          select kind, key from server_jobs
          where kind = ${kind} and status = 'processing'
            and started_at is not null
            and started_at < now() - (${Math.max(1, olderThanMs)} || ' milliseconds')::interval
            and attempts >= max_attempts
          limit ${Math.max(1, Math.floor(limit))}
          for update skip locked
        )
        returning kind, key, payload, priority, status, attempts, max_attempts,
                  next_attempt_at, last_error, started_at, finished_at;
      `,
  )
  return rows ?? []
}

export const stopAnalysisJob = async (
  tx: SQL,
  key: string,
  engineJobId: string,
  removeArtifacts: boolean,
): Promise<void> => {
  await tx`
    insert into server_jobs (kind, key, payload, status)
    values (
      'analysis', ${key},
      jsonb_build_object('engine_job_id', ${engineJobId}::text, 'remove_artifacts', ${removeArtifacts}::boolean),
      'cancelled'
    )
    on conflict (kind, key) do update set
      payload = excluded.payload,
      status = 'cancelled', finished_at = null, next_attempt_at = now(), updated_at = now();
  `
}

export const takePendingCancellations = async () =>
  (await withHistoryStore(
    (db) =>
      db<{ key: string; engine_job_id: string; remove_artifacts: boolean }[]>`
      update server_jobs set next_attempt_at = now() + interval '30 seconds'
      where (kind, key) in (
        select kind, key from server_jobs
        where kind = 'analysis' and status = 'cancelled'
          and finished_at is null and next_attempt_at <= now()
        order by next_attempt_at
        limit 4 for update skip locked
      )
      returning key, payload->>'engine_job_id' as engine_job_id,
                coalesce((payload->>'remove_artifacts')::boolean, false) as remove_artifacts;
    `,
  )) ?? []

export const confirmEngineCancellation = async (
  key: string,
  removeArtifacts: boolean,
): Promise<void> => {
  await withHistoryStore(async (db) => {
    await db`
      update server_jobs set finished_at = now(), updated_at = now()
      where kind = 'analysis' and key = ${key} and status = 'cancelled' and finished_at is null
        and coalesce((payload->>'remove_artifacts')::boolean, false) = ${removeArtifacts};
    `
  })
}

export const queueCounts = async (
  kind: DurableJobKind,
): Promise<{ waiting: number; failed: number }> => {
  const rows = await withHistoryStore(
    (db) =>
      db<{ waiting: string | number; failed: string | number }[]>`
        select
          count(*) filter (where status = 'queued') as waiting,
          count(*) filter (where status = 'failed') as failed
        from server_jobs where kind = ${kind};
      `,
  )
  const row = rows?.[0]
  return {
    waiting: Number(row?.waiting ?? 0),
    failed: Number(row?.failed ?? 0),
  }
}

/** Terminal rows past retention are pruned by the daily sweep. */
export const pruneTerminalJobs = async (retentionMs: number): Promise<number> => {
  const rows = await withHistoryStore(
    (db) =>
      db<{ count: string | number }[]>`
        with pruned as (
          delete from server_jobs
          where status in ('completed', 'failed', 'cancelled')
            and finished_at is not null
            and finished_at < now() - (${Math.max(1, retentionMs)} || ' milliseconds')::interval
          returning 1
        )
        select count(*) as count from pruned;
      `,
  )
  return Number(rows?.[0]?.count ?? 0)
}
