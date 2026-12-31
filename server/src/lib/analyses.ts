import { retainRows } from './retention'
import { removeAnalysisDerivedRows } from './analysisAggregate'
import type { SQL } from 'bun'

import type { Player } from '../types'
import type { RequestMeta } from './requestMeta'
import { withHistoryStore, withHistoryStoreOrThrow, withTransaction } from './historyStore'
import { envInt, envString } from './env'
import { persistFindings, type FindingRecord } from './findings'
import { persistPlayerEvents } from './registry'
import { stopAnalysisJob } from './serverJobsStore'
import { logEvent } from './log'
import { inspectDrillCards } from './analysisSummaryTelemetry'
type VideoConversationRecord = RequestMeta & {
  sessionToken: string
  fileName: string
  fileMimeType: string
  fileSizeBytes: number
  playerCount: number
  players: Player[]
  scanResponse: Record<string, unknown>
  auth0Id?: string | null
}

type AnalysisStartRecord = RequestMeta & {
  serverJobId: string
  engineJobId: string
  sessionToken: string | null
  playerIndex: number | null
  model: string
  auth0Id?: string | null
  /** Auth0 id of whoever kicked off the job (e.g. a linked player). */
  requestedBy?: string | null
  /** Linked student row — scopes the job to a player's record. */
  studentId?: string | null
  videoKey?: string | null
  reanalyzedFromJobId?: string | null
  analysisKind?: 'standard' | 'reanalyze'
  /** Client retry key; unique per organization, verified requester and retry key. */
  idempotencyKey?: string | null
}

/** Owner scope for idempotency: the user, or the IP for anonymous callers. */
type AnalysisIdempotencyScope = { owner: string; requester: string }

export const idempotencyScope = (record: {
  auth0Id?: string | null
  clientIp?: string | null
  requestedBy?: string | null
}): AnalysisIdempotencyScope => ({
  owner: record.auth0Id || record.clientIp || 'anonymous',
  requester: record.requestedBy || '',
})

/** Existing job for a verified caller's retry key, or null. */
export const findAnalysisByIdempotencyKey = async (
  key: string,
  scope: AnalysisIdempotencyScope,
  tx?: SQL,
): Promise<string | null> => {
  const read = async (db: SQL): Promise<string | null> => {
    const [row] = await db<{ server_job_id: string }[]>`
      select server_job_id from analysis_history
      where idempotency_key = ${key}
        and coalesce(auth0_id, client_ip, 'anonymous') = ${scope.owner}
        and coalesce(requested_by, '') = ${scope.requester}
      limit 1;
    `
    return row?.server_job_id ?? null
  }
  if (tx) return read(tx)
  return (await withHistoryStore(read)) ?? null
}

type AnalysisStatusRecord = {
  serverJobId: string
  engineJobId: string
  sessionToken: string | null
  playerIndex: number | null
  model: string
  requestedBy?: string | null
  status: {
    stage: number
    stage_name: string
    progress: number
    complete: boolean
    video_ready: boolean
    summary: unknown
    error: string | null
    error_code: string | null
    retryable: boolean
  }
}

/** Shared column list for the analysis_history + video_conversations dashboard

/** Shared column list for the analysis_history + video_conversations dashboard
 *  query. Used via `db.unsafe(ANALYSES_SELECT_COLUMNS)` inside a select. */
export const ANALYSES_SELECT_COLUMNS = `
  a.server_job_id,
  a.auth0_id,
  a.engine_job_id,
  a.session_token,
  a.player_index,
  a.model,
  a.stage,
  a.stage_name,
  a.progress,
  a.complete,
  a.video_ready,
  a.summary_json,
  a.error_code,
  a.error_message,
  a.requested_at,
  a.completed_at,
  a.download_count,
  a.display_name,
  a.requested_by,
  a.student_id,
  a.video_key,
  a.reanalyzed_from_job_id,
  a.analysis_kind,
  v.file_name,
  v.file_size_bytes,
  v.player_count
`

