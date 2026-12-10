// ── Org analysis queries ─────────────────────────────────────────────────────
// Analysis rows scoped to one student or to the latest scored sessions, used
// by report assembly and the player hub. Kept out of orgReports so report
// content can depend on them without a module cycle.
import { withHistoryStoreOrThrow } from './historyStore'
import { ANALYSES_SELECT_COLUMNS } from './analyses'
import type { DashboardAnalysis } from './analyses'

type OrgReadScope = { all: true } | { all: false; teamIds: string[] }

const scopedIds = (scope: OrgReadScope | undefined): string[] | null => {
  if (!scope || scope.all) return null
  const ids = scope.teamIds.filter((t) => t.length > 0)
  return ids.length > 0 ? ids : []
}
const isScoped = (scope: OrgReadScope | undefined): boolean => Boolean(scope && !scope.all)

export const getStudentAnalyses = async (
  auth0Id: string,
  studentId: string,
  limit = 200,
  scope?: OrgReadScope,
): Promise<DashboardAnalysis[]> => {
  const scoped = isScoped(scope)
  const scopeParam = scopedIds(scope)
  if (scoped && (scopeParam?.length ?? 0) === 0) return []

  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<DashboardAnalysis[]>`
      select ${db.unsafe(ANALYSES_SELECT_COLUMNS)}
      from analysis_history a
      left join video_conversations v on a.session_token = v.session_token
      where a.auth0_id = ${auth0Id} and a.student_id = ${studentId}
        and (
          not ${scoped}
          or exists (
            select 1 from students st
            where st.id = a.student_id and st.auth0_id = ${auth0Id}
              and st.team_id = any(${scopeParam}::uuid[])
          )
        )
      order by a.requested_at desc
      limit ${limit};
    `
    return rows ?? []
  })
}

export const listRecentAnalysisScores = async (
  auth0Id: string,
  limit = 20,
  scope?: OrgReadScope,
): Promise<DashboardAnalysis[]> => {
  const scoped = isScoped(scope)
  const scopeParam = scopedIds(scope)
  if (scoped && (scopeParam?.length ?? 0) === 0) return []

  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<DashboardAnalysis[]>`
      select ${db.unsafe(ANALYSES_SELECT_COLUMNS)}
      from analysis_history a
      left join video_conversations v on a.session_token = v.session_token
      where a.auth0_id = ${auth0Id}
        and a.complete = true
        and a.summary_json is not null
        and (a.summary_json->>'form_score') is not null
        and (
          not ${scoped}
          or exists (
            select 1 from students st
            where st.id = a.student_id and st.auth0_id = ${auth0Id}
              and st.team_id = any(${scopeParam}::uuid[])
          )
        )
      order by a.requested_at desc
      limit ${limit};
    `
    return rows ?? []
  })
}
