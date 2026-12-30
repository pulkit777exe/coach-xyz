# Schema integrity, ownership audit and expand/contract procedure

Status: ownership/FK audit and index review documented 2026-12-28
(Architecture V2 Phase 3). `SCHEMA_VERSION = 6` with migrations `0001`–`0004`.

## Current schema ownership model

Postgres is the tenant source of truth (`server/src/lib/dbSchema.ts`,
`server/migrations/`). The baseline `0001` is frozen from `SCHEMA_LEVELS`;
numbered migrations `0002+` are additive and applied in order under an
advisory lock by `ensureInitialized()` with checksums in
`coachxyz_ddl_migrations`. `coachxyz_schema_meta.version` is the downgrade
guard: an older build refuses to run against a newer version
(`SchemaTooNewError`).

### Tenant/ownership model

- Organization-owned rows carry `org_auth0_id` (or `auth0_id` for the owning
  coach account). Cross-org isolation is enforced by the server permission
  resolver (`authorizeOrg`/`resolveCaller`), not by Postgres RLS.
- Student-owned rows use `students.id` UUID with `auth0_id` as the owning
  coach. Existing FK coverage:
  - `attendance.student_id → students(id) ON DELETE CASCADE`
  - `performance_metrics.student_id → students(id) ON DELETE CASCADE`
  - `coach_reports.student_id → students(id) ON DELETE SET NULL`
  - `coach_finding_reviews.server_job_id → analysis_history(server_job_id) ON DELETE CASCADE`
  - `team_memberships.team_id → teams(id) ON DELETE CASCADE`
- Many older tables (`clips`, `chat_messages`, `findings`, `analysis_history`,
  `server_jobs`, `audit_logs`, `share_tokens`, `wellness_checkins`, org entity
  tables, etc.) reference by text/UUID without FK constraints because they
  predate FK enforcement, external engine IDs are not always durable rows, and
  retention deletes jobs independently. Do not add FKs blindly: first run the
  orphan audit below on a production copy.

### Orphan / ownership audit (read-only; run before any FK or backfill work)

Run on a restored production copy and record counts per query:

```sql
-- Rows whose owning student no longer exists or belongs to another coach.
select count(*) from attendance a
left join students s on s.id = a.student_id
where s.id is null or s.auth0_id <> a.auth0_id;

select count(*) from performance_metrics p
left join students s on s.id = p.student_id
where s.id is null or s.auth0_id <> p.auth0_id;

select count(*) from coach_reports r
left join students s on s.id = r.student_id
where r.student_id is not null and (s.id is null or s.auth0_id <> r.auth0_id);

-- Cross-tenant references via non-FK text columns.
select count(*) from clips c
left join analysis_history h on h.server_job_id = c.server_job_id
where h.server_job_id is null;

select count(*) from findings f
left join analysis_history h on h.server_job_id = f.server_job_id
where h.server_job_id is null;

select count(*) from chat_messages m
left join analysis_history h on h.server_job_id = m.server_job_id
where h.server_job_id is null;

select count(*) from team_memberships tm
left join teams t on t.id = tm.team_id
left join students s on s.id = tm.student_id
where t.id is null or (tm.student_id is not null and s.id is null);

-- Durable execution rows left without a job.
select count(*) from job_attempts a
left join server_jobs j on j.kind = a.job_kind and j.key = a.job_key
where j.key is null;

select count(*) from job_events e
left join server_jobs j on j.kind = e.job_kind and j.key = e.job_key
where j.key is null;

-- Duplicate idempotency keys across callers (should be 0 via partial unique).
select count(*) from (
  select coalesce(auth0_id, client_ip, 'anonymous') owner,
         coalesce(requested_by, '') actor, idempotency_key
  from analysis_history
  where idempotency_key is not null
  group by 1, 2, 3 having count(*) > 1
) dup;
```

If orphan counts are non-zero, fix by deliberate backfill/quarantine SQL in an
approved migration before adding the constraint; never delete user rows
without a product/retention decision.

### Index review (migration 0004)

`0004_query_indexes_and_ownership_indexes.sql` adds additive composite indexes
matching hot reads and maintenance predicates without changing columns:
chat page reads `(server_job_id, auth0_id, created_at)`, owner analysis
history `(auth0_id, requested_at desc)` and per-student slice, unread
notifications, report list, clips/findings per job, wellness series, share
revocation lookup, and active processing leases `server_jobs(lease_expires_at)
where status='processing'`. Existing unique constraints already index
org members, attendance, performance metrics, outbox dedupe keys and job
attempts; do not duplicate them.

### Expand/contract procedure (future destructive changes)

1. **Expand:** add nullable/defaulted columns, tables or indexes in a new
   numbered migration; bump `SCHEMA_VERSION`; no reads depend on them yet.
2. **Dual-write/backfill:** deploy code that writes both old and new shapes and
   reads tolerantly; backfill existing rows in bounded batches keyed by id,
   with progress/verification queries and a recorded marker row in
   `coachxyz_schema_migrations` if one-shot.
3. **Cutover:** one release later make reads prefer the new shape; keep the
   old write for rollback.
4. **Contract:** after the rollback horizon, drop the old column/constraint in
   a further migration and remove dead code/env in the same PR.
5. **Verification:** fresh-Postgres migration test (`server/tests/migrations.test.ts`
   plus `bun test tests/academyPostgres.test.ts` in CI), backup/restore check
   before running on hosted branches, and upgrade from the previous schema
   version on a branch copy.

## Explicit migration and read-only application verification

For an isolated rehearsal or approved schema rollout, supply the migration-role
connection through `DATABASE_URL` and run `cd server && SCHEMA_MIGRATION_MODE=apply
bun run migrate`. This applies the existing ordered migration ledger and legacy
share-token backfill. Then use the runtime-role connection and
`SCHEMA_MIGRATION_MODE=verify bun run migrate`. Verify performs only reads in a
read-only transaction, requires the exact schema version and matching migration
checksums, and refuses pending or unknown migrations and incomplete token
backfills. Set `SCHEMA_MIGRATION_MODE=verify` on the application after successful
verification. Application startup will fail if verification fails.

The default `apply` mode preserves the existing local and deployment bootstrap
workflow. Switch deployed instances to verify mode after separate migration-role
credentials and grants have been rehearsed. Both modes reject altered or unknown
ledger entries. For rollback, follow the schema compatibility and restoration
procedure above.