const supabaseProjectUrl = envString('NEXT_PUBLIC_SUPABASE_URL') || null
const supabasePublishableKey = envString('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY') || null

export const persistVideoConversation = async (record: VideoConversationRecord): Promise<void> => {
  await withHistoryStore(async (db) => {
    await db`
      insert into video_conversations (
        session_token,
        file_name,
        file_mime_type,
        file_size_bytes,
        player_count,
        players_json,
        scan_response_json,
        client_ip,
        user_agent,
        supabase_project_url,
        auth0_id,
        updated_at
      ) values (
        ${record.sessionToken},
        ${record.fileName},
        ${record.fileMimeType},
        ${record.fileSizeBytes},
        ${record.playerCount},
        ${JSON.stringify(record.players)}::text::jsonb,
        ${JSON.stringify(record.scanResponse)}::text::jsonb,
        ${record.clientIp},
        ${record.userAgent},
        ${supabaseProjectUrl},
        ${record.auth0Id || null},
        now()
      )
      on conflict (session_token) do update set
        file_name = excluded.file_name,
        file_mime_type = excluded.file_mime_type,
        file_size_bytes = excluded.file_size_bytes,
        player_count = excluded.player_count,
        players_json = excluded.players_json,
        scan_response_json = excluded.scan_response_json,
        client_ip = excluded.client_ip,
        user_agent = excluded.user_agent,
        supabase_project_url = excluded.supabase_project_url,
        auth0_id = coalesce(excluded.auth0_id, video_conversations.auth0_id),
        updated_at = now();
    `
  })
}

/** Retention for scan/upload metadata (IP/UA/file name/scan payload). */
export const videoConversationRetentionDays = (): number =>
  envInt('VIDEO_CONVERSATION_RETENTION_DAYS', 90, 7, 3650)

/**
 * Delete old scan/upload metadata rows. Safe: consumers LEFT JOIN this table and
 * only read cosmetic file metadata; analysis_history keeps the analysis record.
 */
export const pruneVideoConversations = async (
  days = videoConversationRetentionDays(),
): Promise<number> => retainRows('video_conversations', Math.max(1, Math.floor(days)))

/** Retention for request metadata (IP/UA) on analysis rows. */
export const analysisRequestMetaRetentionDays = (): number =>
  envInt('ANALYSIS_REQUEST_META_RETENTION_DAYS', videoConversationRetentionDays(), 7, 3650)

/**
 * Scrub IP/UA (and stale idempotency keys) from old analysis rows.
 * Idempotency is only needed at creation; nulling the key also avoids a
 * partial unique-index conflict when client_ip is cleared.
 */
export const pruneAnalysisRequestMeta = async (
  days = analysisRequestMetaRetentionDays(),
): Promise<number> => retainRows('analysis_request_meta', Math.max(1, Math.floor(days)))

/**
 * Persist the analysis registry row. Returns the ACTUAL server job id: when a
 * caller retries with an idempotency key that already belongs to this scope,
 * the existing row's id is returned instead of inserting a second job.
 */
