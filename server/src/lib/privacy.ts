import { withHistoryStoreOrThrow, withTransaction } from './historyStore'
import { getUserByAuth0Id } from './users'

export const PRIVACY_REQUEST_KINDS = [
  'access',
  'correction',
  'deletion',
  'processing_preferences',
] as const
export type PrivacyRequestKind = (typeof PRIVACY_REQUEST_KINDS)[number]
export type PrivacyRequest = {
  id: string
  kind: PrivacyRequestKind
  status: 'pending' | 'in_review' | 'completed' | 'declined'
  created_at: string
  updated_at: string
}

export const listPrivacyRequests = async (accountId: string): Promise<PrivacyRequest[]> =>
  withHistoryStoreOrThrow(
    (db) => db<PrivacyRequest[]>`
    select id, kind, status, created_at, updated_at from privacy_requests
    where account_auth0_id = ${accountId} order by created_at desc limit 100;
  `,
  )

export const submitPrivacyRequest = async (accountId: string, kind: PrivacyRequestKind) =>
  withTransaction(async (db) => {
    const [request] = await db<PrivacyRequest[]>`
      insert into privacy_requests (account_auth0_id, kind)
      values (${accountId}, ${kind})
      on conflict (account_auth0_id, kind) where status in ('pending', 'in_review')
      do nothing returning id, kind, status, created_at, updated_at;
    `
    if (request) return { request, created: true }
    const [existing] = await db<PrivacyRequest[]>`
      select id, kind, status, created_at, updated_at from privacy_requests
      where account_auth0_id = ${accountId} and kind = ${kind}
      and status in ('pending', 'in_review') limit 1;
    `
    return existing ? { request: existing, created: false } : null
  })

const EXPORT_LIMIT = 500

/** A bounded personal export. Organization files, private coaching/medical
 * records, third-party contact details, and capability tokens are excluded.
 * A broader data request goes through the reviewed privacy-request workflow.
 */
export const exportPersonalData = async (verified: string) => {
  const account = await getUserByAuth0Id(verified)
  if (!account) return null
  const primary = account.auth0_id
  const aliases = [primary, ...(account.linked_auth0_ids ?? [])]
  const limit = EXPORT_LIMIT + 1
  return withTransaction(async (db) => {
    const memberships = await db`
      select org_auth0_id, role, status, created_at, updated_at from org_members
      where member_auth0_id = any(${aliases}::text[]) order by created_at desc limit ${limit};
    `
    const playerProfiles = await db`
      select id, auth0_id, left(full_name, 2048) as full_name, left(email, 2048) as email,
        left(phone, 2048) as phone, left(sport, 2048) as sport, left("position", 2048) as "position", jersey_number,
        date_of_birth, left(gender, 2048) as gender, status, joined_on, created_at, updated_at
      from students where account_auth0_id = ${primary} order by created_at desc limit ${limit};
    `
    const attendance = await db`
      select a.id, a.auth0_id, a.student_id, a.session_date, a.status, a.created_at, a.updated_at
      from attendance a join students s on s.id = a.student_id and s.auth0_id = a.auth0_id
      where s.account_auth0_id = ${primary} order by session_date desc limit ${limit};
    `
    const performance = await db`
      select p.id, p.auth0_id, p.student_id, left(p.metric_key, 2048) as metric_key, p.metric_value, left(p.unit, 2048) as unit, p.measured_at
      from performance_metrics p join students s on s.id = p.student_id and s.auth0_id = p.auth0_id
      where s.account_auth0_id = ${primary} order by measured_at desc limit ${limit};
    `
    const analyses = await db`
      select a.server_job_id, a.auth0_id, a.student_id, left(a.model, 2048) as model, left(a.display_name, 2048) as display_name, a.requested_at,
        a.completed_at, a.complete, a.video_ready, a.error_code
      from analysis_history a
      where (a.auth0_id = ${primary} and a.student_id is null)
        or exists (select 1 from students s where s.id = a.student_id and s.auth0_id = a.auth0_id
          and s.account_auth0_id = ${primary})
      order by requested_at desc limit ${limit};
    `
    const notifications = await db`
      select id, type, left(title, 2048) as title, left(body, 2048) as body, read, created_at from coach_notifications
      where auth0_id = any(${aliases}::text[]) order by created_at desc limit ${limit};
    `
    const requests = await db`
      select id, kind, status, created_at, updated_at from privacy_requests
      where account_auth0_id = ${primary} order by created_at desc limit ${limit};
    `
    const categories = {
      memberships,
      player_profiles: playerProfiles,
      attendance,
      performance,
      analyses,
      notifications,
      privacy_requests: requests,
    }
    return {
      exported_at: new Date().toISOString(),
      scope: 'basic_personal_records',
      text_field_character_limit: 2048,
      account: {
        auth0_id: account.auth0_id,
        email: account.email,
        name: account.name,
        nickname: account.nickname,
        picture: account.picture,
        email_verified: account.email_verified,
        linked_auth0_ids: account.linked_auth0_ids,
        role: account.role,
        created_at: account.created_at,
        updated_at: account.updated_at,
      },
      records: Object.fromEntries(
        Object.entries(categories).map(([name, rows]) => [name, rows.slice(0, EXPORT_LIMIT)]),
      ),
      truncated: Object.entries(categories)
        .filter(([, rows]) => rows.length > EXPORT_LIMIT)
        .map(([name]) => name),
    }
  })
}
