# Architecture V2 — Phase 0 Baseline and Reconciliation

Status: local Phase 0 performed 2026-12-27 on branch
`codex/production-hardening`, starting revision
`a0d5cb1d4af89d09a66321365b00167f4437abf0` (`chore(ci): patch tooling
advisories and pin maintained actions`). Hosted CI, provider dashboard
changes and production deployment were not performed.

This document supersedes the baseline snapshot in
`docs/TARGET_ARCHITECTURE_PLAN.md` (2026-10-11, 354 server / 180 web / 207
engine tests, and role/permission counts that have since changed). Keep the
older plan as history for its shipped-phase narrative; use the reconciliation
below for the V2 roadmap.

## 1. Reproduced baseline

Local tool versions: Bun 1.4.4, Node 24.22.1, Python 3.14.11 (engine venv
under `/tmp/opencode/engine-venv`). CI targets Node 22 and Python 3.12.

| Suite             | Command                                             | Result                                            |
| ----------------- | --------------------------------------------------- | ------------------------------------------------- |
| Server unit       | `cd server && DATABASE_URL= bun test`               | 592 pass, 42 DB-dependent skip, 0 fail (66 files) |
| Server types/lint | `cd server && bun run type-check && bun run lint`   | clean                                             |
| Web unit          | `cd web-next && npm test -- --no-file-parallelism`  | 1,006 pass (110 files)                            |
| Web types/lint    | `cd web-next && npm run type-check && npm run lint` | clean                                             |
| Engine unit       | `cd engine && python -m pytest tests -q`            | 234 pass, 1 S3 skip                               |

At the initial Phase 0 baseline, not re-run locally (recorded from
`docs/runbooks/hardening-verification.md`, to be reconfirmed on the first
hosted CI run of the release commit):

- PostgreSQL-backed server suites (627 pass), retention preview/apply test,
  academy HTTP smoke and media smoke.
- S3/MinIO integration test, production web build, container builds/boots,
  four-role Chromium checks, database backup/restore drill.
- Engine lint/dependency audit (no local `ruff` installed; CI runs it with
  Python 3.12).

Refreshed local baseline after V2 increments (2026-12-29): server unit
`DATABASE_URL= bun test` = 661 pass / 59 DB-dependent skips / 0 fail across 78
files; web `npm test -- --no-file-parallelism` = 1,037 pass across 115 files;
engine `pytest tests -q` = 283 passed with zero skips including shared PostgreSQL and S3 integration (Python 3.14) and Ruff
clean; `node contracts/verify.mjs` passed (9 contracts);
`node scripts/architectureCheck.mjs` passed (600 modules, 0 cycles); both TS
apps typecheck/lint clean; formatter clean; local liveness load smoke passed
200/200 (CI step) and 500/500 at concurrency 20, final container p95 4.91 ms (liveness only).

Known limitations carried forward: annotated analysis-accuracy validation is
open; hosted provider backups and media recovery are unverified; the web
reachability snapshot (`docs/web-reachability.txt`) reports 60 source files
with no static test import (not automatically dead code).

## 2. Release safety changes

Repository changes made in this pass:

- `.github/workflows/deploy.yml` replaced automatic post-CI deploy hooks with
  a manual `workflow_dispatch` release workflow that requires a full SHA,
  verifies the target branch tip equals that SHA, verifies a successful
  completed `CI` push run for that SHA/branch, requires a GitHub environment
  approval, and re-checks the branch tip before triggering hooks. Render hooks
  receive `?ref=<sha>`.
- `render.yaml` and `render.staging.yaml` set `autoDeploy: false` on every
  service.
- `web-next/vercel.json` sets `"git": { "deploymentEnabled": false }`.

Operator actions still required outside the repository:

1. Create GitHub environments `production` and `staging`, add required
   reviewers, restrict branches (`main` / `codex/staging`).
2. Configure hook secrets listed in `docs/runbooks/deploy.md`.
3. Confirm auto-deploy is off in Render and Vercel dashboards (sync/apply the
   blueprint or toggle manually). Until then a merge can still deploy.
4. Record the previous runnable web/server/engine revisions and DB schema
   version before the next release.

## 3. System inventory

### 3.1 HTTP endpoints

Server routes (`server/src/routes/`):