export const persistAnalysisStart = async (
  record: AnalysisStartRecord,
  tx?: SQL,
): Promise<string> => {
  const write = async (db: SQL): Promise<string> => {
    if (record.idempotencyKey) {
      const existing = await findAnalysisByIdempotencyKey(
        record.idempotencyKey,
        idempotencyScope(record),
        db,
      )
      if (existing) return existing
    }
    await db`
      insert into analysis_history (
        server_job_id,
        engine_job_id,
        session_token,
        player_index,
        model,
        client_ip,
        user_agent,
        supabase_project_url,
        supabase_publishable_key,
        auth0_id,
        requested_by,
        student_id,
        video_key,
        reanalyzed_from_job_id,
        analysis_kind,
        idempotency_key,
        updated_at
      ) values (
        ${record.serverJobId},
        ${record.engineJobId},
        ${record.sessionToken},
        ${record.playerIndex},
        ${record.model},
        ${record.clientIp},
        ${record.userAgent},
        ${supabaseProjectUrl},
        ${supabasePublishableKey},
        ${record.auth0Id || null},
        ${record.requestedBy || null},
        ${record.studentId ?? null}::uuid,
        ${record.videoKey ?? null},
        ${record.reanalyzedFromJobId ?? null},
        ${record.analysisKind ?? 'standard'},
        ${record.idempotencyKey ?? null},
        now()
      )
      on conflict (server_job_id) do update set
        engine_job_id = excluded.engine_job_id,
        session_token = excluded.session_token,
        player_index = excluded.player_index,
        model = excluded.model,
        client_ip = excluded.client_ip,
        user_agent = excluded.user_agent,
        supabase_project_url = excluded.supabase_project_url,
        supabase_publishable_key = excluded.supabase_publishable_key,
        auth0_id = coalesce(excluded.auth0_id, analysis_history.auth0_id),
        requested_by = coalesce(analysis_history.requested_by, excluded.requested_by),
        student_id = coalesce(analysis_history.student_id, excluded.student_id),
        video_key = coalesce(analysis_history.video_key, excluded.video_key),
        reanalyzed_from_job_id = coalesce(analysis_history.reanalyzed_from_job_id, excluded.reanalyzed_from_job_id),
        analysis_kind = coalesce(analysis_history.analysis_kind, excluded.analysis_kind),
        updated_at = now();
    `
    return record.serverJobId
  }
  if (tx) return write(tx)
  return (await withHistoryStore(write)) ?? record.serverJobId
}

