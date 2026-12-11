import { withHistoryStoreOrThrow, ensureInitialized } from './historyStore'
import { SERVICE_HEADERS } from './serviceGuard'
import { readRequestMeta } from './requestMeta'
import { logEvent } from './log'

// ── Audit logs (§29) ─────────────────────────────────────────────────────────
// Append-only record of sensitive organizational actions. Writes are
// best-effort (a failed audit write must never fail the action itself).

/**
 * All audit actions in display order. The web audit filter
 * (`web-next/components/org/AuditClient.tsx` ACTION_GROUPS) mirrors this
 * list — update both when adding an action.
 */
export const AUDIT_ACTIONS = [
  'member.invited',
  'member.invite_accepted',
  'member.invite_revoked',
  'member.role_changed',
  'member.grants_changed',
  'member.removed',
  'ownership.transferred',
  'team.created',
  'team.renamed',
  'team.deleted',
  'team.member_added',
  'team.member_removed',
  'analysis.cancelled',
  'analysis.deleted',
  'analysis.reanalyzed',
  'video.exported',
  'video.viewed',
  'report.created',
  'report.updated',
  'report.deleted',
  'report.exported',
  'report.ai_enqueued',
  'attendance.marked',
  'attendance.deleted',
  'attendance.exported',
  'schedule.created',
  'schedule.updated',
  'schedule.deleted',
  'objective.created',
  'objective.updated',
  'objective.deleted',
  'plan.created',
  'plan.updated',
  'plan.deleted',
  'season.created',
  'season.deleted',
  'match.created',
  'match.updated',
  'match.deleted',
  'share.created',
  'share.revoked',
  'settings.changed',
  'player.created',
  'player.transferred',
  'health.record_viewed',
  'clip.created',
  'clip.deleted',
  'chat.message_created',
  'chat.cleared',
  'findings.exported',
] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]

const SECRET_KEY = /token|secret|credential|password|cookie|authorization|api[-_ ]?key/i
const AUDIT_STRING_LIMIT = 2048

export const redactAuditMeta = (value: unknown): unknown => {
  if (typeof value === 'string') {
    if (/^\s*Bearer\s+/i.test(value)) return '[REDACTED]'
    const suffix = '[TRUNCATED]'
    return value.length > AUDIT_STRING_LIMIT
      ? value.slice(0, AUDIT_STRING_LIMIT - suffix.length) + suffix
      : value
  }
  if (Array.isArray(value)) return value.map(redactAuditMeta)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        SECRET_KEY.test(key) ? '[REDACTED]' : redactAuditMeta(nested),
      ]),
    )
  }
  return value
}

export const audit = async (entry: {
  orgAuth0Id: string
  actorAuth0Id: string | null
  action: AuditAction
  resourceType: string
  resourceId?: string | null
  result?: string | null
  meta?: Record<string, unknown> | null
  clientIp?: string | null
}): Promise<void> => {
  try {
    await withHistoryStoreOrThrow(async (db) => {
      // Schema lives in ensureInitialized (historyStore.ts); this only writes.
      await ensureInitialized()
      await db`
        insert into audit_logs (
          org_auth0_id, actor_auth0_id, action, resource_type, resource_id,
          result, meta, client_ip
        ) values (
          ${entry.orgAuth0Id},
          ${entry.actorAuth0Id},
          ${entry.action},
          ${entry.resourceType},
          ${entry.resourceId ?? null},
          ${entry.result ?? 'ok'},
          ${JSON.stringify(redactAuditMeta(entry.meta ?? {}))}::text::jsonb,
          ${entry.clientIp ?? null}
        );
      `
    })
  } catch (error) {
    logEvent('error', 'audit_write_failed', {
      action: entry.action,
      error: error instanceof Error ? error.message : 'unknown',
    })
  }
}

export type AuditLog = {
  id: string
  org_auth0_id: string
  actor_auth0_id: string | null
  action: string
  resource_type: string
  resource_id: string | null
  result: string | null
  meta: Record<string, unknown>
  client_ip: string | null
  created_at: string
}

/**
 * Audit a route action with request-derived context. The actor sub and
 * client IP come from the request itself, so call sites pass only what
 * they know: the org, the action, and the resource.
 */
export const auditRoute = (
  request: Request,
  orgAuth0Id: string,
  action: AuditAction,
  resourceType: string,
  resourceId?: string | null,
  meta?: Record<string, unknown> | null,
  actorOverride?: string | null,
  _correlationId?: string | null,
): void => {
  const actor =
    actorOverride !== undefined
      ? actorOverride
      : request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
  void audit({
    orgAuth0Id,
    actorAuth0Id: actor,
    action,
    resourceType,
    resourceId: resourceId ?? null,
    meta: meta ?? null,
    clientIp: readRequestMeta(request).clientIp,
  })
}

export const listAuditLogs = async (orgAuth0Id: string, limit = 50): Promise<AuditLog[]> => {
  const capped = Math.min(Math.max(limit, 1), 200)
  return withHistoryStoreOrThrow(async (db) => {
    await ensureInitialized()
    const rows = await db<AuditLog[]>`
    select id, org_auth0_id, actor_auth0_id, action, resource_type,
      resource_id, result, meta, client_ip, created_at
    from audit_logs
    where org_auth0_id = ${orgAuth0Id}
    order by created_at desc
    limit ${capped};
  `
    return rows ?? []
  })
}

const configuredRetentionDays = Number(process.env.AUDIT_RETENTION_DAYS) || 365
export const AUDIT_RETENTION_DAYS = Math.min(
  3650,
  Math.max(30, Math.floor(configuredRetentionDays)),
)

export const pruneAuditLogs = async (retentionDays = AUDIT_RETENTION_DAYS): Promise<number> => {
  const days = Math.max(1, Math.floor(retentionDays))
  return withHistoryStoreOrThrow(async (db) => {
    await ensureInitialized()
    const rows = await db<{ count: string | number }[]>`
      select count(*) as count from (
        delete from audit_logs
        where created_at < now() - (${days} || ' days')::interval
        returning 1
      ) t;
    `
    return Number(rows?.[0]?.count ?? 0)
  })
}
