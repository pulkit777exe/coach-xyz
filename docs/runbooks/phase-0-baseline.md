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

| Suite | Command | Result |
|---|---|---|
| Server unit | `cd server && DATABASE_URL= bun test` | 592 pass, 42 DB-dependent skip, 0 fail (66 files) |
| Server types/lint | `cd server && bun run type-check && bun run lint` | clean |
| Web unit | `cd web-next && npm test -- --no-file-parallelism` | 1,006 pass (110 files) |
| Web types/lint | `cd web-next && npm run type-check && npm run lint` | clean |
| Engine unit | `cd engine && python -m pytest tests -q` | 234 pass, 1 S3 skip |

Not re-run locally in this Phase 0 pass (recorded from
`docs/runbooks/hardening-verification.md`, to be reconfirmed on the first
hosted CI run of the release commit):

- PostgreSQL-backed server suites (627 pass), retention preview/apply test,
  academy HTTP smoke and media smoke.
- S3/MinIO integration test, production web build, container builds/boots,
  four-role Chromium checks, database backup/restore drill.
- Engine lint/dependency audit (no local `ruff` installed; CI runs it with
  Python 3.12).

Known limitations carried forward: annotated analysis-accuracy validation is
open; hosted provider backups and media recovery are unverified; the web
reachability snapshot (`docs/web-reachability.txt`) reports 63 source files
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

| File | Path families |
|---|---|
| `auth.ts` (15) | `/api/auth/sync`, `/api/auth/user/:auth0Id` + analyses/stats/findings (+ cancel/chat/clips/stages/share-token), `/api/me/analyze` etc. |
| `me.ts` (16) | `/api/me/*`: profile, orgs, attribution/mint, analyses, analyze, reports, attendance, schedule, performance, objectives (+followup), invites/accept, privacy/export, privacy/requests |
| `notifications.ts` (4) | `/api/me/notifications` (+ SSE, read, read-all) |
| `members.ts` (7) | `/api/org/:auth0Id/members`, invites, audit |
| `teams.ts` (4) | `/api/org/:auth0Id/teams` (+ members) |
| `org/*` (36) | analysis, attendance, billing, compete (matches/seasons), objectives, overview, performance, plans, reports, schedule, students, wellness |
| `aiReports.ts` (2) | `/api/org/:auth0Id/reports/ai` (+ `/ai/:reportJobId`) |
| `share.ts` (3) | share-token create/revoke and public share read |
| `scan.ts` (4) | `/api/scan-intent`, `/api/scan-from-key`, `/api/scan-progress/:sessionToken` (legacy scan through service proxy) |
| `analyze.ts` (1) | `/api/analyze-video` |
| `chat.ts` (3) | `/api/chat`, `/api/chat/stream`, `/api/conversation/:jobId` |
| `download.ts` (1) | `/api/download/:jobId` |
| `status.ts` (1) | `/api/job-status/:jobId` |
| `email.ts` (3) | invite/report/attendance email |
| `sports.ts` (1) | `/api/sports` |
| `health.ts` (3) | `/`, `/health`, `/deep` |
| `member/org` auxiliary | `/api/org/:auth0Id/share-tokens/:token` delete, member role/grants/delete |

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

34 tables defined in `server/src/lib/dbSchema.ts` (`SCHEMA_LEVELS`,
`SCHEMA_VERSION = 3`), applied idempotently at server boot by
`ensureInitialized()` with a downgrade guard (`SchemaTooNewError`):

`ai_report_jobs`, `analysis_history`, `analysis_stages`, `attendance`,
`audit_logs`, `chat_messages`, `clips`, `coach_finding_reviews`,
`coach_notifications`, `coach_reports`, `coach_users`,
`coachxyz_schema_migrations`, `findings`, `matches`, `org_invites`,
`org_members`, `organizations`, `performance_metrics`, `player_events`,
`privacy_requests`, `schedule_events`, `seasons`, `server_jobs`,
`share_tokens`, `students`, `subscriptions`, `team_memberships`, `teams`,
`training_objectives`, `training_plans`, `usage_records`,
`video_conversations`, `videos`, `wellness_checkins`.

Schema observations for Phase 3:

- DDL executes at application boot/request path; there are no ordered
  migration files or checksums. `SCHEMA_LEVELS` is an ordered dependency
  barrier list, not a migration history.
- Only a handful of foreign keys exist (clips, attendance, reports,
  performance_metrics, team_memberships); most tenant ownership is by text
  `auth0_id` / `org_auth0_id` columns without FKs.
- `server_jobs` has attempts/max_attempts/backoff and `SKIP LOCKED` claims,
  but no `job_attempts`, `job_stages` (separate `analysis_stages` exists),
  `job_events`, `job_artifacts`, or `outbox_events` tables.