export const persistAnalysisStatus = async (
  record: AnalysisStatusRecord,
  requirePersistence = false,
  workerAttempt?: number,
  leaseToken?: string | null,
): Promise<void> => {
  const summaryJson = record.status.summary ? JSON.stringify(record.status.summary) : null
  const statusJson = JSON.stringify(record.status)
  const errorCode = record.status.error_code ?? (record.status.error ? 'ANALYSIS_FAILED' : null)
  const completedAt = record.status.complete ? new Date().toISOString() : null
  const summary = record.status.summary as {
    findings?: unknown
    shot_events?: unknown
  } | null
  const shouldPersistFindings = Boolean(record.status.complete && Array.isArray(summary?.findings))

  const persist = async (db: SQL) =>
    db.begin(async (tx) => {
      // A cancelled analysis stays cancelled: late worker completions must not
      // resurrect it (cancellation is an explicit terminal state).
      const existing = await tx<
        { complete: boolean; error_code: string | null; unchanged: boolean }[]
      >`
      select complete, error_code,
        (status_json = ${statusJson}::text::jsonb
          and engine_job_id = ${record.engineJobId}
          and (session_token is not null or ${record.sessionToken}::text is null)
          and (player_index is not null or ${record.playerIndex}::integer is null)
          and (model is not null or ${record.model}::text is null)
          and (requested_by is not null or ${record.requestedBy || null}::text is null)) as unchanged
      from analysis_history
      where server_job_id = ${record.serverJobId}
      limit 1 for update;
    `
      if (!existing?.[0]) {
        const removed = await tx`
          select key from server_jobs
          where kind = 'analysis' and key = ${record.serverJobId} and status = 'cancelled';
        `
        if (removed.length) return
      }
      if (existing?.[0]?.complete && existing[0].error_code === 'ANALYSIS_CANCELLED') {
        return
      }

      if (workerAttempt !== undefined) {
        const [claim] = await tx`
          select key from server_jobs where kind = 'analysis' and key = ${record.serverJobId}
            and status = 'processing' and attempts = ${workerAttempt}
            and lease_token is not distinct from ${leaseToken ?? null}::text
            and lease_expires_at > now()
          for update;
        `
        if (!claim) throw new Error('Analysis queue claim expired.')
      }
      if (existing?.[0]?.complete && !existing[0].error_code && !record.status.complete) {
        return
      }

      // Browser polls often observe the same stage for several seconds. Avoid
      // rewriting status JSON, findings and stage history for identical snapshots.
      // The worker still fences and persists its authoritative terminal result.
      if (workerAttempt === undefined && existing?.[0]?.unchanged) return

      await tx`
      insert into analysis_history (
        server_job_id,
        engine_job_id,
        session_token,
        player_index,
        model,
        stage,
        stage_name,
        progress,
        complete,
        video_ready,
        summary_json,
        status_json,
        error_code,
        error_message,
        requested_by,
        last_polled_at,
        completed_at,
        updated_at
      ) values (
        ${record.serverJobId},
        ${record.engineJobId},
        ${record.sessionToken},
        ${record.playerIndex},
        ${record.model},
        ${record.status.stage},
        ${record.status.stage_name},
        ${record.status.progress},
        ${record.status.complete},
        ${record.status.video_ready},
        ${summaryJson}::text::jsonb,
        ${statusJson}::text::jsonb,
        ${errorCode},
        ${record.status.error},
        ${record.requestedBy || null},
        now(),
        ${completedAt},
        now()
      )
      on conflict (server_job_id) do update set
        engine_job_id = excluded.engine_job_id,
        session_token = coalesce(analysis_history.session_token, excluded.session_token),
        player_index = coalesce(analysis_history.player_index, excluded.player_index),
        model = coalesce(analysis_history.model, excluded.model),
        stage = excluded.stage,
        stage_name = excluded.stage_name,
        progress = excluded.progress,
        complete = excluded.complete,
        video_ready = excluded.video_ready,
        summary_json = excluded.summary_json,
        status_json = excluded.status_json,
        error_code = excluded.error_code,
        error_message = excluded.error_message,
        requested_by = coalesce(analysis_history.requested_by, excluded.requested_by),
        last_polled_at = now(),
        completed_at = coalesce(analysis_history.completed_at, excluded.completed_at),
        updated_at = now();
    `

      // Findings are final only on completion — persist them once (replace any
      // prior rows for idempotency across the worker + poll double-persist).
      if (shouldPersistFindings) {
        await persistFindings(
          record.serverJobId,
          summary?.findings as FindingRecord[],
          tx as unknown as SQL,
        )
        // Materialize the event timeline for trend queries (§26).
        const owner = await getAnalysisOwner(record.serverJobId, tx as unknown as SQL)
        await persistPlayerEvents(
          record.serverJobId,
          owner?.auth0_id ?? null,
          owner?.student_id ?? null,
          Array.isArray(summary?.shot_events)
            ? (summary?.shot_events as Array<Record<string, unknown>>)
            : [],
          tx as unknown as SQL,
        )
      }

      // Internal stage history (§13): append only on transition, not per poll.
      const last = await tx<{ stage: number | null }[]>`
      select stage from analysis_stages
      where server_job_id = ${record.serverJobId}
      order by created_at desc limit 1;
    `
      if (!last?.[0] || last[0].stage !== record.status.stage) {
        await tx`
        insert into analysis_stages (server_job_id, stage, stage_name)
        values (${record.serverJobId}, ${record.status.stage}, ${record.status.stage_name});
      `
      }
      return true
    })

  const persisted = requirePersistence
    ? await withHistoryStoreOrThrow(persist)
    : await withHistoryStore(persist)

  try {
    if (
      persisted &&
      record.status.complete &&
      record.status.summary &&
      typeof record.status.summary === 'object'
    ) {
      const telemetry = inspectDrillCards(record.status.summary)
      logEvent('info', 'analysis_summary_drill_cards', {
        jobId: record.serverJobId,
        ...telemetry,
      })
    }
  } catch {
    // observe-only telemetry; never block persistence
  }
}

