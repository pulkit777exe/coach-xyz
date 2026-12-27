// ── Transactional outbox (Postgres) ─────────────────────────────────────────
// Side effects that must not be lost after a durable job commits are enqueued
// in the same transaction as the state change, then delivered at least once by
// a leased drain loop. `dedupe_key` gives idempotent enqueue for producers.
import type { SQL } from 'bun'

import { withHistoryStore } from './historyStore'
import { retainRows } from './retention'
import { RETRY_BACKOFF_CAP_MS, RETRY_BACKOFF_MS, retryDelayMs } from './serverJobsStore'

export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'failed'

export interface OutboxEvent<T = Record<string, unknown>> {
  id: string
  event_type: string
  aggregate_kind: string
  aggregate_key: string
  dedupe_key: string | null
  payload: T
  status: OutboxStatus
  attempts: number
  max_attempts: number
  next_attempt_at: Date | string
  last_error: string | null
  created_at: Date | string
  updated_at: Date | string
  delivered_at: Date | string | null
}

export interface EnqueueOutboxInput<T extends Record<string, unknown>> {
  eventType: string
  aggregateKind: string
  aggregateKey: string
  payload: T
  dedupeKey?: string | null
  maxAttempts?: number
  nextAttemptAt?: Date | null
}

export const DEFAULT_OUTBOX_MAX_ATTEMPTS = 5

/** Enqueue an outbox event. Pass `tx` to commit atomically with domain writes. */
export const enqueueOutboxEvent = async <T extends Record<string, unknown>>(
  input: EnqueueOutboxInput<T>,
  tx?: SQL,
): Promise<void> => {
  const maxAttempts =
    input.maxAttempts && input.maxAttempts > 0
      ? Math.floor(input.maxAttempts)
      : DEFAULT_OUTBOX_MAX_ATTEMPTS
  const nextAttemptAt = input.nextAttemptAt ?? null
  const write = async (db: SQL) => {
    await db`
      insert into outbox_events (
        event_type, aggregate_kind, aggregate_key, dedupe_key, payload,
        max_attempts, next_attempt_at
      ) values (
        ${input.eventType},
        ${input.aggregateKind},
        ${input.aggregateKey},
        ${input.dedupeKey ?? null},
        ${JSON.stringify(input.payload)}::text::jsonb,
        ${maxAttempts},
        coalesce(${nextAttemptAt}::timestamptz, now())
      )
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
    `
    return true as const
  }
  const result = tx ? await write(tx) : await withHistoryStore(write)
  if (result === null) throw new Error('QUEUE_UNAVAILABLE')
}

/** Claim due events atomically, rotating to `processing` for a bounded batch. */
export const claimDueOutboxEvents = async <T = Record<string, unknown>>(
  limit = 20,
): Promise<OutboxEvent<T>[]> => {
  const rows = await withHistoryStore(
    (db) =>
      db<OutboxEvent<T>[]>`
      with expired as (
        update outbox_events set
          status = 'failed', last_error = 'Delivery lease expired after final attempt',
          updated_at = now()
        where status = 'processing' and next_attempt_at <= now() and attempts >= max_attempts
        returning id
      )
      update outbox_events set
        status = 'processing',
        attempts = attempts + 1,
        next_attempt_at = now() + (${RETRY_BACKOFF_CAP_MS} || ' milliseconds')::interval,
        updated_at = now()
      where id in (
        select id from outbox_events
        where status in ('pending', 'processing') and next_attempt_at <= now()
          and attempts < max_attempts
        order by next_attempt_at asc, created_at asc
        limit ${Math.max(1, Math.floor(limit))}
        for update skip locked
      )
      returning id, event_type, aggregate_kind, aggregate_key, dedupe_key, payload,
                status, attempts, max_attempts, next_attempt_at, last_error,
                created_at, updated_at, delivered_at;
    `,
  )
  return rows ?? []
}

export const completeOutboxEvent = async (id: string, attempt: number): Promise<boolean> => {
  const rows = await withHistoryStore(
    (db) =>
      db<{ id: string }[]>`
      update outbox_events
      set status = 'delivered', delivered_at = now(), updated_at = now(), last_error = null,
          next_attempt_at = now()
      where id = ${id} and status = 'processing' and attempts = ${attempt}
      returning id;
    `,
  )
  return Boolean(rows?.[0])
}

