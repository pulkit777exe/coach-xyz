import { retainRows } from './retention'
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
  /** Fencing token for the current worker claim (null when not processing). */
  lease_token?: string | null
  lease_expires_at?: Date | string | null
}

export const DEFAULT_MAX_ATTEMPTS = 3
/** Default worker lease; heartbeats renew it while a job is being processed. */
export const DEFAULT_LEASE_MS = 13 * 60 * 1000
export const RETRY_BACKOFF_MS = 5_000
export const RETRY_BACKOFF_CAP_MS = 5 * 60_000

export const retryDelayMs = (attempts: number): number =>
  Math.min(RETRY_BACKOFF_CAP_MS, RETRY_BACKOFF_MS * 2 ** Math.max(0, attempts - 1))

export interface EnqueueOptions {
  priority?: number
  maxAttempts?: number
}

/** Optional outbox event written atomically with a terminal job transition. */
export interface JobOutboxEnqueue {
  eventType: string
  aggregateKind: string
  aggregateKey: string
  dedupeKey?: string | null
  payload: Record<string, unknown>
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
 * until a worker completes/fails/releases them. Every claim rotates a fresh
 * fencing lease token, appends a `job_attempts` row and records a `job_events`
 * entry in the same statement. */
export const claimDueJobs = async <T = Record<string, unknown>>(
  kind: DurableJobKind,
  limit: number,
  opts: { leaseMs?: number } = {},
): Promise<DurableJob<T>[]> => {
  const leaseMs = Math.max(1_000, Math.floor(opts.leaseMs ?? DEFAULT_LEASE_MS))
  const claimed = await withHistoryStore(
    (db) =>
      db<DurableJob<T>[]>`
        with claimed as (
          update server_jobs set
            status = 'processing',
            attempts = attempts + 1,
            started_at = now(),
            lease_token = gen_random_uuid()::text,
            lease_expires_at = now() + (${leaseMs} || ' milliseconds')::interval,
            updated_at = now()
          where (kind, key) in (
            select kind, key from server_jobs
            where kind = ${kind} and status = 'queued' and next_attempt_at <= now()
            order by priority desc, next_attempt_at asc
            limit ${Math.max(1, Math.floor(limit))}
            for update skip locked
          )
          returning kind, key, payload, priority, status, attempts, max_attempts,
                    next_attempt_at, last_error, started_at, finished_at,
                    lease_token, lease_expires_at
        ),
        attempt_rows as (
          insert into job_attempts (job_kind, job_key, attempt, lease_token, status, started_at)
          select kind, key, attempts, lease_token, 'running', now() from claimed
          on conflict (job_kind, job_key, attempt) do update set
            lease_token = excluded.lease_token,
            status = 'running',
            error_code = null,
            error_message = null,
            started_at = now(),
            finished_at = null,
            updated_at = now()
          returning 1
        ),
        event_rows as (
          insert into job_events (job_kind, job_key, attempt, event_type, payload)
          select kind, key, attempts, 'claimed',
                 jsonb_build_object('lease_expires_at', lease_expires_at)
          from claimed
          returning 1
        )
        select * from claimed;
      `,
  )
  return claimed ?? []
}

/** Renew the recovery deadline only while this attempt still owns the job. */
export const renewJobClaim = async (
  kind: DurableJobKind,
  key: string,
  attempt: number,
  leaseToken?: string | null,
  opts: { leaseMs?: number } = {},
): Promise<boolean> => {
  const leaseMs = Math.max(1_000, Math.floor(opts.leaseMs ?? DEFAULT_LEASE_MS))
  const rows = await withHistoryStore(
    (db) =>
      db<{ key: string }[]>`
      update server_jobs set
        started_at = now(),
        lease_expires_at = now() + (${leaseMs} || ' milliseconds')::interval,
        updated_at = now()
      where kind = ${kind} and key = ${key} and status = 'processing' and attempts = ${attempt}
        and lease_token is not distinct from ${leaseToken ?? null}::text
        and lease_expires_at > now()
      returning key;
    `,
  )
  return Boolean(rows?.[0])
}

export const completeJob = async (
  kind: DurableJobKind,
  key: string,
  attempt?: number,
  leaseToken?: string | null,
  outbox?: JobOutboxEnqueue,
  tx?: SQL,
): Promise<boolean> => {
  const outboxMaxAttempts =
    outbox?.maxAttempts && outbox.maxAttempts > 0 ? Math.floor(outbox.maxAttempts) : 5
  const write = (db: SQL) =>
    db<{ key: string }[]>`
      with completed as (
        update server_jobs
        set status = 'completed', finished_at = now(), updated_at = now(), last_error = null,
            lease_token = null, lease_expires_at = null
        where kind = ${kind} and key = ${key} and status = 'processing'
          and (${attempt ?? null}::int is null or attempts = ${attempt ?? null})
          and lease_token is not distinct from ${leaseToken ?? null}::text
        and lease_expires_at > now()
        returning kind, key, attempts
      ),
      attempt_rows as (
        update job_attempts a
        set status = 'completed', finished_at = now(), updated_at = now()
        from completed c
        where a.job_kind = c.kind and a.job_key = c.key and a.attempt = c.attempts
        returning 1
      ),
      event_rows as (
        insert into job_events (job_kind, job_key, attempt, event_type, payload)
        select kind, key, attempts, 'completed', '{}'::jsonb from completed
        returning 1
      ),
      outbox_rows as (
        insert into outbox_events (
          event_type, aggregate_kind, aggregate_key, dedupe_key, payload,
          max_attempts, next_attempt_at
        )
        select
          ${outbox?.eventType ?? null}::text,
          ${outbox?.aggregateKind ?? null}::text,
          ${outbox?.aggregateKey ?? null}::text,
          ${outbox?.dedupeKey ?? null}::text,
          ${JSON.stringify(outbox?.payload ?? {})}::text::jsonb,
          ${outboxMaxAttempts}::int,
          now()
        from completed
        where ${Boolean(outbox)}::boolean
        on conflict (dedupe_key) where dedupe_key is not null do nothing
        returning 1
      )
      select key from completed;
    `
  const rows = tx ? await write(tx) : await withHistoryStore(write)
  return Boolean(rows?.[0])
}

export interface JobFailure {
  message: string
  /** When true the job goes straight to failed; otherwise it sleeps and retries. */
  permanent?: boolean
  attempt?: number
  /** Fencing token from the claim; stale workers are rejected when supplied. */
  leaseToken?: string | null
  /** Outbox event written only when this failure transitions the job to failed. */
  outbox?: JobOutboxEnqueue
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
  const message = failure.message.slice(0, 2000)
  const outbox = failure.outbox
  const outboxMaxAttempts =
    outbox?.maxAttempts && outbox.maxAttempts > 0 ? Math.floor(outbox.maxAttempts) : 5
  const rows = await withHistoryStore(
    (db) =>
      db<{ status: string }[]>`
        with failed as (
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
            lease_token = null,
            lease_expires_at = null,
            last_error = ${message},
            updated_at = now()
          where kind = ${kind} and key = ${key} and status = 'processing'
            and (${failure.attempt ?? null}::int is null or attempts = ${failure.attempt ?? null})
            and lease_token is not distinct from ${failure.leaseToken ?? null}::text
            and lease_expires_at > now()
          returning kind, key, attempts, status
        ),
        attempt_rows as (
          update job_attempts a
          set status = case when f.status = 'failed' then 'failed' else 'retry_scheduled' end,
              error_message = ${message},
              finished_at = case when f.status = 'failed' then now() else null end,
              updated_at = now()
          from failed f
          where a.job_kind = f.kind and a.job_key = f.key and a.attempt = f.attempts
          returning 1
        ),
        event_rows as (
          insert into job_events (job_kind, job_key, attempt, event_type, payload)
          select kind, key, attempts,
                 case when status = 'failed' then 'failed' else 'retry_scheduled' end,
                 jsonb_build_object('message', ${message}::text, 'permanent', ${permanent}::boolean)
          from failed
          returning 1
        ),
        outbox_rows as (
          insert into outbox_events (
            event_type, aggregate_kind, aggregate_key, dedupe_key, payload,
            max_attempts, next_attempt_at
          )
          select
            ${outbox?.eventType ?? null}::text,
            ${outbox?.aggregateKind ?? null}::text,
            ${outbox?.aggregateKey ?? null}::text,
            ${outbox?.dedupeKey ?? null}::text,
            ${JSON.stringify(outbox?.payload ?? {})}::text::jsonb,
            ${outboxMaxAttempts}::int,
            now()
          from failed f
          where ${Boolean(outbox)}::boolean and f.status = 'failed'
          on conflict (dedupe_key) where dedupe_key is not null do nothing
          returning 1
        )
        select status from failed;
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
        with reclaimed as (
          update server_jobs set
            status = 'queued',
            next_attempt_at = now(),
            lease_token = null,
            lease_expires_at = null,
            last_error = coalesce(last_error, '') || '; requeued by stuck-job sweep',
            updated_at = now()
          where (kind, key) in (
            select kind, key from server_jobs
            where kind = ${kind} and status = 'processing'
              and (lease_expires_at <= now() or (lease_expires_at is null and
                started_at < now() - (${Math.max(1, olderThanMs)} || ' milliseconds')::interval))
              and attempts < max_attempts
            limit ${Math.max(1, Math.floor(limit))}
            for update skip locked
          )
          returning kind, key, payload, priority, status, attempts, max_attempts,
                    next_attempt_at, last_error, started_at, finished_at,
                    lease_token, lease_expires_at
        ),
        attempt_rows as (
          update job_attempts a
          set status = 'lease_lost', finished_at = now(), updated_at = now()
          from reclaimed r
          where a.job_kind = r.kind and a.job_key = r.key and a.attempt = r.attempts
          returning 1
        ),
        event_rows as (
          insert into job_events (job_kind, job_key, attempt, event_type, payload)
          select kind, key, attempts, 'requeued_stuck', '{}'::jsonb from reclaimed
          returning 1
        )
        select * from reclaimed;
      `,
  )
  return rows ?? []
}

/**
 * Atomically claim exhausted processing jobs for reconciliation. Keeps them in
 * `processing` but rotates the lease so another sweeper or stale worker will
 * not pick them up / overwrite them.
 */
export const claimExhaustedJobs = async (
  kind: DurableJobKind,
  olderThanMs: number,
  limit = 50,
): Promise<DurableJob<Record<string, unknown>>[]> => {
  const rows = await withHistoryStore(
    (db) =>
      db<DurableJob<Record<string, unknown>>[]>`
        with claimed as (
          update server_jobs set
            started_at = now(),
            lease_token = gen_random_uuid()::text,
            lease_expires_at = now() + (${DEFAULT_LEASE_MS} || ' milliseconds')::interval,
            last_error = coalesce(last_error, '') || '; claimed by stuck-job sweep',
            updated_at = now()
          where (kind, key) in (
            select kind, key from server_jobs
            where kind = ${kind} and status = 'processing'
              and (lease_expires_at <= now() or (lease_expires_at is null and
                started_at < now() - (${Math.max(1, olderThanMs)} || ' milliseconds')::interval))
              and attempts >= max_attempts
            limit ${Math.max(1, Math.floor(limit))}
            for update skip locked
          )
          returning kind, key, payload, priority, status, attempts, max_attempts,
                    next_attempt_at, last_error, started_at, finished_at,
                    lease_token, lease_expires_at
        ),
        event_rows as (
          insert into job_events (job_kind, job_key, attempt, event_type, payload)
          select kind, key, attempts, 'exhausted_claim', '{}'::jsonb from claimed
          returning 1
        )
        select * from claimed;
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
        with failed as (
          update server_jobs set
            status = 'failed',
            finished_at = now(),
            lease_token = null,
            lease_expires_at = null,
            last_error = coalesce(last_error, '') || '; failed by stuck-job sweep',
            updated_at = now()
          where (kind, key) in (
            select kind, key from server_jobs
            where kind = ${kind} and status = 'processing'
              and (lease_expires_at <= now() or (lease_expires_at is null and
                started_at < now() - (${Math.max(1, olderThanMs)} || ' milliseconds')::interval))
              and attempts >= max_attempts
            limit ${Math.max(1, Math.floor(limit))}
            for update skip locked
          )
          returning kind, key, payload, priority, status, attempts, max_attempts,
                    next_attempt_at, last_error, started_at, finished_at,
                    lease_token, lease_expires_at
        ),
        attempt_rows as (
          update job_attempts a
          set status = 'failed', finished_at = now(), updated_at = now()
          from failed f
          where a.job_kind = f.kind and a.job_key = f.key and a.attempt = f.attempts
          returning 1
        ),
        event_rows as (
          insert into job_events (job_kind, job_key, attempt, event_type, payload)
          select kind, key, attempts, 'failed_stuck', '{}'::jsonb from failed
          returning 1
        )
        select * from failed;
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

export interface JobAttemptRow {
  id: number | string
  job_kind: DurableJobKind
  job_key: string
  attempt: number
  lease_token: string | null
  status: string
  error_code: string | null
  error_message: string | null
  metadata: Record<string, unknown>
  started_at: Date | string
  finished_at: Date | string | null
}

export interface JobEventRow {
  id: number | string
  job_kind: DurableJobKind
  job_key: string
  attempt: number | null
  event_type: string
  payload: Record<string, unknown>
  created_at: Date | string
}

/** Attempt history for a durable job, newest first. */
export const listJobAttempts = async (
  kind: DurableJobKind,
  key: string,
  limit = 20,
): Promise<JobAttemptRow[]> =>
  (await withHistoryStore(
    (db) =>
      db<JobAttemptRow[]>`
      select id, job_kind, job_key, attempt, lease_token, status,
             error_code, error_message, metadata, started_at, finished_at
      from job_attempts
      where job_kind = ${kind} and job_key = ${key}
      order by attempt desc
      limit ${Math.min(Math.max(1, Math.floor(limit)), 200)};
    `,
  )) ?? []

/** Append-only event timeline for a durable job, newest first. */
export const listJobEvents = async (
  kind: DurableJobKind,
  key: string,
  limit = 50,
): Promise<JobEventRow[]> =>
  (await withHistoryStore(
    (db) =>
      db<JobEventRow[]>`
      select id, job_kind, job_key, attempt, event_type, payload, created_at
      from job_events
      where job_kind = ${kind} and job_key = ${key}
      order by id desc
      limit ${Math.min(Math.max(1, Math.floor(limit)), 500)};
    `,
  )) ?? []

/** Terminal rows past retention are pruned by the daily sweep. */
export const pruneTerminalJobs = async (retentionMs: number): Promise<number> =>
  retainRows('server_jobs', Math.max(1, retentionMs))

export const pruneJobExecutionRecords = async (retentionMs: number): Promise<number> => {
  const age = Math.max(1, retentionMs)
  const attempts = await retainRows('job_attempts', age)
  const events = await retainRows('job_events', age)
  return attempts + events
}