export const cancelAnalysis = async (
  auth0Id: string | null,
  serverJobId: string,
  scope?: { studentId: string; requestedBy: string },
): Promise<string | null> =>
  withTransaction(async (tx) => {
    const [analysis] = await tx<{ engine_job_id: string }[]>`
      update analysis_history
      set stage = -1, stage_name = 'Cancelled', complete = true, video_ready = false,
          summary_json = null, error_code = 'ANALYSIS_CANCELLED',
          error_message = 'Analysis cancelled.', completed_at = now(), updated_at = now(),
          status_json = jsonb_build_object(
            'stage', -1, 'stage_name', 'Cancelled', 'progress', coalesce(progress, 0),
            'complete', true, 'video_ready', false, 'summary', null,
            'error', 'Analysis cancelled.', 'error_code', 'ANALYSIS_CANCELLED', 'retryable', false
          )
      where auth0_id is not distinct from ${auth0Id}::text and server_job_id = ${serverJobId} and not complete
        and (${auth0Id}::text is not null or (requested_by is null and student_id is null))
        and (${scope?.studentId ?? null}::uuid is null or student_id = ${scope?.studentId ?? null}::uuid)
        and (${scope?.requestedBy ?? null}::text is null or requested_by = ${scope?.requestedBy ?? null}::text)
      returning engine_job_id;
    `
    if (!analysis) return null
    await stopAnalysisJob(tx, serverJobId, analysis.engine_job_id, false)
    await tx`
      insert into analysis_stages (server_job_id, stage, stage_name)
      values (${serverJobId}, -1, 'Cancelled');
    `
    return analysis.engine_job_id
  })

export const deleteAnalysis = async (auth0Id: string, serverJobId: string): Promise<boolean> =>
  withTransaction(async (tx) => {
    const [owned] = await tx<{ engine_job_id: string }[]>`
      select engine_job_id from analysis_history
      where auth0_id = ${auth0Id} and server_job_id = ${serverJobId}
      for update;
    `
    if (!owned) return false
    await stopAnalysisJob(tx, serverJobId, owned.engine_job_id, true)
    await removeAnalysisDerivedRows(tx, [serverJobId])
    await tx`delete from analysis_history where server_job_id = ${serverJobId};`
    return true
  })

// ── Analysis policy lives in ./analysisPolicy ────────────────────────────────
// Quota, tier, usage, and retention behaviour moved out of the persistence
// seam; re-exported here so existing importers keep working during migration.
export {
  checkOrgDailyQuota,
  countTodayOrgAnalyses,
  getOrgTier,
  getTodayUsage,
  orgDailyAnalysisLimit,
  pruneRetention,
  recordUsage,
  retentionDays,
  type OrgTier,
} from './analysisPolicy'

export const markAnalysisDownloaded = async (serverJobId: string): Promise<void> => {
  await withHistoryStore(async (db) => {
    await db`
      update analysis_history
      set
        download_count = download_count + 1,
        last_downloaded_at = now(),
        updated_at = now()
      where server_job_id = ${serverJobId};
    `
  })
}

export const updateAnalysisDisplayName = async (
  auth0Id: string,
  serverJobId: string,
  displayName: string,
): Promise<DashboardAnalysis | null> => {
  return withHistoryStore(async (db) => {
    const rows = await db<DashboardAnalysis[]>`
      update analysis_history
      set display_name = ${displayName || null}, updated_at = now()
      where server_job_id = ${serverJobId}
        and auth0_id = ${auth0Id}
      returning *;
    `
    return rows?.[0] ?? null
  })
}

export const linkAnalysisToStudent = async (
  auth0Id: string,
  serverJobId: string,
  studentId: string | null,
): Promise<DashboardAnalysis | null> => {
  return withHistoryStore(async (db) => {
    const rows = await db<DashboardAnalysis[]>`
      update analysis_history
      set student_id = ${studentId ?? null}, updated_at = now()
      where server_job_id = ${serverJobId}
        and auth0_id = ${auth0Id}
      returning *;
    `
    return rows?.[0] ?? null
  })
}

export type DashboardAnalysis = {
  server_job_id: string
  auth0_id: string
  engine_job_id: string
  session_token: string | null
  player_index: number | null
  model: string
  stage: number | null
  stage_name: string | null
  progress: number | null
  complete: boolean
  video_ready: boolean
  summary_json: Record<string, unknown> | null
  error_code: string | null
  error_message: string | null
  requested_at: string
  completed_at: string | null
  download_count: number
  display_name: string | null
  requested_by: string | null
  file_name: string | null
  file_size_bytes: number | null
  player_count: number | null
  student_id: string | null
  video_key: string | null
  reanalyzed_from_job_id: string | null
  analysis_kind: string | null
  unreviewed_findings?: number
}

