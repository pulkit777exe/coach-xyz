// ── Notifications events (fan-out seam) ────────────────────────────────────
// In-process pub/sub for SSE endpoints. Notification creation is a direct
// call from the analysis worker (no queue hooks, no Redis). Persistence
// lives in ./notificationsStore.

import { evaluateFeatureFlags } from './featureFlags'
import {
  createNotificationRow,
  getAnalysisOwnerRow,
  type AnalysisOwner,
  type CreateNotificationInput,
  type NotificationRow,
} from './notificationsStore'
import { enqueueOutboxEvent, type OutboxEvent } from './outbox'
import type { JobOutboxEnqueue } from './serverJobsStore'

type NotificationHandler = (notification: NotificationRow) => void
const subscribers = new Map<string, Set<NotificationHandler>>()

export function onNotification(auth0Id: string, handler: NotificationHandler): () => void {
  let handlers = subscribers.get(auth0Id)
  if (!handlers) {
    handlers = new Set()
    subscribers.set(auth0Id, handlers)
  }
  const subscription = (notification: NotificationRow) => handler(notification)
  handlers.add(subscription)
  const activeHandlers = handlers
  return () => {
    activeHandlers.delete(subscription)
    if (!activeHandlers.size && subscribers.get(auth0Id) === activeHandlers)
      subscribers.delete(auth0Id)
  }
}

function publish(auth0Id: string, notification: NotificationRow) {
  for (const handler of subscribers.get(auth0Id) ?? []) handler(notification)
}

/** Persist a notification and fan it out to SSE subscribers. */
export async function createNotification(
  input: CreateNotificationInput,
  eventId?: string,
): Promise<NotificationRow | null> {
  const result = await createNotificationRow(input, eventId)
  if (result) publish(input.auth0Id, result)
  return result
}

// ── Analysis outcome notifications ───────────────────────────────────────────
// The worker calls this directly on completion or permanent failure. No queue
// events, no Redis connection.

export type AnalysisOutcome = 'completed' | 'failed'

export const ANALYSIS_OUTCOME_EVENT = 'analysis.outcome'

/**
 * Build the persisted notification input for an analysis outcome. Legacy
 * payloads remain byte-identical. With `notifications.outbox_v2` enabled the
 * row also carries an explicit recipient-correct deep link and the terminal
 * outcome so new clients do not have to reconstruct routing.
 */
export function buildAnalysisOutcomeNotification(
  analysis: AnalysisOwner,
  serverJobId: string,
  engineJobId: string,
  outcome: AnalysisOutcome,
  opts: {
    env?: Record<string, string | undefined>
    outboxV2?: boolean
  } = {},
): CreateNotificationInput {
  const outboxV2 =
    opts.outboxV2 ??
    (opts.env
      ? evaluateFeatureFlags(analysis.auth0Id, opts.env)['notifications.outbox_v2']
      : evaluateFeatureFlags(analysis.auth0Id)['notifications.outbox_v2'])
  const data: Record<string, unknown> = {
    server_job_id: serverJobId,
    engine_job_id: engineJobId,
  }
  if (outboxV2) {
    data.href = `/dashboard/analysis/${encodeURIComponent(serverJobId)}`
    data.outcome = outcome
    data.notification_version = 2
  }
  return {
    auth0Id: analysis.auth0Id,
    type: outcome === 'completed' ? 'analysis_complete' : 'analysis_failed',
    title: outcome === 'completed' ? 'Analysis complete' : 'Analysis failed',
    body: analysis.displayName || engineJobId,
    data,
  }
}

/** Build the transactional outbox payload for an analysis outcome. */
export function analysisOutcomeOutbox(
  serverJobId: string,
  engineJobId: string,
  outcome: AnalysisOutcome,
): JobOutboxEnqueue {
  return {
    eventType: ANALYSIS_OUTCOME_EVENT,
    aggregateKind: 'analysis',
    aggregateKey: serverJobId,
    dedupeKey: `analysis-outcome:${serverJobId}:${outcome}`,
    payload: { server_job_id: serverJobId, engine_job_id: engineJobId, outcome },
  }
}

/** Persist an outcome notification; throws so the outbox retries on failure. */
async function deliverAnalysisOutcome(
  serverJobId: string,
  engineJobId: string,
  outcome: AnalysisOutcome,
  eventId?: string,
): Promise<void> {
  const analysis = await getAnalysisOwnerRow(serverJobId)
  if (!analysis) return

  const created = await createNotification(
    buildAnalysisOutcomeNotification(analysis, serverJobId, engineJobId, outcome),
    eventId,
  )
  // Outbox deliveries use the event UUID as the notification ID. A duplicate
  // insert is a successful retry; the strict store throws on DB failures.
  if (!created && !eventId) throw new Error('NOTIFICATION_PERSIST_FAILED')
}

/** Best-effort direct delivery (kept for callers outside the durable worker). */
export async function notifyAnalysisOutcome(
  serverJobId: string,
  engineJobId: string,
  outcome: AnalysisOutcome,
): Promise<void> {
  try {
    await deliverAnalysisOutcome(serverJobId, engineJobId, outcome)
  } catch (err) {
    console.error(
      JSON.stringify({
        type: 'notification_outcome_error',
        outcome,
        serverJobId,
        error: err instanceof Error ? err.message : 'unknown',
      }),
    )
  }
}

/** Enqueue an outcome through the transactional outbox (deduped per job+outcome). */
export async function enqueueAnalysisOutcome(
  serverJobId: string,
  engineJobId: string,
  outcome: AnalysisOutcome,
): Promise<void> {
  const event = analysisOutcomeOutbox(serverJobId, engineJobId, outcome)
  await enqueueOutboxEvent({
    eventType: event.eventType,
    aggregateKind: event.aggregateKind,
    aggregateKey: event.aggregateKey,
    dedupeKey: event.dedupeKey,
    payload: event.payload,
  })
}

/** Outbox handler registry entry for analysis outcome notifications. */
export async function handleAnalysisOutcomeEvent(event: OutboxEvent): Promise<void> {
  const payload = event.payload as {
    server_job_id?: unknown
    engine_job_id?: unknown
    outcome?: unknown
  }
  if (
    typeof payload.server_job_id !== 'string' ||
    typeof payload.engine_job_id !== 'string' ||
    (payload.outcome !== 'completed' && payload.outcome !== 'failed')
  ) {
    throw new Error('INVALID_ANALYSIS_OUTCOME_EVENT')
  }
  await deliverAnalysisOutcome(
    payload.server_job_id,
    payload.engine_job_id,
    payload.outcome,
    event.id,
  )
}

export const analysisOutcomeOutboxHandlers = {
  [ANALYSIS_OUTCOME_EVENT]: handleAnalysisOutcomeEvent,
}
