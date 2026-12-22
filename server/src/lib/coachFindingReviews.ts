import { withHistoryStoreOrThrow } from './historyStore'

export const saveCoachFindingReview = async (
  orgId: string,
  jobId: string,
  findingId: string,
  actor: string,
  state: 'approved' | 'flagged',
  correction: string | null,
) =>
  withHistoryStoreOrThrow(async (db) => {
    const rows = await db`
    insert into coach_finding_reviews (server_job_id, finding_id, review_state, correction, reviewed_by)
    select a.server_job_id, f.id, ${state}, ${correction}, ${actor}
    from analysis_history a join findings f on f.server_job_id = a.server_job_id
    where a.auth0_id = ${orgId} and a.server_job_id = ${jobId} and f.id = ${findingId}
      and a.complete and a.error_code is null
      and f.review_state in ('auto', 'needs_review')
    on conflict (server_job_id, finding_id) do nothing
    returning finding_id
  `
    return rows.length > 0
  })

export const applyCoachFindingReviews = async (
  jobId: string,
  summary: Record<string, unknown> | null,
) => {
  if (!summary || !Array.isArray(summary.findings)) return summary
  const rows = await withHistoryStoreOrThrow(
    (db) => db<{ finding_id: string; review_state: string; correction: string | null }[]>`
    select f.id as finding_id, coalesce(r.review_state, f.review_state) as review_state, r.correction
    from findings f left join coach_finding_reviews r on r.server_job_id = f.server_job_id and r.finding_id = f.id
    where f.server_job_id = ${jobId} and (r.finding_id is not null or f.review_state in ('approved', 'flagged'))
  `,
  )
  const reviews = new Map(rows.map((row) => [row.finding_id, row]))
  return {
    ...summary,
    findings: summary.findings.map((finding: Record<string, unknown>) => {
      const review = reviews.get(String(finding.id))
      return review
        ? { ...finding, review_state: review.review_state, coach_correction: review.correction }
        : finding
    }),
  }
}

export const findLegacyReviewTarget = async (orgId: string, findingId: string) =>
  withHistoryStoreOrThrow(async (db) => {
    const rows = await db<{ server_job_id: string; team_id: string | null }[]>`
    select a.server_job_id, st.team_id from findings f
    join analysis_history a on a.server_job_id = f.server_job_id
    left join students st on st.id = a.student_id and st.auth0_id = a.auth0_id
    where a.auth0_id = ${orgId} and f.id = ${findingId}
    limit 2
  `
    return rows.length === 1 ? rows[0] : null
  })
