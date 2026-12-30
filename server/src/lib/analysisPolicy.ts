import { retentionBatchSize, retentionMode } from './retention'
import { logEvent } from './log'
import { stopAnalysisJob } from './serverJobsStore'
import { removeAnalysisDerivedRows } from './analysisAggregate'
// ── Analysis policy (quotas, tiers, usage, retention) ────────────────────────
// Pure policy + ledger reads/writes for analysis admission and retention:
// daily org caps, tier lookup, usage ledger, retention window + pruning.
// The persistence seam stays in ./analyses (history rows, stages, stats);
// routes and admission import policy here so quota/tier/retention evolve in
// one module without touching the history queries.

import type { SQL } from 'bun'

import { withHistoryStore, withTransaction } from './historyStore'
import { envInt } from './env'

/** Daily per-org analysis cap (§17 precursor). */

const ANONYMOUS_QUOTA_BUCKET = '__coachxyz_anonymous_global__'
export const anonymousDailyAnalysisLimit = () => envInt('ANON_DAILY_ANALYSIS_LIMIT', 50, 1, 10000)

export const orgDailyAnalysisLimit = (): number => envInt('ORG_DAILY_ANALYSIS_LIMIT', 50, 1, 10000)

/** Count accepted jobs, including ones that a coach later deletes. */
export const countTodayOrgAnalyses = async (
  orgAuth0Id: string,
  tx?: SQL,
  day = new Date().toISOString().slice(0, 10),
): Promise<number | null> => {
  const count = async (db: SQL) => {
    const [row] = await db<{ count: number }[]>`
      select coalesce(sum(quantity), 0)::int as count from usage_records
      where org_auth0_id = ${orgAuth0Id} and period_day = ${day}::date
        and kind in ('analysis', 'analysis_reanalyze');
    `
    return row?.count ?? 0
  }
  return tx ? count(tx) : withHistoryStore(count)
}

export const checkOrgDailyQuota = async (
  orgAuth0Id: string | null,
  tx?: SQL,
  now = new Date(),
): Promise<{ allowed: boolean; retryAfterSec: number }> => {
  if (!orgAuth0Id) return { allowed: true, retryAfterSec: 0 }
  const count = await countTodayOrgAnalyses(orgAuth0Id, tx, now.toISOString().slice(0, 10))
  if (count === null || count < orgDailyAnalysisLimit()) {
    return { allowed: true, retryAfterSec: 0 }
  }
  const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return {
    allowed: false,
    retryAfterSec: Math.max(1, Math.ceil((midnightUtc - now.getTime()) / 1000)),
  }
}

export class AnalysisAdmissionError extends Error {
  constructor(
    readonly reason: 'quota' | 'anonymous_quota' | 'cooldown' | 'source_unavailable',
    readonly retryAfterSec = 0,
  ) {
    super(reason)
  }
}

/** Serialize admission and the idempotency lookup within the same quota bucket. */
export const lockAnalysisAdmission = async (tx: SQL, orgAuth0Id: string | null) => {
  const bucket = orgAuth0Id ?? ANONYMOUS_QUOTA_BUCKET
  await tx`select pg_advisory_xact_lock(hashtext('coachxyz_analysis_admission'), hashtext(${bucket}));`
}

/** Reserve a spot in the same transaction as the analysis and queue rows. */
export const reserveAnalysisAdmission = async (
  tx: SQL,
  orgAuth0Id: string | null,
  jobId: string,
  sourceJobId: string | null,
): Promise<boolean> => {
  const bucket = orgAuth0Id ?? ANONYMOUS_QUOTA_BUCKET
  await lockAnalysisAdmission(tx, orgAuth0Id)
  const [existing] = await tx`select 1 from usage_records where analysis_job_id = ${jobId};`
  if (existing) return false

  const now = new Date()
  const day = now.toISOString().slice(0, 10)
  if (orgAuth0Id) {
    const quota = await checkOrgDailyQuota(orgAuth0Id, tx, now)
    if (!quota.allowed) throw new AnalysisAdmissionError('quota', quota.retryAfterSec)
  } else {
    const count = await countTodayOrgAnalyses(bucket, tx, day)
    if (count !== null && count >= anonymousDailyAnalysisLimit()) {
      const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
      throw new AnalysisAdmissionError(
        'anonymous_quota',
        Math.max(1, Math.ceil((midnightUtc - now.getTime()) / 1000)),
      )
    }
  }

  if (sourceJobId) {
    const [source] = await tx`
      select 1 from analysis_history
      where server_job_id = ${sourceJobId} and auth0_id = ${orgAuth0Id}
        and complete and error_code is null and error_message is null
      for key share;
    `
    if (!source) throw new AnalysisAdmissionError('source_unavailable')
    if (await getRecentReanalysisJobId(sourceJobId, 24, tx)) {
      throw new AnalysisAdmissionError('cooldown')
    }
  }

  const kind = sourceJobId ? 'analysis_reanalyze' : 'analysis'
  await tx`
    insert into usage_records
      (org_auth0_id, kind, quantity, period_day, analysis_job_id, source_analysis_job_id)
    values (${bucket}, ${kind}, 1, ${day}::date, ${jobId}, ${sourceJobId});
  `
  return true
}