| File                   | Path families                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.ts` (15)         | `/api/auth/sync`, `/api/auth/user/:auth0Id` + analyses/stats/findings (+ cancel/chat/clips/stages/share-token), `/api/me/analyze` etc.                                                |
| `me.ts` (16)           | `/api/me/*`: profile, orgs, attribution/mint, analyses, analyze, reports, attendance, schedule, performance, objectives (+followup), invites/accept, privacy/export, privacy/requests |
| `notifications.ts` (4) | `/api/me/notifications` (+ SSE, read, read-all)                                                                                                                                       |
| `members.ts` (7)       | `/api/org/:auth0Id/members`, invites, audit                                                                                                                                           |
| `teams.ts` (4)         | `/api/org/:auth0Id/teams` (+ members)                                                                                                                                                 |
| `org/*` (36)           | analysis, attendance, billing, compete (matches/seasons), objectives, overview, performance, plans, reports, schedule, students, wellness                                             |
| `aiReports.ts` (2)     | `/api/org/:auth0Id/reports/ai` (+ `/ai/:reportJobId`)                                                                                                                                 |
| `share.ts` (3)         | share-token create/revoke and public share read                                                                                                                                       |
| `scan.ts` (4)          | `/api/scan-intent`, `/api/scan-from-key`, `/api/scan-progress/:sessionToken` (legacy scan through service proxy)                                                                      |
| `analyze.ts` (1)       | `/api/analyze-video`                                                                                                                                                                  |
| `chat.ts` (3)          | `/api/chat`, `/api/chat/stream`, `/api/conversation/:jobId`                                                                                                                           |
| `download.ts` (1)      | `/api/download/:jobId`                                                                                                                                                                |
| `status.ts` (1)        | `/api/job-status/:jobId`                                                                                                                                                              |
| `email.ts` (3)         | invite/report/attendance email                                                                                                                                                        |
| `sports.ts` (1)        | `/api/sports`                                                                                                                                                                         |
| `health.ts` (3)        | `/`, `/health`, `/deep`                                                                                                                                                               |
| `member/org` auxiliary | `/api/org/:auth0Id/share-tokens/:token` delete, member role/grants/delete                                                                                                             |

Engine endpoints (`engine/routes/`, `engine/main.py`):

- Health: `GET /health`, `GET /health/deep`.
- Scans/uploads: `POST /scan`, `/upload-intent`, `/scan-from-key`;
  `GET /scan-progress/{token}`, `/sports/{sport}/positions`.
- Jobs: `POST /jobs`, `GET /jobs/{id}` (+ source/events/result/files),
  `POST /jobs/{id}/cancel`, `POST /jobs/{id}/retry`, `DELETE /jobs/{id}`.
- Legacy: `POST /analyze`, `GET /status/{id}`, `GET /download/{id}`.
- AI: `POST /chat`, `/chat/stream`, `/report`.

Identity boundaries: proxied server routes require `x-service-token` plus
`x-verified-auth0-id` through `serviceGuard.ts`; browser-direct capability
routes (`scan`, `analyze`, `chat`, `download`, `status`) verify signed
`x-attribution` tokens; the engine requires `x-service-token` when configured.

### 3.2 Database schema

Updated 2026-12-28: `SCHEMA_VERSION = 6`. There are 34 baseline tables in
`server/src/lib/dbSchema.ts` (`SCHEMA_LEVELS`, frozen as
`server/migrations/0001_existing_schema_baseline.sql`) plus the migration
ledger `coachxyz_ddl_migrations` and additive tables from numbered migrations:
`job_attempts`, `job_events`, `outbox_events` (`0002`),
`rate_limit_buckets` (`0003`) and additive query/ownership composite indexes
(`0004_query_indexes_and_ownership_indexes.sql`). `ensureInitialized()` applies ordered,
checksummed SQL migrations under an advisory lock and still enforces the
downgrade guard (`SchemaTooNewError`).

Baseline tables: `ai_report_jobs`, `analysis_history`, `analysis_stages`,
`attendance`, `audit_logs`, `chat_messages`, `clips`, `coach_finding_reviews`,
`coach_notifications`, `coach_reports`, `coach_users`,
`coachxyz_schema_migrations`, `findings`, `matches`, `org_invites`,
`org_members`, `organizations`, `performance_metrics`, `player_events`,
`privacy_requests`, `schedule_events`, `seasons`, `server_jobs`, `share_tokens`,
`students`, `subscriptions`, `team_memberships`, `teams`,
`training_objectives`, `training_plans`, `usage_records`,
`video_conversations`, `videos`, `wellness_checkins`.

Schema evolution now:

- Ordered SQL files live in `server/migrations/`; applied names/checksums are
  recorded in `coachxyz_ddl_migrations`; changed checksums fail closed.
- `server_jobs` carries fencing lease fields (`lease_token`,
  `lease_expires_at`) with append-only `job_attempts` and `job_events`.
- `outbox_events` provides deduped/backed-off transactional notification
  delivery.
- `rate_limit_buckets` backs the optional shared Postgres rate limiter
  (`RATE_LIMIT_BACKEND=postgres`).
- Engine SQLite (`engine/core/db.py`: jobs, events, sessions, upload intents,
  `job_artifacts`) remains separate from Postgres. Most tenant ownership is
  still by text `auth0_id` / `org_auth0_id` columns with limited FKs.

### 3.3 Background work

- Server in-process worker (`server/src/lib/workerLifecycle.ts`,
  `workerJobs.ts`): 1s queue drain loop, Postgres claims, retry/backoff,
  stuck-claim recovery (boot + 30s sweep), cancellation sweep, graceful
  shutdown wait, daily retention sweeps (preview by default), audit prune
  behind `AUDIT_PRUNE_ENABLED`.
- Engine in-process worker pool (`engine/core/jobs.py`, `ThreadPoolExecutor`,
  `ENGINE_WORKERS`), boot recovery `jobs.recover()`, event dispatcher, and
  10-minute maintenance loop (`sessions.expire`, `jobs.purge`,
  `sessions.purge_uploads`, `sessions.purge_upload_intents`,
  `analysis_cache.prune`) with `ENGINE_RETENTION_MODE`.

### 3.4 Authentication, roles and permissions

- Auth0 at the web tier; identity propagated through the service guard and
  signed attribution tokens.
- User roles (`server/src/lib/userRoles.ts`, mirrored in web):
  `coach`, `player`.
- Organization roles (`server/src/lib/orgMembers.ts`): `owner`,
  `head_coach`, `junior_coach`, `player`; legacy names (`admin`, `coach`,
  `assistant_coach`, `analyst`, `medical`) are canonicalized to these four.
  The older target-architecture doc's "8 roles / 14 permissions" is stale.
- Permission vocabulary (`server/src/lib/permissions.ts`): 26 permissions
  over the four roles, plus grants `medical.read`, `billing.view`,
  `analysis.upload_own`; scope resolvers for org/teams/self; medical data
  redaction; team/assigned-student scoping.

### 3.5 Environment variables

Documented in `server/.env.example`, `web-next/.env.example`,
`engine/.env.example` and deployment manifests. Main groups:

- Server: `DATABASE_URL`, `PORT`, `NODE_ENV`, `FRONTEND_URL`, `ENGINE_URL`,
  worker concurrency/poll knobs, `SERVICE_TOKEN`, `REQUIRE_SERVICE_TOKEN`,
  rate limits (`*_RATE_LIMIT`), daily/org quotas, retention knobs
  (`RETENTION_MODE`, `*_RETENTION_DAYS`, `AUDIT_PRUNE_ENABLED`), Resend,
  Sentry, `ANALYSIS_IDLE_TIMEOUT_MS`.
- Web: `NEXT_PUBLIC_API_URL`, `SERVICE_TOKEN`,
  `SERVICE_PROXY_MAX_BODY_BYTES`, Auth0 (`APP_BASE_URL`, `AUTH0_DOMAIN`,
  `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SECRET`), Sentry,
  `NEWS_ENABLED_SOURCES`, `TZ`.
- Engine: `ENVIRONMENT`, `SERVICE_TOKEN`, `SERVER_URL`, `DATA_DIR`,
  `STORAGE_BACKEND`, `S3_*` / `AWS_*`, MediaPipe/analysis knobs, Gemini
  (`GEMINI_API_KEY`, `GEMINI_MODELS`, timeouts/quota spacing), worker count,
  upload/retention/cache TTLs, `ENGINE_RETENTION_MODE`, Sentry, `LOG_LEVEL`.

### 3.6 External dependencies

Auth0, PostgreSQL (Neon/Supabase endpoint), Render (server/engine Docker),
Vercel (web), local disk or S3-compatible storage (AWS S3/R2/MinIO), Google
Gemini (`google-genai`), MediaPipe + OpenCV + FFmpeg, Resend, Sentry,
GitHub Actions CI/Deploy.

### 3.7 Core flows (map)

- **Upload/scan:** web mints metadata/upload intent → direct S3 presigned
  POST or multipart proxy → scan probe at engine (`/scan-from-key`/`/scan`) →
  session stored in SQLite → server stores scan metadata in Postgres.
- **Analysis:** signed-in or anonymous request through server (`/api/me/analyze`,
  `/api/org/:auth0Id/analyze`, `/api/analyze-video`) → quota/rate checks →
  `server_jobs` row → worker claims → engine `POST /jobs` → engine pool
  pipeline with SQLite job/events/session state and storage (local/S3) →
  server persists summary/stages/findings/clips and artifact references.
- **Progress/chat:** status/SSE polls server/engine; chat streams Gemini
  output with finding/timestamp references; AI reports use separate durable
  `ai_report_jobs` queue entries.
- **Download/share/clips:** server session-aware `/api/download/:jobId`
  streams local/S3-backed engine result; clips stored in Postgres; share
  tokens hashed with expiry/revocation.
- **Deletion/retention:** privacy request rows (`privacy_requests`), server
  retention preview/apply queues engine artifact cancellations, engine
  maintenance purges sessions/uploads/results/cache; audit logs record
  actions.
- **Org/athlete management:** employees/memberships/invites/teams/students,
  attendance, schedule, objectives, performance, wellness (medical-gated),
  seasons/matches, subscriptions/usage.

### 3.8 Unused/duplicate and documentation debt candidates

- Duplicate/parallel contract representations: `engine/core/summary_contract.py`,
  `web-next/lib/analysisSummary.ts`, `web-next/lib/analysisSummaryCompat.ts`,
  `web-next/lib/pipelineState.ts` — intended Phase 2 targets.
- `docs/web-reachability.txt`: 60 web source files (11.2% of lines) are
  statically untouched by tests; largest are dashboard pages/components. This
  is a testing-reachability signal, not proof of dead code; dead-code audit
  remains open.
- `docs/TARGET_ARCHITECTURE_PLAN.md` has stale baselines and stale role /
  permission counts (reconciled in §4).
- `docs/runbooks/hardening-verification.md` describes local checks; hosted
  verification remains an open release gate.

## 4. V2 roadmap reconciliation

Status keys: **shipped core**, **partial**, **open**. Last updated
2026-12-28 after Phases 2–15 increments.

| V2 phase / workstream        | Current status                         | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Remaining action                                                                                                                                                                                              |
| ---------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 Baseline / release safety  | **partial (local done)**               | tests reproduced; `docs/runbooks/phase-0-baseline.md`; manual SHA-pinned approval-gated `deploy.yml`; `autoDeploy: false` + Vercel `deploymentEnabled: false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Operator: GitHub environments/reviewers/deploy-hook secrets, dashboard auto-deploy confirmation, hosted CI run                                                                                                |
| 1 Repo/engineering standards | **shipped core**                       | three apps; strict TS; lint/format/audit; root `contracts:`, `npm run check`, ordered `server/migrations/`; centralized env helpers + boot validation (`lib/env.ts`); ADRs in `docs/adr/`; `scripts/architectureCheck.mjs` enforces tier imports, TS/Python cycles, env seam and engine `core`→`routes` layering, wired into `npm run check` and all CI app jobs (600 modules, 0 cycles)                                                                                                                                                                                                                                                                                                                                                                                                        | Optional unused-export/dead-code audit; mypy/pyright not installed locally                                                                                                                                    |
| 2 Shared contracts           | **shipped core**                       | repo-root `contracts/` with 9 verified contracts (`analysis_summary.v5`, `pipeline_states.v1`, `roles.v1`, `route_permissions.v1`, `errors.v1`, `job_states.v1`, `upload.v1`, `chat.v1`, `pagination.v1`), dependency-free `contracts/verify.mjs`, CI checks in all three app jobs, cross-tier tests `server/tests/sharedContracts.test.ts`, `web-next/lib/__tests__/apiContracts.test.ts`, `engine/tests/test_shared_contracts.py`                                                                                                                                                                                                                                                                                                                                                             | Extend contract coverage as new summary/API versions ship                                                                                                                                                     |
| 3 DB migrations/integrity    | **shipped core**                       | `server/src/lib/migrations.ts`, `0001` baseline frozen from `SCHEMA_LEVELS`, `0002` durable leases/attempts/events/outbox, `0003` rate-limit buckets, `0004` additive query/ownership indexes, checksum ledger + advisory lock, `SCHEMA_VERSION=6`, `migrations.test.ts`; FK/org-ownership audit queries, index review and expand/contract procedure in `docs/runbooks/schema-integrity.md`; CI performs Postgres backup/restore rehearsal                                                                                                                                                                                                                                                                                                                                                      | Add FKs/backfills only after read-only orphan audit on a production copy                                                                                                                                      |
| 4 Authz/tenant isolation     | **shipped core**                       | service guard (now dual-secret rotation), signed attribution tokens, 26 permissions/4 roles, scopes, medical redaction, audit logs, share expiry/revoke, `contracts/api/route_permissions.v1.json` (75 routes) + permission tests, feature-flag endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | RLS evaluation if moving off trusted server boundary; periodic permission-matrix review                                                                                                                       |
| 5 Backend modularization     | **partial**                            | `workerLifecycle`/`workerJobs` split, modular `lib` stores, org route modules, permissions resolver, extracted `routes/auth/findings.ts` with injected deps, `findingsTypes.ts` leaf breaking the findings cycle, feature-flag module, load-metrics module, architecture cycle guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Continue extracting only responsibility-mixed seams (largest remaining: `routes/me.ts`, `lib/analyses.ts`, `routes/auth.ts`, engine `render.py`/`result.py`)                                                  |
| 6 Durable execution          | **partial**                            | Postgres `server_jobs` SKIP LOCKED claims, fencing leases (`lease_token`/`lease_expires_at`), `job_attempts`/`job_events`, token-guarded renew/complete/fail, stale-token fencing, transactional `outbox_events` with dedupe/backoff/pruning + worker drain, recovery/reclaim paths, `durableExecution.postgres.test.ts`, `workerLifecycle.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                             | Opt-in PostgreSQL runtime, fenced replicas, shared S3 attempt artifacts and isolated recovery tests implemented locally; staged cutover remains open                                          |
| 7 Storage/media lifecycle    | **shipped core**                       | local/S3 seam, upload intents, raw/results layout, retention preview/apply, reference-aware upload cleanup, signed download path, S3 test; engine `job_artifacts` registry with `storage_key`/`size_bytes`/`sha256`, checksummed `artifact.ready`, verify/reconcile/list/delete wired into retry/cancel/purge/delete/maintenance and `GET /jobs/{id}/artifacts[?verify=true]`, `test_artifacts.py`                                                                                                                                                                                                                                                                                                                                                                                              | Hosted S3/R2 recovery and versioning rehearsal; optional cleanup of redundant reconcile delete                                                                                                                |
| 8 Engine modularization      | **shipped core**                       | separated `core` modules; frozen error vocabulary; provenance; sport JSON packs; versioned `StageSpec` table + pipeline contract hash in provenance; `core/providers.py` Protocols (LLM/pose/object store) satisfied by real classes; `core/checkpoints.py` stage-versioned content-addressed checkpoints with provenance hit/miss snapshot; `test_providers_checkpoints.py` + pipeline cache test                                                                                                                                                                                                                                                                                                                                                                                              | Optional package split into installable subpackages if engine grows further                                                                                                                                   |
| 9 Analysis accuracy          | **partial**                            | findings + evidence gate + quality check + evaluation protocol + six sport packs/positions; centralized `core/quality.py` thresholds + abstention flags/threshold context; offline `engine/evaluation/harness.py` CLI with annotation validation and abstention report; tests `test_quality.py`, `test_evaluation_harness.py`; `analysis-quality-validation.md`                                                                                                                                                                                                                                                                                                                                                                                                                                 | Collect annotated benchmark dataset; athlete ID/occlusion validation and calibration; synthetic camera-cut regression covered; provider benchmark; calibrate abstention thresholds on real data               |
| 10 Frontend modernization    | **partial**                            | Next 16/RSC, React.cache dedup, 9ui tokens, `usePipeline` machine; shared reconnect helper (`online`/`visibilitychange`), cancel/refresh actions and UI cancel control, resume/refresh status, DOM tests; dashboard `loading`/`error` boundaries, history server pagination/filter/empty/error states, reports initial-load-failed state; a11y/design tests (`a11yControls`, `a11ySource`, `a11yOverlay`, `a11y-name-sweep`, type scale/colour/token/disabled-opacity guards); audit summary in `docs/runbooks/frontend-audit.md`; compare page additive `analysis.compare_beta` provenance diff; 1,037 tests                                                                                                                                                                                   | Reports/students/teams route boundary tests cover failure/empty and authorization gating; additional routes remain; real assistive-technology/visual QA stays manual; 60 untouched web files (11.2% of lines) |
| 11 Performance/scale         | **partial**                            | Postgres quotas, bounded queues, S3 seam; shared Postgres rate-limit backend (`RATE_LIMIT_BACKEND=postgres`, denies requests on shared counter outage); `loadSmoke` script + `loadMetrics` tests + local liveness baseline; `docs/runbooks/capacity.md` sizing model/ladders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Run staging load ladder with real DB/engine/Gemini; qualify shared-state engine replicas and tune pool/instance counts from measurements                                                                       |
| 12 Observability             | **partial**                            | JSON logs, Sentry all tiers, `X-Request-Id` correlation across HTTP/job/engine/stage/artifact/outbox; engine ContextVars (`request_id`/`job_id`) in JSON logs; dependency-free Prometheus registry, HTTP RED/job/outbox metrics, `/metrics` (service-token gated), `/health/deep`, `docs/runbooks/observability.md` with SLO/alert sketches; tests                                                                                                                                                                                                                                                                                                                                                                                                                                              | Wire OpenTelemetry/dashboards/alerts in chosen hosted stack; calibrate SLOs from staging                                                                                                                      |
| 13 Security/privacy/DR       | **partial**                            | security audits; service boundary; prompt guard; privacy export/requests; retention preview; backup/restore runbook + local drills; managed staging branch upgrade drill; dual-secret `SERVICE_TOKEN` rotation (`SERVICE_TOKEN_PREVIOUS`) with runbook; consolidated `docs/runbooks/disaster-recovery.md` checklist/RTO/RPO                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Hosted backup/PITR + object-storage media restore drill; counsel review of privacy draft; operator secret rotation record                                                                                     |
| 14 Testing/CI qualification  | **shipped core (local) / hosted open** | CI engine audit/lint/pytest; server audit/type/lint/unit + liveness load smoke; Postgres integration/retention/store/academy/smoke/media/S3/container boot + backup/restore rehearsal; browser persona job (Postgres + Next build + seed synthetic personas + Chromium role-scoped journey); web audit/type/lint/vitest/build; JUnit gate (`scripts/assertJunit.ts`) makes mandatory DB suites fail if skipped; contracts + architecture verified in all three app jobs                                                                                                                                                                                                                                                                                                                         | Hosted CI green on release revision; visual-regression baselines and real-AT a11y stay manual (local six-persona Chromium qualification passed)                                                               |
| 15 Migration/release         | **partial**                            | rollback runbook, schema downgrade guard, deploy record table, manual gated deploy workflow; server-owned feature flags (`lib/featureFlags.ts`, `GET /api/me/features`, deterministic rollout/allowlist/kill switch, tests); `reports.ai_v2` wired end-to-end (route evaluates flag → worker payload carries optional `prompt_version` → engine adds additive v2 report rules; off omits field and keeps v1 prompt byte-identical); `analysis.compare_beta` hides an additive compare provenance-diff table when off; `notifications.outbox_v2` adds explicit `href`/`outcome`/`notification_version` metadata on outcome notifications when on (legacy payload byte-identical when off); staged rollout, shadow validation and legacy-retirement tracking in `docs/runbooks/staged-rollout.md` | Shadow comparison on real traffic; ramp/kill-switch rehearsal on staging; retire flags after rollback horizon                                                                                                 |

## 5. Phase 0 exit criteria

- [x] Reproduced local unit/type/lint baseline at a recorded revision.
- [x] Complete endpoint/table/job/env/role/dependency inventory recorded here.
- [x] Known failures/limitations listed (accuracy, hosted backups, DB/S3/build
      not rerun locally, dead-code audit open).
- [x] Repository release-safety changes applied (manual SHA-pinned workflow,
      provider auto-deploy disabled in repo config).
- [ ] Operator config applied: GitHub environments/reviewers/secrets,
      provider dashboard auto-deploy confirmation.
- [ ] Hosted CI run green for the release revision including Postgres, S3,
      containers and production build.
- [ ] Backup/recovery rehearsal re-run on the target provider (existing
      runbook/drill is local only).
- [x] Roadmap reconciled against `docs/TARGET_ARCHITECTURE_PLAN.md` and
      current source.

## Principal-engineering review

Local release-evidence details are in [hardening verification](hardening-verification.md). Fresh PostgreSQL 17.12 integration (710 tests plus separate retention/import), MinIO, two shared engines, six real S3 media journeys in Chromium plus guest upload/cancellation, schema 6 restore, shared state and object restore, a 52-point organization smoke and the Webpack production build passed. Native loopback PostgreSQL and MinIO resolved the local container availability blocker. The opt-in shared persistence implementation and fenced worker coordination now pass local qualification; controlled staging cutover remains open. No production data or deployment changes were made.
