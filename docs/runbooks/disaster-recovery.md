# Disaster recovery checklist

Status: isolated local database/media recovery and managed Neon staging snapshot restore passed on 29 December 2026. Hosted bucket recovery, production PITR and measured recovery objectives remain open. See [verification evidence](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md). Companion docs: [BACKUP_RESTORE.md](../BACKUP_RESTORE.md),
[rollback.md](rollback.md), [capacity.md](capacity.md).

CI note: the `postgres` job performs a `pg_dump -Fc` → restore into a fresh
database → `verifyMigration.ts` rehearsal on every run. Production PITR and hosted object-storage recovery still require the manual drill below.

## 1. Recovery objectives (proposed, confirm with product)

| Tier                               | Data                                                                        | RPO target                                                      | RTO target | Mechanism                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------ |
| Postgres (Neon/Supabase)           | accounts, orgs, analyses, findings, jobs, outbox, rate-limit buckets, audit | ≤ 15 min (provider PITR), or ≤ 24 h if only daily backups       | ≤ 2 h      | Provider PITR/branch/backup restore; `server/migrations` reapplied via boot                |
| Engine state (SQLite + local disk) | queued/running jobs, events, artifact registry                              | Best effort; recover from Postgres `server_jobs` + raw uploads  | ≤ 4 h      | Persistent disk snapshot (paid instance) or re-enqueue from Postgres; engine boot recovery |
| Engine/S3 media                    | raw uploads, results, clips artifacts                                       | Match configured bucket versioning/retention                    | ≤ 4 h      | S3 versioning/replication or engine disk snapshot; artifacts verified by sha256            |
| Web                                | stateless                                                                   | N/A                                                             | ≤ 30 min   | Redeploy prior good Vercel deployment                                                      |
| Secrets/config                     | env vars in Vercel/Render/GitHub                                            | Current values escrowed in provider dashboards/password manager | ≤ 1 h      | Provider env restore; see [secrets-rotation.md](secrets-rotation.md)                       |

## 2. Data stores and ownership

- **Postgres**: single source of truth for tenants, analyses, durable job
  queue (`server_jobs`, `job_attempts`, `job_events`), outbox
  (`outbox_events`), share tokens, AI report jobs, privacy requests, usage,
  audit, org data. Schema version tracked in `coachxyz_schema_meta.version`
  and ordered migrations in `coachxyz_ddl_migrations` (currently schema 6).
- **Engine SQLite** (`ENGINE_DATA_DIR` / `DATA_DIR/db.sqlite`): engine jobs,
  events, sessions, upload intents, `job_artifacts` registry. Recoverable
  from Postgres jobs + storage for most flows; job event/audit history on the
  engine is lost if the disk is lost.
- **Object storage** (local disk or S3-compatible): `raw/...` uploads and
  `results/<job>/...` artifacts. Database backups never cover media.
- **Secrets**: platform envs only; never in repo or runbooks.

## 3. Loss scenarios and recovery order

### 3.1 Database corruption / bad migration

1. Stop deploys and writes if possible; capture `/health/deep`, logs and the
   current schema version. Do not hand-edit schema to bypass the downgrade
   guard.
2. Restore latest known-good backup/PITR to a **new isolated branch**. Do not
   overwrite the damaged source until verification succeeds.
3. Verify restored metadata: `coachxyz_schema_meta.version`,
   `coachxyz_ddl_migrations` rows, row counts for `analysis_history`,
   `coach_users`, `server_jobs`, `outbox_events`, and apply pending migrations
   by booting a server pointed at the branch.
4. Run smoke (`cd server && bun run smoke` with service token) and spot-check
   sign-in, one analysis detail, one queue claim.
5. Repoint `DATABASE_URL` to the recovery branch, deploy, verify
   `/health/deep` and queue drain. Reconcile writes made after backup if any.

### 3.2 Engine/disk loss or storage outage

