import { envInt, envString } from './env'
import { withHistoryStoreOrThrow } from './historyStore'
import { logEvent } from './log'

export type RetentionMode = 'disabled' | 'preview' | 'apply'

export function retentionMode(): RetentionMode {
  const value = envString('RETENTION_MODE')
  if (value === 'apply' || value === 'disabled') return value
  return 'preview'
}

export const retentionBatchSize = () => envInt('RETENTION_BATCH_SIZE', 500, 1, 5000)

const policies = {
  video_conversations: {
    where: "t.created_at < now() - ($1 * interval '1 day')",
  },
  analysis_request_meta: {
    table: 'analysis_history',
    where:
      "t.requested_at < now() - ($1 * interval '1 day') and (t.client_ip is not null or t.user_agent is not null or t.idempotency_key is not null)",
    update: 'set client_ip = null, user_agent = null, idempotency_key = null, updated_at = now()',
  },
  org_invites: {
    where:
      "(t.accepted_at is not null or t.revoked_at is not null or t.expires_at <= now()) and coalesce(t.accepted_at, t.revoked_at, t.expires_at) < now() - ($1 * interval '1 day')",
  },
  videos: {
    where: `t.created_at < now() - ($1 * interval '1 day')
      and not exists (select 1 from analysis_history a where a.video_key = t.storage_key or a.session_token = t.session_token)
      and not exists (select 1 from server_jobs j where j.status in ('queued', 'processing') and
        (j.payload->>'video_key' = t.storage_key or j.payload->>'session_token' = t.session_token))`,
  },
  coach_notifications: {
    where: "t.created_at < now() - ($1 * interval '1 day')",
  },
  ai_report_jobs: {
    where: "t.status in ('done', 'failed') and t.updated_at < now() - ($1 * interval '1 day')",
  },
  audit_logs: {
    where: "t.created_at < now() - ($1 * interval '1 day')",
  },
  share_tokens: {
    where: 't.expires_at <= now()',
  },
  server_jobs: {
    where:
      "t.status in ('completed', 'failed', 'cancelled') and t.finished_at < now() - ($1 * interval '1 millisecond')",
  },
  rate_limit_buckets: {
    where: "t.reset_at < now() - interval '1 hour'",
  },
  outbox_events: {
    where:
      "t.status in ('delivered', 'failed') and t.updated_at < now() - ($1 * interval '1 millisecond')",
  },
  job_attempts: {
    where: `t.updated_at < now() - ($1 * interval '1 millisecond')
      and not exists (select 1 from server_jobs j where j.kind = t.job_kind and j.key = t.job_key
        and j.status in ('queued', 'processing'))`,
  },
  job_events: {
    where: `t.created_at < now() - ($1 * interval '1 millisecond')
      and not exists (select 1 from server_jobs j where j.kind = t.job_kind and j.key = t.job_key
        and j.status in ('queued', 'processing'))`,
  },
} satisfies Record<string, { table?: string; where: string; update?: string }>

type Policy = keyof typeof policies

/** Identifiers and predicates come exclusively from the closed policy map.
 * All runtime values are bound parameters. Preview performs a SELECT only.
 */
export async function retainRows(
  name: Policy,
  age?: number,
  mode = retentionMode(),
): Promise<number> {
  if (mode === 'disabled') return 0
  if (age !== undefined && (!Number.isFinite(age) || age < 1)) {
    throw new Error('Invalid retention age')
  }
  const policy: { table?: string; where: string; update?: string } = policies[name]
  const table = policy.table ?? name
  const params = age === undefined ? [] : [age]
  const count = await withHistoryStoreOrThrow(async (db) => {
    if (mode === 'preview') {
      const [row] = await db.unsafe<{ count: string }[]>(
        `select count(*) as count from ${table} t where ${policy.where}`,
        params,
      )
      return Number(row?.count ?? 0)
    }
    const batchParameter = '$' + (params.length + 1)
    const mutation = policy.update ? `update ${table} t ${policy.update}` : `delete from ${table} t`
    const [row] = await db.unsafe<{ count: string }[]>(
      `with candidates as (
        select t.ctid from ${table} t where ${policy.where}
        limit ${batchParameter} for update skip locked
      ), changed as (
        ${mutation} where t.ctid in (select ctid from candidates) returning 1
      ) select count(*) as count from changed`,
      [...params, retentionBatchSize()],
    )
    return Number(row?.count ?? 0)
  })
  logEvent('info', 'retention_result', { policy: name, mode, count })
  return mode === 'apply' ? count : 0
}
