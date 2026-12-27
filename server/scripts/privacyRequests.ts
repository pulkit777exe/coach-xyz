// Operator review queue. This script never deletes account records or sends email.
import { withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { isUuid } from '../src/lib/orgRoute'

const [command, id, nextStatus] = process.argv.slice(2)
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')

if (command === 'list') {
  const rows = await withHistoryStoreOrThrow(
    (db) => db`
    select id, kind, status, created_at, updated_at from privacy_requests
    where status in ('pending', 'in_review') order by created_at limit 100;
  `,
  )
  console.log(JSON.stringify(rows, null, 2))
} else if (command === 'detail' && isUuid(id)) {
  const rows = await withHistoryStoreOrThrow(
    (db) => db`
    select r.id, r.kind, r.status, r.created_at, r.updated_at, r.reviewed_by,
      r.account_auth0_id, u.email, u.email_verified
    from privacy_requests r left join coach_users u on u.auth0_id = r.account_auth0_id
    where r.id = ${id};
  `,
  )
  console.log(JSON.stringify(rows, null, 2))
} else if (
  command === 'review' &&
  isUuid(id) &&
  ['in_review', 'completed', 'declined'].includes(nextStatus ?? '')
) {
  const operator = process.env.PRIVACY_REVIEW_OPERATOR?.trim()
  if (!operator) throw new Error('PRIVACY_REVIEW_OPERATOR is required')
  if (process.argv[5] !== '--apply') throw new Error('Add --apply to record the reviewed status')
  const rows = await withHistoryStoreOrThrow(
    (db) => db`
    update privacy_requests set status = ${nextStatus}, reviewed_by = ${operator}, updated_at = now()
    where id = ${id} and (
      (status = 'pending' and ${nextStatus} = 'in_review')
      or (status = 'in_review' and ${nextStatus} in ('completed','declined'))
    ) returning id, status, updated_at;
  `,
  )
  if (!rows.length) throw new Error('Request not found or invalid status transition')
  console.log(JSON.stringify(rows, null, 2))
} else {
  throw new Error(
    'Use list, detail <request-id>, or review <request-id> <in_review|completed|declined> --apply',
  )
}