export type DashboardStats = {
  total_analyses: number
  completed_analyses: number
  in_progress_analyses: number
  failed_analyses: number
  total_downloads: number
}

export type AnalysisListStatus = 'complete' | 'failed' | 'active'

export type GetUserAnalysesOpts = {
  unlinked?: boolean
  q?: string
  status?: AnalysisListStatus
  sport?: string
  dateFrom?: string
  dateTo?: string
  scopeTeamIds?: string[] | null
}

export const getUserAnalyses = async (
  auth0Id: string,
  limit = 20,
  offset = 0,
  opts: GetUserAnalysesOpts = {},
): Promise<{ analyses: DashboardAnalysis[]; total: number }> => {
  return (
    (await withHistoryStore(async (db) => {
      const unlinkedFilter = opts.unlinked ? db`and a.student_id is null` : db``
      const q = typeof opts.q === 'string' ? opts.q.trim().slice(0, 120) : ''
      const qFilter = q
        ? db`and (a.display_name ilike ${'%' + q + '%'} or a.file_name ilike ${'%' + q + '%'})`
        : db``
      const status = opts.status
      const statusFilter =
        status === 'complete'
          ? db`and a.complete = true and a.error_code is null`
          : status === 'failed'
            ? db`and a.error_code is not null`
            : status === 'active'
              ? db`and a.complete = false and a.error_code is null`
              : db``
      const sport = typeof opts.sport === 'string' ? opts.sport.trim().slice(0, 64) : ''
      const sportFilter = sport ? db`and a.summary_json->>'sport' = ${sport}` : db``
      const dateFrom =
        typeof opts.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.dateFrom)
          ? opts.dateFrom
          : ''
      const dateTo =
        typeof opts.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.dateTo)
          ? opts.dateTo
          : ''
      const dateFromFilter = dateFrom ? db`and a.requested_at >= ${dateFrom}::date` : db``
      const dateToFilter = dateTo
        ? db`and a.requested_at < (${dateTo}::date + interval '1 day')`
        : db``
      const scopeFilter =
        opts.scopeTeamIds === null || opts.scopeTeamIds === undefined
          ? db``
          : db`and exists (
        select 1 from students st where st.id = a.student_id and st.auth0_id = a.auth0_id and st.team_id = any(${opts.scopeTeamIds}::uuid[])
      )`
      const where = db`where a.auth0_id = ${auth0Id} ${unlinkedFilter} ${qFilter} ${statusFilter} ${sportFilter} ${dateFromFilter} ${dateToFilter} ${scopeFilter}`
      const [rows, countRows] = await Promise.all([
        db<DashboardAnalysis[]>`
          select ${db.unsafe(ANALYSES_SELECT_COLUMNS)},
            (select count(*)::int from findings f
              where f.server_job_id = a.server_job_id and f.review_state in ('auto', 'needs_review')
              and not exists (select 1 from coach_finding_reviews r where r.server_job_id = f.server_job_id and r.finding_id = f.id)) as unreviewed_findings
          from analysis_history a
          left join video_conversations v on a.session_token = v.session_token
          ${where}
          order by a.requested_at desc
          limit ${limit} offset ${offset};
        `,
        db<{ total: number | string }[]>`
          select count(*)::int as total
          from analysis_history a
          ${where};
        `,
      ])
      return { analyses: rows ?? [], total: Number(countRows?.[0]?.total ?? 0) }
    })) ?? { analyses: [], total: 0 }
  )
}

export const getUserAnalysisById = async (
  auth0Id: string,
  serverJobId: string,
): Promise<DashboardAnalysis | null> => {
  return withHistoryStore(async (db) => {
    const rows = await db<DashboardAnalysis[]>`
      select ${db.unsafe(ANALYSES_SELECT_COLUMNS)}
      from analysis_history a
      left join video_conversations v on a.session_token = v.session_token
      where a.auth0_id = ${auth0Id} and a.server_job_id = ${serverJobId}
      limit 1;
    `
    return rows?.[0] ?? null
  })
}