- Engine state lives in SQLite (`engine/core/db.py`: jobs, events, sessions,
  upload intents) under `DATA_DIR`, separate from Postgres.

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
- `docs/web-reachability.txt`: 63 web source files (11.5% of lines) are
  statically untouched by tests; largest are dashboard pages/components. This
  is a testing-reachability signal, not proof of dead code; dead-code audit
  remains open.
- `docs/TARGET_ARCHITECTURE_PLAN.md` has stale baselines and stale role /
  permission counts (reconciled in §4).
- `docs/runbooks/hardening-verification.md` describes local checks; hosted
  verification remains an open release gate.

## 4. V2 roadmap reconciliation

Status keys: **shipped core**, **partial**, **open**.

| V2 phase / workstream | Existing status | Evidence | V2 action |
|---|---|---|---|
| 0 Baseline / release safety | **done locally** (this doc) | tests reproduced; deploy workflow gated; provider auto-deploy disabled in config | Finish operator setup (GitHub envs/secrets, dashboard confirmation); rerun DB/S3/build/browser on hosted CI |
| 1 Repo/engineering standards | **partial** | three apps + scripts/docs; strict web tsconfig; lint/format/audit; no `contracts/`, `migrations/`, `infrastructure/` | Add only needed boundaries; enforce circular/unused checks later |
| 2 Shared contracts | **partial** | summary contract, compat helpers, pipeline state, `permissions.ts` mirrors, contract tests | Version schemas/OpenAPI, generate/validate TS+Python, historical fixtures |
| 3 DB migrations/integrity | **partial** | idempotent `SCHEMA_LEVELS`, `SCHEMA_VERSION=3`, downgrade guard, few FKs, no migration files | Baseline migration, ordered checksummed migrations, FK/org ownership audit, backfill procedure |
| 4 Authz/tenant isolation | **shipped core** | service guard, signed attribution, 26 permissions/4 roles, scopes, medical redaction, audit logs, share token expiry/revoke | Route-by-route permission matrix + denial tests, background job ownership, RLS evaluation |
| 5 Backend modularization | **partial** | `workerLifecycle`/`workerJobs` split, modular `lib` stores, org route split, permissions resolver | Extract remaining domains only where responsibility-mixed; thin routes/transactions |
| 6 Durable execution | **partial** | Postgres `server_jobs` SKIP LOCKED, attempts/backoff, stuck reclaim, idempotency keys, cancellation sweep; engine SQLite + local ThreadPool | Shared execution records/leases/attempt tokens/outbox, SQLite state migration, single scheduler during cutover |
| 7 Storage/media lifecycle | **partial** | local/S3 seam, upload intents, raw/results layout, retention preview/apply, reference-aware upload cleanup, signed download path, S3 test | Artifact registry, checksums/reconciliation, checkpoints/evidence/clips layout, hosted S3 verification |
| 8 Engine modularization | **partial** | separated `core` modules (render/track/performance/pose/measure/etc), frozen error vocabulary, provenance, sport JSON packs, 234 tests | Typed stage contracts/checkpoints/provider interfaces, package boundaries, per-stage versioning |
| 9 Analysis accuracy | **open/partial** | findings + evidence gate + quality check + evaluation protocol + six sport packs/positions; `analysis-quality-validation.md`; no annotated benchmark dataset | Collect annotated data in Phase 0 timeframe; athlete ID/occlusion/camera-cut improvements; provider benchmarks; abstention thresholds |
| 10 Frontend modernization | **partial** | Next 16/RSC, React.cache dedup, 9ui tokens, `usePipeline` hook, 1,006 tests; reachability gaps | Formalize pipeline state machine/refresh/cancel/reconnect; dashboard pagination/load states; remaining design-system/a11y audit |
| 11 Performance/scale | **open** | Postgres quotas, bounded queues, S3 seam; rate limiting explicitly per-instance; single engine instance with SQLite | Shared rate-limit backend before replication, worker scaling, load-test ladder + capacity/cost baselines |
| 12 Observability | **partial** | JSON logs, Sentry all tiers, `X-Request-Id`/correlation ids, audit correlation, job stage logs; no OTel/metrics/dashboards/SLO checks | Correlation across job attempt/stage, metrics/dashboards, alerts, SLOs |
| 13 Security/privacy/DR | **partial** | security audits, service boundary, prompt guard, privacy export/requests, retention preview, backup/restore runbook + local drills | Hosted backup/PITR + media restore drill, secret rotation, object storage recovery, counsel review of privacy draft |
| 14 Testing/CI qualification | **partial (strong)** | CI: engine audit/lint/pytest, server audit/type/lint/unit, Postgres integration/retention/smoke/media/S3, web build, container boot; local 1,832 tests across tiers | Browser e2e/visual/a11y/load/recovery in CI; ensure mandatory DB suites are never skipped in release gate |
| 15 Migration/release | **partial** | rollback runbook, schema downgrade guard, deploy record table; no canary/feature-flag/shadow path | Feature flags, shadow validation, staged rollout + legacy retirement approvals |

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