1. If the engine disk is lost, boot a fresh engine with empty `DATA_DIR` (or
   restore S3 backing data) and confirm `/health/deep` (pose model ready).
2. Reconcile `server_jobs`: running jobs are reclaimed/failed by the stuck
   recovery sweep; queued analyses retry by re-calling the engine if the
   source `video_key` object still exists. Analyses whose source media is
   gone fail permanently with a clear error; mark affected users if needed.
3. Run artifact reconciliation in preview before deleting: engine maintenance
   `artifacts.reconcile(preview=True)` logs missing/orphaned registry rows;
   `GET /jobs/{id}/artifacts?verify=true` checks checksums for sampled jobs.
4. Restore media from bucket versioning/backups; verify checksum/size, then
   enable normal retention apply mode.
5. Confirm queue drains, a fresh upload→analysis→download works, and existing
   artifact downloads succeed or surface `artifact.missing` clearly.

### 3.3 Provider outage (Render/Vercel/Auth0/Neon/Resend/Gemini/S3)

- **Render/Vercel**: redeploy last recorded good revision (see
  [rollback.md](rollback.md)); DB schema newer than code is refused by design.
- **Auth0**: sign-in unavailable; existing sessions may continue until expiry.
  Do not disable the identity boundary; wait/restore provider.
- **Neon/Supabase**: server `/health/deep` degrades/503; queue pauses.
  Follow 3.1 if data loss; otherwise wait for provider recovery and confirm
  backoff loops recover without restart.
- **Resend**: invites/reports fail with provider errors; email endpoint
  returns structured failure. Analysis queue unaffected.
- **Gemini**: engine completes with measured-coaching fallback/degrades; quotas
  and `GEMINI_MIN_INTERVAL_S` protect capacity. No data loss.
- **S3/R2**: uploads/downloads fail; server/engine surface errors. Restore
  bucket/permissions and re-verify artifact checksums.

## 4. Quarterly recovery drill (mandatory)

Run on an isolated branch/database and record results in
[BACKUP_RESTORE.md](../BACKUP_RESTORE.md) Drill log:

1. Restore managed Postgres backup/PITR to a new branch; record backup
   timestamp, restore duration and row-count spot checks.
2. Boot server against restored DB; confirm schema version/migrations and run
   `cd server && bun run smoke` plus `/health/deep`.
3. Restore a sample of raw/results objects from versioning/backup; verify one
   download and `?verify=true` artifact checksums.
4. Rebuild an engine from its SQLite disk snapshot or restore the dedicated
   PostgreSQL engine-state schema and shared objects. Confirm boot recovery,
   stale-lease reclamation in shared mode, and one synthetic analysis end-to-end.
5. Time each step against RTO; record gaps and remediation owners here.

## 5. Known gaps (must be closed before production claim)

- [ ] Managed Postgres backup/PITR restore rehearsed on the actual
      Neon/Supabase project branch (schedule drill dates and record here).
- [ ] Object storage versioning/replication and restore rehearsed for the
      configured bucket.
- [ ] Engine persistent disk snapshot/restore procedure for the paid Render
      instance rehearsed.
- [ ] Recovery of engine SQLite job history accepted as best-effort or backed
      up explicitly.
- [ ] Alerting on backup failure and `/health/deep` dependency loss configured
      in the chosen monitoring stack.

### Recovery evidence already available

- 2026-12-23/26: local Postgres 17/16 synthetic dump → restore drills passed
  (schema init, row checks, retention regression); see
  [BACKUP_RESTORE.md](../BACKUP_RESTORE.md).
- 2026-12-27: isolated managed Neon staging branch schema 3 → 5 upgrade with a
  pre-upgrade recovery branch, row counts preserved; see
  [hardening-verification.md](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md).

- 2026-12-29: schema 6 local backup/restore and shared engine/S3 artifact recovery passed. Neon staging snapshot restored into a separate branch with source counts preserved. See [release verification](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md).
