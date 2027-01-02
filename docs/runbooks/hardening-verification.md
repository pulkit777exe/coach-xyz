# Production hardening verification and rollout

## 1 January 2027 analysis and video candidate

- The selected-anchor tracker, independent body localization, observed-only pose evidence and source-time video path were exercised on the same annotated pilot. Original-resolution localization improved from 8/29 to 25/29 samples. All five outputs decoded and retained their source duration; no false track appeared on the labeled absent-target frames. The full details and next engineering priorities are in [analysis quality validation](analysis-quality-validation.md).
- Local regression checks passed 284 Python tests with seven separately gated integration cases skipped, and 1,033 Vitest cases across 118 files. Web type checking, ESLint, Ruff, shared contracts and the architecture guard passed.
- Real Gemini review, held-out coach annotations and permanent hosted staging remain open. No production deployment was performed.

## Current release status (31 December 2026)

**Hosted baseline:** The merged main revision `1a307c3ee0850336c78f42bbf4e93daa79ec3343` passed all six jobs in [GitHub Actions run 52699079229](https://github.com/pulkit777exe/coach-xyz/actions/runs/52699079229). The follow-up code candidate `6f034d50c7750543883e998b6ced4ae6799a9c03` passed all six jobs in [staging CI run 52938695695](https://github.com/pulkit777exe/coach-xyz/actions/runs/52938695695), including the web build, container images, PostgreSQL workflows and six-persona Chromium S3 qualification. It includes additional streaming, availability, queue efficiency, email and interaction fixes. Earlier measurements below are retained as dated checkpoints.

**Local requalification:**

- Fresh PostgreSQL 17.12 server suite: 741 passed, four separately gated skips, zero failures. The retention and SQLite-to-PostgreSQL import gates passed separately (26 and 11 assertions). The database-free suite passed 690 tests with 61 database-dependent skips.
- Web: 1,047 tests passed across 117 files. Both TypeScript apps passed type checking, ESLint and formatting. All nine shared contracts and the architecture guard passed (610 modules, zero cycles). The Node 24 Webpack production build passed using cached Inter and Geist font files after the external font download stalled.
- Engine: 276 tests passed in the standalone suite, and all seven PostgreSQL/shared-state and S3 integration tests passed with local MinIO (283 total). Dependency consistency passed.
- Chromium: owner, head coach, junior coach A, junior coach B, player A and player B all authenticated through the loopback Managed Better Auth fixture, received their scoped data, and completed real synthetic-video S3 upload, analysis, decoded playback, seek and range-read workflows. Cross-team access denials, guest completion and cancellation, mobile interaction and coaching objective isolation passed.
- Organization smoke passed 52/52 assertions. Additional Chromium checks confirmed a token invitation remains usable with unavailable email delivery and that disabling in-app notifications suppresses SSE across reloads, while re-enabling restores the stream.
- Local load tests passed 400 health requests at 20 concurrent callers (p95 7.25 ms) and 150 authenticated roster reads at 10 concurrent callers (p95 5.05 ms), with zero failed requests. In a warmed 30-second idle comparison, the one-second worker polling configuration produced 102 committed PostgreSQL transactions and the five-second idle configuration produced 29. Active work retains the one-second tick and new local admissions wake that tick immediately after commit.
- Branded invitations, reports, attendance, verification, sign-in and password reset templates were rendered using actual application HTML and synthetic content. Signed OTP validation, replay-window rejection, branch isolation, provider idempotency, and invitation delivery through a synthetic Resend transport passed. The public provider webhook returns HTTP 503 while unconfigured; unauthenticated protected routes return HTTP 403.

**Dependency refresh:** The initial staging run [52938222084](https://github.com/pulkit777exe/coach-xyz/actions/runs/52938222084) flagged two newly reviewed advisories in the Sentry bundler dependency `glob`. The web manifest and lockfile now resolve `glob@15.0.14`, which covers both [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq) and [GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3). The exact updated tree passed the full npm audit with zero reported vulnerabilities and enumerated the app routes successfully.

**Hosted provider checks:** The new Neon production branch returned PostgreSQL 17.12 with zero application users, analyses and auth users. Its separate six-role qualification branch has six verified auth users and zero active sessions. Render reports both production API and engine suspended for billing, with Git auto-deployment disabled. The user elected to wait for the free quota reset.

**Remaining release gates:** Free-tier staging hosting, a live Gemini inference, independent mailbox receipt and permanent hosted branded OTP delivery, hosted recovery and independently annotated analysis-quality validation. Live Neon-to-Resend synthetic verification and reset delivery passed using the real signed handler (see [authentication qualification](../AUTHENTICATION.md#live-provider-qualification-31-december-2026)). A three-sport manually annotated local tracking pilot was also completed (see [analysis quality validation](analysis-quality-validation.md)). Both locally configured Gemini keys returned HTTP 401. Source images in news require approved publisher feeds and origins. Managed SMTP remains active until the signed OTP delivery endpoint passes isolated hosted staging. Production was not deployed.

## Local results

| Area                           | Verification                                                                                                                                                               | Result                                                                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database and retention         | PostgreSQL 16 fresh schema, all DB-backed server tests, separate retention preview/apply test, schema v3 backup and restore                                                | 627 tests passed; retention test passed; restore preserved analysis history and a privacy request                                                                                             |
| Auth and academy               | Verified account bootstrap, aliases, invitations, team permissions, four roles and scoped HTTP smoke                                                                       | Passed                                                                                                                                                                                        |
| Media and jobs                 | Synthetic actual server–engine smoke, metadata-first multipart upload, queued analysis, video range read, reanalysis, deletion                                             | Passed                                                                                                                                                                                        |
| Object storage                 | Real local S3-compatible presigned upload size enforcement, scan and expiry cleanup                                                                                        | 1 integration test passed                                                                                                                                                                     |
| Analysis engine                | Local Python 3.14 and production-image Python 3.12                                                                                                                         | 234 tests passed in each; S3 exercised separately                                                                                                                                             |
| Model fallback and sport roles | Unconfigured/invalid provider handling, temporal player selection, role-specific metrics, real 360p CPU run                                                                | Passed local behavior checks; annotated accuracy validation remains open                                                                                                                      |
| Code quality                   | Production source indexed-access checks, tests/scripts TypeScript checks, both linters, formatter, Ruff                                                                    | Passed                                                                                                                                                                                        |
| Web                            | Node 22.24.0 lockfile install, type-check, lint, Vitest, Next.js production build                                                                                          | 1,006 tests passed; build passed                                                                                                                                                              |
| Browser                        | Chromium on local production build with synthetic sessions for four roles, 390px mobile width, private export and request review, authenticated video range reads and seek | Passed; no page errors in the exercised flows                                                                                                                                                 |
| Container runtime              | Built and booted server and engine Docker-format images on non-default ports                                                                                               | Liveness and engine deep health passed                                                                                                                                                        |
| Dependency audit               | npm audit, bun audit, Python dependency audit                                                                                                                              | Web and Bun reported zero advisories. Pillow CVE-2026-137940 remains with no fix listed by pip-audit. Engine overlay code uses Image, ImageDraw and ImageFont; no ImageMath calls were found. |

These checks used isolated local fixtures. They establish application behavior
and build compatibility on the exercised environments.

The Node 22 Turbopack build passed before the final privacy history race fix.
The final source passed the full check and a Node 22 Webpack production build
with upstream Auth0 dynamic dependency warnings. Repeating the Turbopack build
was blocked by the execution environment's internal port-binding restriction.
Hosted CI should confirm the default production build on the final revision.

## Schema 5 release rehearsal

- Local Node 22 full checks passed with 629 server unit tests and 1,009 web
  tests. Python 3.14 passed 251 engine tests and Ruff; S3 integration is
  exercised in the hosted CI database/media job.
- Fresh disposable PostgreSQL 17: 32 academy, authorization, queue, privacy,
  lease, outbox and rate-limit integration tests passed. The original
  retention test and additional execution-history retention regression passed
  separately.
- The dedicated Neon `coachxyz-staging` project supplied a copied staging-only
  release branch. On synthetic records, schema 3 initialized before the
  upgrade. A recovery branch was created before applying schema 5. The
  upgrade and a second initialization passed; both branches retained nine
  analysis rows, 12 accounts, 13 membership rows and 12 queue rows. The
  recovery branch retained schema 3 while the release branch reached schema 5.
- A separate fresh database on the release branch passed the 32-test
  managed-database suite plus the final execution-history retention regression, including the four-role HTTP journey. The longer
  timeout accommodates remote database round trips. No production connection
  string, user records or storage objects were used.
- GitHub's deployment environments currently lack reviewer protection and
  the three scoped deploy hooks have not been configured. The manual release
  workflow now checks for configured reviewers before dispatching a protected
  job. Provider dashboards must also have automatic production deployment
  disabled before merging.

## V2 increment verification (2026-12-28)

Local suites after the V2 increment pass:

| Suite              | Command                                                                                                                                              | Result                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server unit        | `cd server && DATABASE_URL= bun test`                                                                                                                | 660 pass, 58 DB-dependent skips, 0 fail (78 files)                                                                                                  |
| Server types/lint  | `cd server && bun run type-check && bun run lint`                                                                                                    | clean                                                                                                                                               |
| Web unit           | `cd web-next && npm test -- --no-file-parallelism`                                                                                                   | 1,027 pass (115 files)                                                                                                                              |
| Web types/lint     | `cd web-next && npm run type-check && npm run lint`                                                                                                  | clean                                                                                                                                               |
| Engine unit + lint | `cd engine && ruff check . && pytest tests -q` (local Python 3.14)                                                                                   | 277 pass including S3; Ruff clean                                                                                                                   |
| Shared contracts   | `node contracts/verify.mjs`                                                                                                                          | 9 contracts passed (summary/pipeline/roles/route permissions/errors/job states/upload/chat/pagination)                                              |
| Architecture check | `node scripts/architectureCheck.mjs`                                                                                                                 | passed (594 modules, 0 cycles, tier boundaries + env seam clean)                                                                                    |
| Load smoke         | local server `LOAD_PATH=/health`, 500 req / concurrency 20; CI job runs 200 req / concurrency 10                                                     | final local container 500/500 HTTP 200, 0% errors, p95 4.91 ms; earlier CI step 200/200, p95 ~2 ms (liveness only; see `docs/runbooks/capacity.md`) |
| Migrations         | `SCHEMA_VERSION = 6`; `0001`–`0004`; `migrations.test.ts` + `schemaVersion.test.ts`                                                                  | ledger verification and separate credential rehearsal passed; ownership/FK audit + expand/contract procedure in `docs/runbooks/schema-integrity.md` |
| Feature flag paths | `reports.ai_v2` route/worker/engine prompt; `analysis.compare_beta` compare provenance diff; `notifications.outbox_v2` outcome notification metadata | server/web/engine tests pass; off paths preserve legacy behavior; rollout + retirement tracking in `docs/runbooks/staged-rollout.md`                |

Additional local regression and recovery qualification on this working tree:

| Verification                                                                                 | Observed result                                                                                                                                 |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL 17, fresh loopback-only Podman database, `RUN_ACADEMY_DB_TESTS=1 bun test`        | 708 pass, 4 separate-suite skips, 0 failures                                                                                                    |
| Separate retention database and JUnit gate                                                   | 1 pass, zero skips, 26 assertions                                                                                                               |
| HTTP organization and identity smoke, no Resend key                                          | 52 checks passed, expected email 501 responses                                                                                                  |
| `pg_dump -Fc` → independent `pg_restore` → `SCHEMA_MIGRATION_MODE=verify bun run migrate`    | Schema 6 verified, all four migration checksums matched; read-only role with SELECT grants also verified                                        |
| Web production build, Node 24.22.1                                                           | Webpack passed with existing Auth0 dynamic dependency warnings; default Turbopack failed to bind its internal compiler port in this environment |
| `seedPersonas.mjs` and `verifyPersonas.mjs` against local PostgreSQL, built web and Chromium | All six personas passed; row-level scope, invite/audit denials and athlete-specific objective visibility verified                               |
| Engine S3 integration, cached local MinIO image                                              | Included in the 277 passing engine tests                                                                                                        |

Both current Dockerfiles built locally with Podman in Docker image format. The server (Bun 1.5.0) and engine (Python 3.12.16) booted on non-default loopback ports, returned 200 from their health endpoints and passed their built-in container healthchecks. The cross-tier synthetic-media smoke exited zero, exercising upload, analysis, authenticated byte ranges, reanalysis, cooldown, deletion and revoked download. The exact CI store and academy JUnit gates passed 38 and 35 tests with zero skips, respectively. The isolated import gate passed 1 test with 11 assertions, including rollback of a partial import.

The principal-engineering review identified and fixed out-of-order webhook delivery during backoff, premature engine lock release, terminal-state artifact exposure, cancellation cleanup races, stale report publication, malformed feature rollout expansion and per-instance bypass of configured shared rate limits. HTTP metrics now record native Response, named-status and early-denial responses accurately. Audit rows persist and expose the stable bounded request correlation ID, which is also used by engine calls and error logs. Global error and engine slow-request logs use route templates; raw Uvicorn access paths are disabled. Nine local Prometheus alert definitions are in `infrastructure/observability/prometheus-alerts.yml`; hosted syntax/threshold calibration remains open. AI report publication now commits the report, polling state and fenced durable queue completion in one Postgres transaction. Expired leases cannot be renewed or publish results before a reclaim. Camera-cut tracking now resets spatial anchors, preserves cut boundaries in checkpoints and withholds frame-space maps across shots. These synthetic tests establish behavior and safety boundaries. Independently annotated athlete identity and event-accuracy validation remains open.

The execution-state inventory CLI provides a read-only reconciliation manifest for SQLite migration rehearsal. The isolated PostgreSQL import rehearsal now preserves and reconciles all six SQLite tables and both sequence high-water marks with idempotent replay. The initial rehearsal left the runtime backend and distributed worker fencing open. The December 29 qualification below supersedes that status. SQLite still requires one authoritative engine instance.

At this earlier checkpoint hosted CI, managed recovery and staging qualification were open. The current release status above supersedes that checkpoint. Hosted media recovery, observability, annotated sports datasets, privacy counsel review and deployment approvals remain open. Local runs use synthetic fixtures; hosted release evidence must reference a committed revision.

## Approval gates

Before starting hosted staging, obtain explicit approval for the target
environment and verify it is isolated from production data and credentials.
After the branch is committed and CI runs, require all relevant jobs to pass
on that exact revision. Keep the privacy policy draft private until counsel
and product review completes.

Staging should then verify:

- Managed Postgres backup recovery to a separate branch, schema upgrade to
  the current version (schema 6 adds additive indexes over the schema 5
  rehearsal) and repeat initialization, existing account links, data counts,
  job queue recovery, and tenant isolation (synthetic staging branch passed).
- Auth0 sign-in and invitation acceptance with owner, head coach, junior
  coach and athlete test accounts, including real callback and email
  verification behavior.
- Synthetic uploads through the hosted browser, both configured storage modes,
  cancellation, range playback, provider-unavailable analysis fallback and
  cleanup delivery. Confirm the service-token identity boundary and all
  public limits.
- Real transactional email with approved test recipients, and privacy request
  handling through the operator workflow.
- Retention preview counts, cancellation backlog, disk/storage capacity and
  protected deep health endpoints. Confirm the configured provider's media
  recovery procedures independently.
- An authorized annotated video evaluation across supported sports, roles,
  resolutions and camera cuts. See [analysis quality validation](analysis-quality-validation.md).

## Rollout and rollback

1. Record the exact tested revision, previous runnable revision, database
   schema version, deployment configuration, and backup identifiers. Verify
   an isolated restore before any production schema change.
2. Obtain approval for the staging release. Deploy the compatible engine and
   server, then the web tier. Keep server retention in preview. Confirm
   the engine retention mode separately because its storage lifecycle is
   independent.
3. Record staging checks and obtain production approval. Arrange a maintenance
   window or controlled write-drain for a schema change, including the durable
   queue and SQLite state. Take an authorized database and media backup with
   known recovery boundaries, then apply the tested revision.
4. Check deep health, queue claims, Auth0, permission gates and media playback.
   Keep retention deletion disabled or in preview until the operator approves
   the observed candidate counts. Monitor failures and cancellation backlog.
5. For a failed rollout, stop new writes and drain or preserve queued work.
   Prefer a schema-compatible corrective revision. Schema version 5's
   downgrade guard intentionally rejects an older server against a newer DB.
   Returning to the old schema requires a separately approved restoration or
   forward migration with reconciliation of all intervening writes. A database
   restore cannot recover missing media; use the matching engine/storage backup.
6. Rehearse the procedure on staging and record evidence before enabling
   destructive retention or claiming recovery guarantees.

No production deployment, merge or production migration was performed during
these checks.

## Shared engine runtime and upload workflow checkpoint (2026-12-29)

- PostgreSQL engine state is now an opt-in runtime with a versioned schema,
  bounded connection pool, fenced execution leases, cross-process recovery and
  attempt-scoped S3 artifact publication. The earlier isolated PostgreSQL/MinIO
  run passed 282 engine tests, including five shared-runtime checks. The resumed
  system Python 3.14 run passed 276 tests with six infrastructure-dependent
  skips. The later attempt-wide deletion check requires the dedicated integration
  fixtures again.
- The current web workflow uses native upload controls, shared upload/scan
  progress, durable-job progress with cancellation and recovery, and distinct
  guest, player and academy permissions. Signed-in public uploads honor the
  150 MB cap. Guest analysis stays on the public route, and queued or scanning
  durable jobs preserve server-side cancellation.
- The local production Webpack build passed using synthetic Auth0 configuration.
  Chromium at 390px verified the guest video chooser opens from the keyboard,
  invalid-file feedback appears and the document has no horizontal overflow.
  The same mobile browser verified the public workflow with intercepted scan,
  enqueue and status responses, including athlete selection, queued progress,
  remaining on the public route and exactly one cancellation request. CI now
  checks the upload control for the six authenticated personas as well.
- After a workspace restart, the temporary database/MinIO services could no
  longer be reached. Podman could not create a user namespace, and the system
  Docker socket denied access.
  The current verification command `DATABASE_URL= npm run check` passed with
  660 server tests (59 database skips), 1,033 web tests and nine contracts.
  The architecture guard checked 599 modules without cycles. The final engine
  readiness, telemetry and API regression run passed 21 tests.
  Current database-backed cancellation and shared-runtime HTTP/retention checks
  are wired into the CI gates and still require a runnable isolated environment.
  No hosted rollout was made.

## Completed isolated PostgreSQL, S3 and browser qualification (2026-12-29)

Local container access could not be restored in the managed workspace, so the
same PostgreSQL 17.12 and MinIO release used by the test design ran as dedicated
native processes on loopback. No application production credentials or data
were used. The web source was copied into a temporary build directory and
served on separate ports from the user's existing application.

| Gate                                           | Observed result                                                                                                                                                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fresh PostgreSQL server suite                  | 709 passed, 0 failed; 4 retention/import skips exercised separately                                                                                                                                                                                                            |
| PostgreSQL retention and engine SQLite import  | Both isolated JUnit gates passed, 26 and 11 assertions                                                                                                                                                                                                                         |
| Organization HTTP workflow                     | 52 passed, 0 failed                                                                                                                                                                                                                                                            |
| Full Python engine suite, PG and MinIO enabled | 282 passed, **zero skips**, including two-process fencing and attempt-wide artifact deletion                                                                                                                                                                                   |
| HTTP media workflow                            | Two shared engine processes, scan, analysis, authenticated byte ranges, reanalysis, original analysis deletion and revoked download passed                                                                                                                                     |
| Native PostgreSQL schema 6 backup and restore  | `SCHEMA_MIGRATION_MODE=verify` and `verifyMigration.ts` passed                                                                                                                                                                                                                 |
| Engine state and media restore                 | Independent restored database and S3 bucket, 14 copied objects, 1 completed analysis, all 13 registered artifact checksums verified                                                                                                                                            |
| Local production web build                     | Webpack, Node 24, synthetic Auth0 configuration, dedicated web/API origins; passed with existing Auth0 dynamic dependency warnings                                                                                                                                             |
| Root checks                                    | 660 server unit tests (59 DB-dependent skips); 1,035 web tests; typecheck, lint, formatting, 9 contracts, 599-module architecture guard with zero cycles                                                                                                                       |
| Real six-persona Chromium qualification        | Owner, head coach, two team-scoped junior coaches, and both players all passed role floors, record/roster scope, coaching follow-up, mobile upload, real presigned S3 POST, durable analysis completion, private range reads and decoded playback/seek without mobile overflow |
| Cross-scope media                              | Four out-of-team or out-of-athlete download attempts correctly denied                                                                                                                                                                                                          |
| Anonymous guest                                | Real S3 upload and completion on the public page; decoded playback, seek, byte ranges, actual persisted bearer cancellation and reset passed                                                                                                                                   |
| Final fixture reconciliation                   | 14 completed browser jobs, 2 anonymous cancellations, all 196 registered S3 artifacts checksum-verified, both queues fully drained                                                                                                                                             |

The role run exposed and corrected two deployment-relevant issues: the
production CSP had no exact allowlist for browser-direct object-storage POST
origins, and the dashboard detail page rendered the original incomplete RSC
snapshot after a terminal status arrived. `STORAGE_UPLOAD_ORIGINS` now accepts
explicit HTTPS or local loopback origins. The detail view renders the authorized
terminal result immediately and refreshes persisted metadata once. Browser
checks also select a roster athlete before opening the staff chooser and wait
for the client to finish loading before keyboard activation. The local Vitest configuration now matches CI
serial file execution because source guards create and remove temporary fixture
files in the app tree. This prevents intermittent scan failures without
narrowing the source checks.

CI now provisions PostgreSQL, MinIO and two synthetic engine replicas in the
browser job. It runs real uploads for all six personas and the guest via
`PERSONA_MEDIA_FILE`, decoded playback, cancellation and scope checks. The
synthetic pose/model fixture deliberately avoids external provider calls.
At this local checkpoint hosted CI and managed-provider verification were still pending. See the current release status for their subsequent outcomes and the remaining staging gates.

## Concurrent workload and failover qualification (2026-12-29)

A further local pass qualified two API replicas with PostgreSQL-backed rate
limits alongside two shared engine replicas. Both replicas passed liveness,
protected readiness and authenticated read load gates. The final five- and
20-admission rungs completed all 25 analyses and range reads with exactly 25
engine attempts, no duplicate results, and no failed jobs. Maximum observed
server queue wait was 19.55 seconds. A real HTTP engine process was terminated
mid-attempt; the survivor recovered the naturally expired lease and published
one authoritative result with verified artifacts. A standalone actual MediaPipe
engine loaded its cached lite model and abstained on a blank synthetic video
with `NO_PLAYERS_DETECTED`, without Gemini configured.

Verified-account status polling keys and bounded retries of explicitly busy
presigned scan slots were added as capacity corrections. The local capacity
probe now uses the current engine API, valid athlete indices and terminal job
polling. See [capacity](capacity.md) for the measured timings, memory and
reproduction command. The provider model and video fixtures remain synthetic
for the multi-job ladder; hosted provider cost and capacity are unmeasured.

The final requalification after these changes passed 710 database-backed server
tests (4 isolated retention/import skips, already separately passed), 283 engine
tests with zero skips, 661 server unit tests with 59 database-dependent skips,
and 1,037 frontend tests. The 600-module architecture guard, nine contracts,
TypeScript, lint, formatting and the production build passed. The corrected
capacity and worker-crash tests are mandatory in the updated PostgreSQL CI job.

Final fresh Chromium qualification also passed all six role-specific S3
journeys, decoded playback and seeking, and real guest completion/cancellation.
A controlled busy-slot rejection in the browser produced exactly one S3 POST
and two scan-from-key requests for the same object, followed by a completed
analysis. The resulting eight completed jobs had all 112 S3 artifact checksums
verified, one anonymous cancellation remained durably cancelled, and both
execution queues were fully drained. All disposable qualification services were
stopped after verification.

### Hosted staging qualification — 29 December 2026

- Staging-only revisions `547c83d` and `5c017cd` were pushed with user approval. `main` and the existing production Render services were untouched. The GitHub `staging` environment now requires the repository owner to review deployments and restricts them to `codex/staging`.
- GitHub Actions run `52491450117` passed the Bun server, Python engine, production container images, PostgreSQL academy workflows and six-persona Chromium qualification (plus guest). The web job failed a formatter check. Revision `5c017cd` corrected formatting and added a publisher image origin regression test; the next web run exposed stale reachability documentation, regenerated from `scripts/webReachability.mjs`.
- Actual Neon staging PostgreSQL 17.12 was reachable, with 33 public tables and existing staging data. A separate release verification branch was created from the staging parent. Its migration must be verified through a secure provider connection; a local command embedding the credential was rejected by automatic approval review.
- Actual Auth0 OpenID discovery and Resend domain metadata both returned HTTP 200. The configured Gemini credential returned HTTP 401. No email was sent. Both engine and server had the same failing Gemini key. Staging Vercel lacked its own Auth0 client credentials and backend URL.
- Four probed ESPN feeds returned HTTP 200 with 77 total articles and zero media entries. News cards display source-supplied images only where specifically licensed. Optional `NEWS_LICENSED_IMAGE_SOURCES` and `NEWS_IMAGE_ORIGINS` support separately licensed image feeds without enabling pending or prohibited headline sources.
- Local storage remains selectable for a single engine, with a persistent data volume required for retention across restarts. Multi-replica configuration requires a shared database and object store; hosted CI uses isolated PostgreSQL and MinIO for these tests.

Final hosted gate: `0661c8c485f548944818cd4623b39b76a5e260bb` passed all six jobs in [GitHub Actions run 52492553816](https://github.com/pulkit777exe/coach-xyz/actions/runs/52492553816). The local full check was also green (1,039 web tests, 661 server unit tests and 59 database-gated skips, nine shared contracts, no architecture cycles). The Render service creation request returned HTTP 400 because the workspace had exhausted its free-tier quota; no staging Render service or paid resource was created. The existing Vercel staging project was configured for `web-next` and received a new staging-only service token, but has no deployment yet. The user elected to wait for the next free quota reset and declined automatic rescheduling.

Managed database recovery: actual Neon snapshot `snap-noisy-smoke-bgjln4j8` of staging restored into the independent `staging-recovery-0661c8c` branch. PostgreSQL 17.12, 33 public tables, 1 coach user, 3 organizations and 1 analysis matched both the source staging branch and the separate release verification clone. No parent branch was replaced. The application schema migration on a real staging clone, provider-backed hosted browser journeys, valid Gemini inference and Auth0 login still require the isolated hosting and credentials. The production `main` SHA remained `5b094d88cc83a80e2309ad02be002d3adf0fd5f9`.

## Managed authentication migration

The application is being migrated to Neon Managed Better Auth on an isolated staging verification branch. The preceding Auth0 status entries describe the prior candidate. See [authentication](../AUTHENTICATION.md) for the new provider, identity migration requirements, test evidence and current cutover blockers.

## Private Blob migration candidate (2027-01-01)

The intended hosted media backend is Vercel Private Blob. Local disk remains the development default, and existing S3 installations are supported for compatibility. The engine calls a service-token-protected API control plane for scoped signed URLs and metadata. Upload, engine scratch transfer and authorized media playback can bypass the API byte path. The store credential remains on the API. Hosted environments use distinct namespaces and should use separate private stores when available.

The supplied private store ID matched the read-write credential. A live isolated probe passed signed PUT, metadata size, HTTP 206 byte-range GET and HTTP 403 anonymous denial, then removed the probe. The live opt-in engine integration passed direct upload size enforcement, immutable source protection, scan, completed analysis, independently generated annotated video, original/annotated ranges, duration and cleanup. A separate provider test verified reusable server-side signing material still enforces the per-URL maximum byte count (403 oversized, 200 authorized). The first six-persona browser run exercised actual Blob uploads and completed analyses with isolated PostgreSQL and the local auth/model fixtures. It identified a cross-origin JavaScript range-request failure that prompted a compatibility fix: the native video element explicitly requests direct playback, while ordinary downloads and range fetches use the same-origin stream. One player journey encountered transient provider/lease failures. Provider retries and pooled connections were added. The corrected browser run passed all six authenticated personas and the guest using real Private Blob and isolated PostgreSQL 17 with two engine replicas. Scope denials, authenticated source playback, seek, byte-range streaming, guest cancellation and mobile upload passed; 113 test namespace objects were removed. All 52 organization HTTP smoke checks passed. Local suites passed with 691 server tests (61 database-gated skips), 1,035 web tests and 290 engine tests (8 integration-gated skips).

The staging Blueprint declares Blob and isolated shared PostgreSQL state, with auto-deployment disabled. Production remains gated. See [local setup](../../setup.md) for credential placement and the [Vercel SDK](https://vercel.com/docs/vercel-blob/using-blob-sdk) for signed URL semantics.

The free Render staging API and engine were created from `codex/staging` after the quota reset. The API deployed successfully. The initial engine boot exposed Neon pooler rejection of startup `statement_timeout`; configure the direct Neon endpoint for the engine-owned pool. Both staging services retain disabled automatic deployments.

Hosted staging qualification then passed against the actual Free Render API and engine, separate Neon staging PostgreSQL schema and private Vercel Blob store. A six-second authorized basketball excerpt detected two subjects with actual MediaPipe, completed a pose-fallback analysis, returned a source grant with HTTP 206 byte-range playback, completed a deferred annotated export, and returned the annotated stream with HTTP 206. The disposable analysis and its source were removed through the application and Blob control plane, and the staging history row was verified absent. The isolated `coachxyz-staging.vercel.app/login` responded HTTP 200. Production project deployment remains paused. All three configured Gemini keys still returned HTTP 401 to a read-only provider check.