export type OrgTier = 'free' | 'pro' | 'elite'

/** Org tier (default free). Quotas and queue priority derive from this. */

export const getOrgTier = async (orgAuth0Id: string): Promise<OrgTier> => {
  const tier = await withHistoryStore(async (db) => {
    const rows = await db<{ tier: OrgTier }[]>`
      insert into subscriptions (org_auth0_id) values (${orgAuth0Id})
      on conflict (org_auth0_id) do nothing
      returning tier;
    `
    if (rows?.[0]) return rows[0].tier
    const existing = await db<{ tier: OrgTier }[]>`
      select tier from subscriptions where org_auth0_id = ${orgAuth0Id} limit 1;
    `
    return existing?.[0]?.tier ?? 'free'
  })
  return tier ?? 'free'
}

/** Append to the org usage ledger (§17 quotas, future billing). */

export const recordUsage = async (
  orgAuth0Id: string,
  kind: string,
  quantity = 1,
): Promise<void> => {
  await withHistoryStore(async (db) => {
    await db`
      insert into usage_records (org_auth0_id, kind, quantity)
      values (${orgAuth0Id}, ${kind.slice(0, 60)}, ${quantity});
    `
  })
}

/** Usage totals per kind since midnight UTC (for quota + status views). */

export const getTodayUsage = async (orgAuth0Id: string): Promise<Record<string, number>> => {
  const rows =
    (await withHistoryStore(async (db) => {
      const day = new Date().toISOString().slice(0, 10)
      return (
        (await db<{ kind: string; total: number }[]>`
      select kind, sum(quantity)::int as total from usage_records
      where org_auth0_id = ${orgAuth0Id} and period_day = ${day}::date
      group by kind;
    `) ?? []
      )
    })) ?? []
  return Object.fromEntries(rows.map((r) => [r.kind, r.total]))
}

/** Retention window for analysis artifacts (days). */

export const retentionDays = (): number => envInt('RETENTION_DAYS', 365, 30, 3650)

/**
 * Most recent reanalysis job id for a source analysis within the cooldown
 * window (default 24h). Used to enforce one reanalysis per source job per day.
 */
export const getRecentReanalysisJobId = async (
  sourceJobId: string,
  windowHours = 24,
  tx?: SQL,
): Promise<string | null> => {
  const read = async (db: SQL) => {
    const [row] = await db<{ server_job_id: string }[]>`
      select analysis_job_id as server_job_id from usage_records
      where source_analysis_job_id = ${sourceJobId}
        and created_at >= now() - (${windowHours} * interval '1 hour')
      union all
      select server_job_id from analysis_history
      where reanalyzed_from_job_id = ${sourceJobId}
        and requested_at >= now() - (${windowHours} * interval '1 hour')
      limit 1;
    `
    return row?.server_job_id ?? null
  }
  return tx ? read(tx) : withHistoryStore(read)
}

/**
 * Delete analyses (plus findings + chat) older than the retention window.
 * Derived rows go first so no orphans survive the history delete. Returns
 * the number of analyses pruned.
 */

export const pruneRetention = async (): Promise<number> => {
  const mode = retentionMode()
  if (mode === 'disabled') return 0
  const days = retentionDays()
  const count = await withTransaction(async (tx) => {
    const eligible = tx`requested_at < now() - (${days} * interval '1 day')
      and complete
      and not exists (select 1 from server_jobs j where j.kind = 'analysis'
        and j.key = analysis_history.server_job_id and j.status in ('queued', 'processing'))
      and not exists (select 1 from analysis_history child
        where child.reanalyzed_from_job_id = analysis_history.server_job_id and not child.complete)`
    if (mode === 'preview') {
      const [row] = await tx<{ count: string }[]>`
        select count(*) as count from analysis_history where ${eligible};
      `
      return Number(row?.count ?? 0)
    }
    const stale = await tx<{ server_job_id: string; engine_job_id: string }[]>`
      select server_job_id, engine_job_id from analysis_history where ${eligible}
      order by requested_at limit ${retentionBatchSize()} for update skip locked;
    `
    if (!stale.length) return 0
    const ids = stale.map((row) => row.server_job_id)
    for (const row of stale) {
      await stopAnalysisJob(tx, row.server_job_id, row.engine_job_id, true)
    }
    await removeAnalysisDerivedRows(tx, ids)
    await tx`delete from analysis_history where server_job_id = any(${ids});`
    return ids.length
  })
  logEvent('info', 'retention_result', { policy: 'analysis_history', mode, count })
  return mode === 'apply' ? count : 0
}
