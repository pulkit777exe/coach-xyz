# Backup and restore

## What is backed up (and by whom)

| Data | Store | Backup mechanism |
|---|---|---|
| `analysis_history`, `findings`, `clips`, `player_events`, `chat_messages`, objectives/plans, seasons/matches, wellness, subscriptions, `audit_logs`, org tables, users | Configured PostgreSQL (`DATABASE_URL`) | Provider-plan-dependent backups and point-in-time recovery; confirm availability and retention with the operator |
| Server jobs, share tokens, AI-report jobs, privacy requests, daily analysis quotas | PostgreSQL (`server_jobs`, `share_tokens`, `ai_report_jobs`, `privacy_requests`, `usage_records`) | Durable rows; rate counters are instance-local by default or shared via PostgreSQL |
| Engine job/session state, source uploads, rendered videos | Engine SQLite or PostgreSQL and local persistent disk or S3-compatible object storage | Separate storage backup and restore; database backups do not cover engine media |

## Restore testing (do this quarterly — an untested backup is not a backup)

1. Restore the latest managed PostgreSQL backup to a **new isolated database or branch** using the configured provider’s backup interface.
2. Point a local server at the branch (`DATABASE_URL=<branch>`) and run:
   `cd server && bun test` — the DB-gated notification tests exercise live reads.
3. Spot-check: coach dashboard history, one analysis detail, findings trends.
4. Record the result (date, backup id, branch, tester) in the ops log.

## Drill log

| Date | Source | Method | Result | Tester |
|---|---|---|---|---|
| 2026-12-23 | Local Postgres 17 test database (shipped schema + academy fixtures) | `pg_dump` → new database → `psql` restore → server `ensureInitialized()` + row checks | **Passed**: `schema_version=1`, `analysis_history=7`, `coach_users=8`, `server_jobs=6`; the app booted against the restored copy | Phase 2 audit |

This historical drill proves local dump/restore and application boot on that restored schema. The later managed Neon staging snapshot restore is recorded below.

## Retention

The server defaults to `RETENTION_MODE=preview`. Scheduled cleanup logs
`retention_result` with the policy, mode and candidate count. `disabled` skips
the policies and `apply` changes at most `RETENTION_BATCH_SIZE` rows per policy
per invocation (default 500). Expired share links still fail access checks
while their records await cleanup. Audit cleanup additionally requires
`AUDIT_PRUNE_ENABLED=true`.

Before switching to apply:

1. Record the effective retention settings and inspect the preview counts.
2. Export the database using an authorized, encrypted backup location. Restore
   to an isolated database and verify application reads and row counts.
3. Verify the engine's storage backup and confirm its object lifecycle matches
   the intended policy. Database backups alone cannot restore video files.
4. Enable apply with a small batch size. Check each policy's result and the
   cancellation backlog before increasing the batch size.
5. If unexpected candidates appear, switch to disabled, investigate and restore
   affected data through the verified recovery procedure.

Analysis history retention protects active jobs and queues engine artifact
deletion. A cancellation stays pending until the engine confirms the operation.
The engine has its own `ENGINE_RETENTION_MODE` (default apply to preserve the
existing disk lifecycle, also accepts preview or disabled). The engine's scan
session TTL defaults to six hours from session creation. Result retention
defaults to 30 days. Retired raw objects remain until the last engine job
reference disappears. Analysis summaries can outlive the media.


## What this does NOT cover (explicit gaps)

- Cross-region copies and backup geography require verification against the configured provider.
- Rate-limit counters: in-process per instance; a restart resets them. For multi-instance deployments configure `RATE_LIMIT_BACKEND=postgres`.
- In-flight job rows: `server_jobs` is durable, but a job lost mid-engine-call is
  re-claimed by `reclaimStuckJobs` (attempts left) or failed by `failStuckJobs`;
  the analysis is reproducible from the source video.
- Object storage versioning and hosted recovery — direct S3-compatible uploads are implemented and tested locally; verify provider retention and recovery settings.

### Local retention regression, 2026-12-26

A fresh PostgreSQL 16 container exercised all ten server retention policies
using synthetic rows. A custom-format dump was restored into a separate
database in the same disposable container. Restored checks returned one
protected active analysis and two pending cancellation rows. Hosted object recovery and production PITR require a separate rehearsal.


### Schema version 3 restore, 2026-12-27

A fresh PostgreSQL 16 synthetic fixture database was exported in custom
format and restored to a second database. The restored metadata reported
schema version 3, nine analysis history rows, and one synthetic privacy
request. The backup and restore commands used only the local test container.
This does not establish managed-provider backup recovery or object restoration.

### Schema 6 and managed staging recovery, 2026-12-29

Local schema 6 restore and shared engine/S3 artifact recovery passed. The managed Neon staging snapshot was restored to an independent branch with matching counts for 33 public tables, 1 user, 3 organizations and 1 analysis. The parent remained intact. Production PITR and hosted object recovery still require their own drills. See [hardening verification](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md).