export const failOutboxEvent = async (
  id: string,
  attempt: number,
  message: string,
  opts: { permanent?: boolean } = {},
): Promise<OutboxStatus | 'lease_lost'> => {
  const permanent = opts.permanent ?? false
  const error = message.slice(0, 2000)
  const rows = await withHistoryStore(
    (db) =>
      db<{ status: string }[]>`
      update outbox_events set
        status = case when ${permanent} or attempts >= max_attempts then 'failed' else 'pending' end,
        next_attempt_at = case when ${permanent} or attempts >= max_attempts then next_attempt_at
                                else now() + (
                                  least(${RETRY_BACKOFF_CAP_MS}::bigint,
                                        ${RETRY_BACKOFF_MS}::bigint *
                                        power(2, greatest(attempts - 1, 0)))::bigint
                                  || ' milliseconds')::interval
                                end,
        last_error = ${error},
        updated_at = now()
      where id = ${id} and status = 'processing' and attempts = ${attempt}
      returning status;
    `,
  )
  return (rows?.[0]?.status as OutboxStatus | undefined) ?? 'lease_lost'
}

export type OutboxHandler = (event: OutboxEvent) => Promise<void>

/** Deliver one batch of due outbox events using the handler registry. */
export const drainOutboxOnce = async (
  handlers: Record<string, OutboxHandler>,
  limit = 20,
): Promise<{ delivered: number; failed: number; retried: number }> => {
  const events = await claimDueOutboxEvents(limit)
  let delivered = 0
  let failed = 0
  let retried = 0
  for (const event of events) {
    const handler = handlers[event.event_type]
    if (!handler) {
      await failOutboxEvent(event.id, event.attempts, `No handler for ${event.event_type}`, {
        permanent: true,
      })
      failed += 1
      continue
    }
    try {
      await handler(event)
      if (await completeOutboxEvent(event.id, event.attempts)) delivered += 1
    } catch (error) {
      const status = await failOutboxEvent(
        event.id,
        event.attempts,
        error instanceof Error ? error.message : 'Unknown outbox delivery error',
      )
      if (status === 'failed') failed += 1
      else retried += 1
    }
  }
  return { delivered, failed, retried }
}

export const listOutboxEvents = async (
  filter: {
    aggregateKind?: string
    aggregateKey?: string
    status?: OutboxStatus
    limit?: number
  } = {},
): Promise<OutboxEvent[]> =>
  (await withHistoryStore(
    (db) =>
      db<OutboxEvent[]>`
      select id, event_type, aggregate_kind, aggregate_key, dedupe_key, payload,
             status, attempts, max_attempts, next_attempt_at, last_error,
             created_at, updated_at, delivered_at
      from outbox_events
      where (${filter.aggregateKind ?? null}::text is null or aggregate_kind = ${filter.aggregateKind ?? null})
        and (${filter.aggregateKey ?? null}::text is null or aggregate_key = ${filter.aggregateKey ?? null})
        and (${filter.status ?? null}::text is null or status = ${filter.status ?? null})
      order by created_at desc
      limit ${Math.min(Math.max(1, Math.floor(filter.limit ?? 50)), 200)};
    `,
  )) ?? []

export interface OutboxStats {
  pending: number
  processing: number
  failed: number
  oldestPendingAgeSeconds: number
}

/** Queue health snapshot for metrics/readiness dashboards. */
export const outboxStats = async (): Promise<OutboxStats> => {
  const rows = await withHistoryStore(
    (db) =>
      db<
        {
          pending: number | string
          processing: number | string
          failed: number | string
          oldest_age: number | string | null
        }[]
      >`
      select
        count(*) filter (where status = 'pending') as pending,
        count(*) filter (where status = 'processing') as processing,
        count(*) filter (where status = 'failed') as failed,
        coalesce(
          extract(epoch from now() - min(created_at) filter (where status = 'pending')),
          0
        ) as oldest_age
      from outbox_events;
    `,
  )
  const row = rows?.[0]
  return {
    pending: Number(row?.pending ?? 0),
    processing: Number(row?.processing ?? 0),
    failed: Number(row?.failed ?? 0),
    oldestPendingAgeSeconds: Math.max(0, Number(row?.oldest_age ?? 0)),
  }
}

/** Drop terminal outbox rows older than the retention window. */
export const pruneOutboxEvents = async (retentionMs: number): Promise<number> =>
  retainRows('outbox_events', Math.max(1, Math.floor(retentionMs)))

export { retryDelayMs }