const readAnalysisByServerJobId = async (
  db: SQL,
  serverJobId: string,
): Promise<DashboardAnalysis | null> => {
  const rows = await db<DashboardAnalysis[]>`
    select ${db.unsafe(ANALYSES_SELECT_COLUMNS)}
    from analysis_history a
    left join video_conversations v on a.session_token = v.session_token
    where a.server_job_id = ${serverJobId}
    limit 1;
  `
  return rows?.[0] ?? null
}

/** Best-effort lookup: database failures collapse to null. */
export const getAnalysisByServerJobId = async (
  serverJobId: string,
): Promise<DashboardAnalysis | null> => {
  return withHistoryStore((db) => readAnalysisByServerJobId(db, serverJobId))
}

/** Strict lookup: throws when the database is unavailable. Reserve 404 for absence. */
export const getAnalysisByServerJobIdStrict = async (
  serverJobId: string,
): Promise<DashboardAnalysis | null> => {
  return withHistoryStoreOrThrow((db) => readAnalysisByServerJobId(db, serverJobId))
}

/** Owner + requested-by + student for a job, without the heavy summary payload.
/// Used on hot paths (status polls, event materialization). */
export const getAnalysisOwner = async (
  serverJobId: string,
  dbOrTx?: SQL,
): Promise<{
  auth0_id: string | null
  requested_by: string | null
  student_id: string | null
} | null> => {
  const run = async (db: SQL) => {
    const rows = await db<
      {
        auth0_id: string | null
        requested_by: string | null
        student_id: string | null
      }[]
    >`
      select auth0_id, requested_by, student_id from analysis_history
      where server_job_id = ${serverJobId}
      limit 1;
    `
    return rows?.[0] ?? null
  }
  if (dbOrTx) return run(dbOrTx)
  return withHistoryStore(run)
}

export const getUserStats = async (
  auth0Id: string,
  scopeTeamIds?: string[] | null,
): Promise<DashboardStats> => {
  return (
    (await withHistoryStore(async (db) => {
      const rows = await db<DashboardStats[]>`
      select
        count(*)::int as total_analyses,
        count(*) filter (where complete = true)::int as completed_analyses,
        count(*) filter (where complete = false and error_code is null)::int as in_progress_analyses,
        count(*) filter (where error_code is not null)::int as failed_analyses,
        coalesce(sum(download_count), 0)::int as total_downloads
      from analysis_history a
      where auth0_id = ${auth0Id}
        and (${scopeTeamIds === null || scopeTeamIds === undefined} or exists (
          select 1 from students st where st.id = a.student_id and st.auth0_id = a.auth0_id and st.team_id = any(${scopeTeamIds ?? []}::uuid[])
        ));
    `
      return (
        rows?.[0] ?? {
          total_analyses: 0,
          completed_analyses: 0,
          in_progress_analyses: 0,
          failed_analyses: 0,
          total_downloads: 0,
        }
      )
    })) ?? {
      total_analyses: 0,
      completed_analyses: 0,
      in_progress_analyses: 0,
      failed_analyses: 0,
      total_downloads: 0,
    }
  )
}

// ── Chat Messages ────────────────────────────────────────────────────────────

export type AnalysisStageEntry = {
  stage: number | null
  stage_name: string | null
  created_at: string
}

/** Internal stage history for one analysis (debugging, §13/§32). */

export const getAnalysisStages = async (
  auth0Id: string,
  serverJobId: string,
): Promise<AnalysisStageEntry[]> => {
  return (
    (await withHistoryStore(async (db) => {
      const rows = await db<AnalysisStageEntry[]>`
      select s.stage, s.stage_name, s.created_at
      from analysis_stages s
      join analysis_history a on a.server_job_id = s.server_job_id
      where a.auth0_id = ${auth0Id} and s.server_job_id = ${serverJobId}
      order by s.created_at asc;
    `
      return rows ?? []
    })) ?? []
  )
}
