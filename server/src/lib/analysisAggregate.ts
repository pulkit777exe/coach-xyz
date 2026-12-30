// ── Analysis aggregate cleanup ───────────────────────────────────────────────
// One place that knows which derived rows belong to an analysis. Callers own
// their transaction; this helper only runs the shared derived-table deletes.
import type { SQL } from 'bun'

/** Tables derived from `analysis_history`, removed whenever an analysis leaves. */
export const ANALYSIS_DERIVED_TABLES = [
  'findings',
  'clips',
  'player_events',
  'chat_messages',
  'analysis_stages',
  'share_tokens',
] as const

/**
 * Delete derived rows for one or more `server_job_id`s. History itself is
 * deleted separately (single-id or retention predicate).
 */
export const removeAnalysisDerivedRows = async (tx: SQL, serverJobIds: string[]): Promise<void> => {
  const ids = serverJobIds.filter((id) => id.length > 0)
  if (ids.length === 0) return

  // Preserve coaching intent, clear provenance links (DB-level ON DELETE SET
  // NULL is a separate verified migration; app-level cleanup keeps deletes safe).
  await tx`
    update training_objectives
    set finding_id = null,
        analysis_job_id = null,
        updated_at = now()
    from analysis_history history
    where history.server_job_id = any(${ids})
      and training_objectives.analysis_job_id = history.server_job_id
      and training_objectives.org_auth0_id = history.auth0_id;
  `
  await tx`
    update training_objectives
    set followup_analysis_job_id = null, updated_at = now()
    from analysis_history history
    where history.server_job_id = any(${ids})
      and training_objectives.followup_analysis_job_id = history.server_job_id
      and training_objectives.org_auth0_id = history.auth0_id;
  `
  await tx`delete from share_tokens where server_job_id = any(${ids});`
  await tx`delete from findings where server_job_id = any(${ids});`
  await tx`delete from clips where server_job_id = any(${ids});`
  await tx`delete from player_events where server_job_id = any(${ids});`
  await tx`delete from chat_messages where server_job_id = any(${ids});`
  await tx`delete from analysis_stages where server_job_id = any(${ids});`
}
