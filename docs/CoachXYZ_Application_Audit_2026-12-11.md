# CoachXYZ application correctness and launch audit

11 December 2026 · Release reviewed at `d059343d68abfa9f292762bc091c530592532213`

## 1. Release verdict

**Suitable for a supervised demo. Hold a general paid or academy rollout until the launch gates below pass.** The application has a working three-tier implementation, substantial regression coverage, and a live public frontend. The release still has concrete defects in organization membership on a freshly initialized database, cancellation, media seeking, and analysis lifecycle consistency. The quality of pose measurements and model judgments on representative athlete footage remains unverified.

The most urgent fix is small and already present locally. The released membership implementation queries `users` seven times, while the application schema and login sync use `coach_users`. A fresh database created by this repo will fail those queries. The checked-in tests and the deployed public homepage can both pass while an academy cannot load memberships or invites.

| Rank | Finding | Impact | Evidence |
| --- | --- | --- | --- |
| 1 | F01 · Membership reads the wrong table | Staff, org switching, owner bootstrap and invitations can fail on the shipped schema | Confirmed code/schema contradiction |
| 2 | F02 · Cancel targets a missing engine route | A cancelled job can continue processing or publish a result | Confirmed route mismatch and missing durable cancellation in the traced path |
| 3 | F03–F04 · Source, result and deletion lifecycles diverge | Reports can outlive video, reanalysis can fail, retention promises exceed the implemented lifecycle | Confirmed defaults and call paths, runtime impact depends on deployment configuration |
| 4 | F05 · Video endpoint advertises byte ranges without handling them | Timestamp review can require downloading the file or fail to seek reliably | Confirmed HTTP contract mismatch |
| 5 | F06–F07 · Queue and result transitions can diverge | Orphaned rows, incomplete history and capacity overruns under faults or concurrency | Confirmed control flow, failure-mode tests still needed |
| 6 | F08–F12 · Insufficient evidence for analysis quality and like-for-like comparison | Plausible scores and narratives can overstate what a clip supports | Confirmed algorithm and UI behavior, real-footage performance unmeasured |
| 7 | F13–F16 · Pricing, health and CI gates are incomplete | Preview success does not establish a reliable paid workflow or a healthy backend | Verified public pages and repo configuration |

### Revision and scope

- **Release baseline.** GitHub `main` and the clean sibling worktree both resolved to `d059343`. I extracted that commit into an isolated directory for code inspection and tests. The commit contains 655 tracked paths, including 379 under `web-next`, 150 under `server` and 74 under `engine`. [GitHub release commit](https://github.com/pulkit777exe/coach-xyz/commit/d059343d68abfa9f292762bc091c530592532213)
- **Local workspace.** The original checkout is on `coachxyz/local-before-sync` at `0aebd13`. It showed 252 status entries. A byte comparison against the release found two changed tracked server source files and one released test absent locally. A new attendance test, draft notes and research artifacts are also outside the release. Most of the 252 entries represent work already incorporated into the release. The local delta is described in §6.
- **Depth.** The audit traced the core video path, identity and organization workflows, persistence, user-visible failure paths and release tooling. The feature register records evidence or the missing test for each surface. It does not assign a pass to every route, UI control, device or provider on the basis of a shared test suite.
- **Audit boundaries.** Public pages and the signed-out login boundary were inspected in production. Production write operations, authenticated roles, private footage, actual email delivery and paid capacity were outside the observed runs. No application code or deployment settings were changed.

## 2. Verification ledger

| Check | Result | What this proves |
| --- | --- | --- |
| GitHub PR CI | Engine, server and Next.js jobs passed on final PR head `19f19a8` | CI build, audits, lint, typechecks and suites on the pre-merge PR revision. The query for workflow runs on the merge SHA returned none. [CI run](https://github.com/pulkit777exe/coach-xyz/actions/runs/48553356373) |
| Vercel production | `coach0` reports `READY`, target `production`, Git SHA `d059343`, alias `coach0.vercel.app` | The merged frontend build was deployed. [Deployment](https://vercel.com/pulkit777exes-projects/coach0/DFuzZ16jxMq3erMQyvoxF4sWPgZd) |
| Live public interface | Home and pricing rendered. Signed-out `/dashboard` redirected to Auth0 Universal Login | Page delivery, public navigation and signed-out gate. The Auth0 screen exposed a development tenant label and the project name `coach0`. [Production site](https://coach0.vercel.app/) |
| Web tests | **929 passed**, 97 files. Web lint and type checking passed | Local released source against installed dependencies. The test suite emitted a jsdom document-navigation notice. |
| Server tests | **503 passed**, 13 opt-in Postgres tests skipped, 51 files. Type checking passed. Lint exited successfully with 14 warnings | The route, policy, validation and mock-persistence tests pass. The skipped tests cover real DB membership, chat, clips and notifications. |
| Engine tests | **212 passed**, two dependency warnings. Ruff passed | Fixture-based API, analysis, export and rendering behavior. The first run inherited ambient proxy configuration and five tests requiring HTTP client construction failed with missing SOCKS support. The full rerun cleared inherited proxy variables for the mocked suite and passed. |
| Formatting gate | **Failed** on 14 files | GitHub CI and the root developer quality gate differ. See F15. |
| Connected Neon catalog | A read-only query to the connected `coach0` default `neondb` returned no `coach_users`, `users`, `server_jobs`, `schedule_events` or `share_tokens` in `public` | The connected catalog cannot be used as evidence for the deployed application. Root and server dotenv configs target different Neon endpoints, and neither endpoint matched the connected endpoint after normalizing the pooler suffix. The actual Render database remains unidentified from the inspected evidence. |
| Local unpublished server delta | **506 passed**, 13 skipped, 52 files. Type checking passed. The new attendance test file passed all three tests | The local edits pass mock-backed checks. They still need a schema-correct DB and a transaction rollback integration test. |
| End-to-end production evidence | Public browser check only. No verified Render runtime revision or authenticated workflow smoke | Vercel readiness and mocked suites leave uploads, worker integration, protected access, live Gemini, media storage and Resend delivery open. |

## 3. How the application works

```mermaid
flowchart LR
  B["Browser"] --> W["Next.js and Auth0"]
  B --> S["Bun API"]
  W --> S
  S --> P["Postgres queue and history"]
  S --> E["Python analysis engine"]
```

The browser uses Next.js for login, the coach dashboard and player hub. Identity-bearing org and account requests cross the Next.js service proxy. The upload UI uses the capability flow, with upload intent, scan progress, athlete selection, admission, polling and results. The Bun API persists organization data and claims jobs from Postgres. The Python engine decodes the clip, tracks one target athlete, finds candidate moments, asks the configured model to review selected footage, builds evidence, and renders artifacts. Engine SQLite tracks sessions and jobs. The video files live in local storage or an S3-compatible backend. These stores have independent lifecycles.

| Stage | Existing behavior | Correctness condition |
| --- | --- | --- |
| Upload and scan | Upload intent, size/type checks, direct-to-storage option, streamed scan progress | The accepted file is decodable, and the intent owns the exact session, angle and object |
| Athlete selection | Scan returns candidate players and permits explicit selection or automatic tracking | The selected athlete stays selected through occlusion, angle changes and retry |
| Admission | Authorization, rate limits, organization quota, history creation and queue enqueue | One accepted action yields one durable job with enough immutable input to run |
| Worker claim | Postgres due-job claim uses `FOR UPDATE SKIP LOCKED`, with retry and stuck-job recovery | Transient failures preserve results, cancellations remain terminal, and concurrent claims obey capacity |
| Analysis | Pose landmarks, motion candidates, model review or degraded fallback, criterion evidence | Missing evidence stays missing, timestamps map back to the original clip, and the same athlete/action is measured |
| Results | Canonical engine summary, Postgres-backed history, clip playback, findings, drills, comparison | Status, exported values, visible video and confidence agree across all consumers |
| Distribution | Private video, public share summary, reports, mail and player self-service | Every output uses the right scope, lifetime, consent and delivery status |

## 4. Detailed findings

### F01 · Organization membership SQL targets a relation the app does not create

**Priority P0 · Confirmed against the release schema.** `server/src/lib/orgMembers.ts` references `users` in owner creation, member lookup/listing, membership enumeration and invitation lookup. The schema defines `coach_users` and `server/src/lib/users.ts` reads and writes that relation. An independently created compatibility relation could conceal the issue in a particular deployment. A fresh database initialized by this code has no such relation. When membership enumeration is unavailable, the web org resolver can fall back to the caller’s own workspace, which can make missing membership look like an empty or personal workspace instead of a backend error.

**Correction and acceptance.** Bring forward the local table-name fix in isolation. Retain the existing transaction tests and update their expected SQL. Initialize an isolated Postgres database from the shipped schema, then sign in as a fresh owner and invited staff member, list memberships, switch orgs and verify player/staff resolution. Check whether the deployed database has an accidental compatibility view or schema dependency before removing any database objects. [Membership queries](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/orgMembers.ts#L75) · [Schema](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/dbSchema.ts#L309) · [Org resolution](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/lib/orgContext.ts#L18)

### F02 · Cancel acknowledges success through an engine route that does not exist

**Priority P0 · Confirmed interface mismatch.** The Bun cancel route calls `failEngineJobForServerJob`. Its engine client posts to `/fail/{engineJobId}` and treats 404 as a no-op. The released FastAPI router exposes `POST /jobs/{job_id}/cancel`. The Bun handler persists a terminal cancelled-looking history state and returns success, while the traced handler has no durable queue transition to prevent a queued claim. A running worker can continue into analysis and publication. Worker failure handling uses the same obsolete client method. Even switching the client endpoint leaves cancellation-before-engine-create and cancellation-versus-completion to resolve.

**Correction and acceptance.** Use the canonical engine cancel contract and preserve an explicit terminal cancellation state in Postgres. Make claim, completion, retry and result persistence respect that state. Test cancellation before claim, during tracking, during model processing, during rendering, after completion, twice in parallel, and while the engine is temporarily unreachable. Verify history, engine artifacts, notification state and quota behavior against the same job ID. [Cancel handler](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/auth.ts#L505) · [Engine client](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/engine.ts#L244) · [FastAPI routes](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/routes/jobs.py#L66)

### F03 · Media lifetimes disagree across storage, history and reanalysis

**Priority P0 for paid/persistent use · Confirmed defaults and blueprint.** The Render blueprint declares no persistent engine disk or object-store environment. Local engine data contains SQLite, source media and result videos. Under repo defaults, raw scan sessions expire after six hours and expiry deletes their files. Engine results expire after seven days. Server history defaults to 365 days. Postgres may therefore advertise a complete job after its playable result has expired or been lost. Object storage preserves blobs across restarts when correctly configured, but does not itself make an ephemeral local SQLite session registry durable. The deployed Render settings were not inspected.

**Correction and acceptance.** Define and show expiry separately for sources, result videos, derived data and history. Tie source lifetime to job and retry references, and maintain a durable source manifest. Persist engine state or make it reconstructible. Confirm replay, authorized download, reanalysis and sharing after a controlled engine redeploy and after deliberately accelerated staging expiry. [Render blueprint](https://github.com/pulkit777exe/coach-xyz/blob/d059343/render.yaml#L11) · [Engine defaults](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/config.py#L88) · [Session expiry](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/sessions.py#L70) · [Result purge](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/jobs.py#L196)

### F04 · Deletion semantics fall short of the published promise

**Priority P0 policy and product gate · Confirmed call path, backup handling unverified.** The privacy page promises active-storage removal and backup purge within 30 days. The dashboard delete handler calls the obsolete engine failure helper and deletes a defined set of Postgres rows in one transaction. The FastAPI deletion endpoint exists separately and removes the engine result prefix and job metadata, but the traced dashboard action does not invoke it. Raw video, shared source references, cached tracking/judgments, previously delivered emails and backups require separate ownership and lifecycle rules. Removing the server row makes share resolution fail, which is valuable, but it does not establish physical deletion or backup purge. The public account-deletion process also needs an operations audit before it is promised.

**Correction and acceptance.** Make access revocation immediate, and schedule durable deletion with retry, reconciliation and proof of completion. Resolve shared-source reference counting and record retention at each processor and backup layer. Align copy with the actual tracked workflow. Use disposable staging fixtures to check share revocation, engine media deletion, cache expiry and audit retention separately. [Privacy wording](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/app/privacy/page.tsx#L36) · [Delete handler](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/auth.ts#L545) · [Postgres deletion](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/analyses.ts#L334) · [Engine deletion](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/routes/jobs.py#L76)

### F05 · Playback and timestamp seeking lack end-to-end HTTP range support

**Priority P1 · Confirmed server implementation.** The video response advertises `Accept-Ranges: bytes`, but the Bun route does not pass the incoming range to the engine request and reconstructs the response without the upstream partial status or `Content-Range`. The new dashboard seek controls prove UI intent and focus behavior. They do not establish that a native player can jump to an unbuffered offset on large footage. The download counter and sensitive-action audit currently occur on response creation, which also conflates initiating playback with completing an export.

**Correction and acceptance.** Support proper partial reads through Next.js, Bun and the actual storage backend. Validate normal, satisfiable, suffix and unsatisfiable range requests, including `206`, `416`, length and content-range semantics. Test from Safari and Chromium with a constrained connection and a late timestamp, keeping signed media access and private caching intact. Distinguish playback requests from an explicit export. [Download route](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/download.ts#L31) · [Upstream client](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/engine.ts#L185)

### F06 · Admission and finalization are weaker than the durable queue suggests

**Priority P1 · Confirmed code paths.** Admission persists history and then enqueues through separate operations. Report admission similarly initializes a report job before enqueue. A failure between the two writes can leave a row claiming to be in progress with no corresponding queue item. On the completion side, the processor logs and swallows persistence errors or a missing engine status and returns success. The worker then marks the durable job complete. Browser polling may reconcile some cases when the engine is still reachable, but that needs the client to return in time. The transaction guarantee described in the architecture document is broader than these traced paths.

**Correction and acceptance.** Use one transaction for each history/queue creation pair. Make retries use a stable client admission key where a transport retry should represent the same intent. Require a durable, monotonic result transition before acknowledging queue success, or reconcile from a durable result reference. Inject DB and upstream failures at each boundary and verify no orphaned row, lost result or duplicate notification. [Admission](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/admission.ts#L179) · [Enqueue and completion](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/workerLifecycle.ts#L72) · [Processor](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/workerJobs.ts#L130)

### F07 · Slow queue claims and independent quotas leave concurrency gaps

**Priority P1 · Control-flow deduction.** The poll timer can start another drain while earlier claims are awaiting Postgres. Capacity is computed from in-flight counters before the claims return. Atomic row claims prevent two SQL workers taking the same row at the same time, but overlapping drains can claim different rows against the same local capacity. The organization daily limit and 24-hour reanalysis cooldown perform reads before admission writes. Parallel requests can pass before either is persisted. Rate limits are in memory and per process. Counters reset on restart and cannot enforce a hard global cap after scaling. The quota’s SQL day and retry timer should also share the same explicit timezone contract.

**Correction and acceptance.** Serialize or reserve local drain capacity before awaiting a claim. Fence terminal writes by claim attempt or lease. Use an atomic quota reservation and cooldown key for business-critical limits. Test across two workers and a slow DB at a hard cap of one. Track oldest queued job, reclaim rate, retry amplification and model spend by org. [Worker drain](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/workerLifecycle.ts#L230) · [Queue claims](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/serverJobsStore.ts#L72) · [Quota](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/analysisPolicy.ts#L20)

### F08 · Reanalysis does not reliably preserve immutable input or increase analysis depth

**Priority P1 · Confirmed parameter path.** The web exposes deep-dive reanalysis and records lineage. Admission passes the original session token, player index and video key, while setting angle to null. The engine prefers session resolution and defaults to primary or another stored angle. Raw-key resolution also needs the scan registry and assigns no selected player on that path. Session expiry therefore affects a feature whose UI may still see a source key. For unchanged jobs, normal tracking and judgment caches may be reused, which is appropriate for a retry but does not prove a fresh or deeper review. Replacing an angle in the mutable session is another reason to preserve the original immutable input.

**Correction and acceptance.** Persist the exact source object and fingerprint, view, selected athlete, action and analysis settings. Define rerun modes explicitly and record actual cache reuse, compute budget and model provenance. Compare original and reanalysis on a multi-athlete, non-primary-angle clip before and after session expiry. [Reanalysis routing](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/auth.ts#L571) · [Admission parameter mapping](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/admission.ts#L427) · [Engine parameter resolution](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/job_params.py#L33)

### F09 · The headline coverage language overstates session-level support

**Priority P1 · Confirmed calculation and public copy.** The 65% measured coverage floor is enforced per event. The session composite averages scored confirmed events and separately stores the average coverage across considered events. An offline calculation with one well-observed event and nine unavailable events produced a session score of 8.0/10 at 10% average coverage, with 1 of 10 events scored. The homepage states a 65% measured coverage requirement before any aggregate score appears. Outcome success rate also divides only decisive positives and negatives, so a high success rate can coexist with many unknown outcomes. Event confidence, pose visibility, track coverage and criterion coverage are separate quantities, and none is an empirically calibrated probability of correctness.

**Correction and acceptance.** Define minimum session coverage and a minimum count of independently scored events or label the score as a measured subset. Always show denominators for confirmed, scored, decisive and unknown events. Add a fixture with one measurable rep among ten and one known result among many unknown results. Report confidence calibration by sport, camera angle and sample size. [Event aggregation](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/measure.py#L286) · [Session composite](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/result.py#L338) · [Outcome denominator](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/result.py#L569)

### F10 · Automatic sport detection happens after candidate discovery

**Priority P1 for analysis quality · Confirmed pipeline order.** The motion generator runs before model review. Without an explicit sport it uses the generic pack. After sport identification, the final sport pack can remeasure the selected moments, but a sport-specific action missed by the generic candidate generator cannot be recovered at that point. Wrist rise, wrist speed and ankle speed are search signals. Their peaks are neither annotated ground truth nor a guarantee that every repetition was found. Edge-of-clip actions, closely spaced repetitions, a moving camera and two overlapping athletes deserve separate evaluation.

**Correction and acceptance.** Offer explicit sport/action selection or rerun candidate discovery against the detected pack where appropriate. Measure missed-action rates on labelled clips for explicit and automatic mode. Show which moments were presented to the model, which were uncertain, and which were inferred by rules. [Pipeline](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/pipeline.py#L253) · [Motion thresholds](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/motion.py#L72) · [Model review windows](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/judge.py#L101)

### F11 · Video time and review evidence need a phone-footage acceptance suite

**Priority P1 · Confirmed assumption, magnitude unmeasured.** Tracking, the model proxy and annotation compute time from frame index divided by the reported FPS. That works for constant-frame-rate fixtures. Phone recordings with variable frame rate, rotation metadata, edited timestamps or unusual playback rates need timestamp-aware decoding or a normalization step. The proxy’s default review budget is 150 seconds. Gapped-window timing and omitted verdict behavior have regressions, but those regressions do not cover all phone/container cases. Retaining all tracked samples, scanning lots of frames and rendering every output frame also make a long, compressed high-resolution clip more expensive than its byte size suggests.

**Correction and acceptance.** Normalize source coordinates and times once with recorded transformation metadata, or preserve presentation timestamps across tracking, review and render. Add real phone fixtures for portrait rotation, VFR, silent video, interrupted upload, unsupported codec, corrupted tail and long high-resolution footage. Assert matching marker times across UI, CSV and rendered video. Publish duration, resolution and expected latency by mode. [Tracking timebase](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/track.py#L347) · [Proxy timebase](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/video.py#L239) · [Rendering timebase](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/render.py#L915)

### F12 · The comparison UI can imply comparability across unlike evidence

**Priority P1 product correctness · Confirmed UI behavior.** The comparison page displays two summaries side by side and includes model/detection metadata. It limits the selection list to the most recent 40 returned items and does not require matching athlete, action, view, pack version, review completeness or quality coverage before scores are shown together. Fetch errors are collapsed into empty or unavailable values. A school or coach can therefore compare different actions or evidence regimes as though they reflected training improvement.

**Correction and acceptance.** Add a comparator that explains mismatches and suppresses improvement claims across incompatible inputs. Support finding older analyses with a paged selector. Preserve the distinction between loading failure, access denial, expired artifacts and an actual empty result. Validate same-athlete repeatability across two cameras and two runs before introducing longitudinal thresholds. [Comparison page](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/app/dashboard/compare/page.tsx#L66)

### F13 · Pricing and signup present a stronger entitlement story than the code implements

**Priority P1 before selling plans · Live plus source-confirmed.** The public pricing page advertises 10 analyses/month for Free and 500/month for Pro, while both self-serve CTAs go to signup. The reviewed billing endpoint exposes a subscription snapshot, usage and daily limit. Admission uses a shared daily organization quota and tier-driven queue priority. No checkout or monthly metering workflow was found on the reviewed pricing/billing path. The newsletter form and contact form open `mailto:` drafts. They do not save submissions in the app or prove delivery. A user with no mail client sees a dead end despite a subscribe/send-style CTA.

**Correction and acceptance.** Align paid-plan language with the actual signup and manual sales process, or implement checkout, entitlement, metering, renewal and cancellation before advertising them as self-serve. Label mailto actions as email drafts or implement real form delivery with an acknowledged result. Verify a new account’s first analysis and limit behavior against the plan shown publicly. [Pricing](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/app/pricing/page.tsx#L14) · [Billing route](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/org/billing.ts) · [Newsletter form](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/components/marketing/NewsletterForm.tsx)

### F14 · Readiness and deployment gates do not prove backend usability

**Priority P1 · Confirmed workflows and health behavior.** Render probes a shallow endpoint that can return success when database, queue or media access is unavailable. The deeper status checks Postgres and the engine, but treats an engine outage as HTTP 200 degraded and does not establish model, storage or delivery readiness. The keep-alive job deliberately tolerates an unsuccessful wake attempt. Deploy hooks fire on main pushes independently of CI, and the file says the hosts also deploy through Git integration. That permits duplicate or differently timed builds if both paths are enabled. The Vercel alias is verified. The matching Render release and its actual configuration are unverified.

**Correction and acceptance.** Keep liveness lightweight. Introduce a readiness contract for required analysis dependencies and a separate heartbeat for the worker. Correlate web, server and engine revision identifiers. Establish one deployment owner or demonstrate that concurrent triggers are deduplicated. Require a staged flow using current code across all three tiers and verify the rollback path against persisted schema changes. [Health routes](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/health.ts) · [Deploy workflow](https://github.com/pulkit777exe/coach-xyz/blob/d059343/.github/workflows/deploy.yml) · [Keep-alive](https://github.com/pulkit777exe/coach-xyz/blob/d059343/.github/workflows/keepalive.yml)

### F15 · Green CI misses the real Postgres path, browser journeys and the root formatting gate

**Priority P1 · Observed.** CI runs three app jobs with useful safeguards and a real Next build. There is no browser journey job in the inspected workflow. Thirteen Postgres tests skip without integration settings. The root format check failed on 14 files, but CI does not run it. The 75.1% static test reachability figure is import reachability, distinct from line or branch coverage. jsdom interaction tests verify wiring and accessibility names, while a browser is needed for media ranges, Auth0 redirects, focus across responsive layouts, transport and storage. The initial SOCKS-related local failures also exposed a test environment dependency.

**Correction and acceptance.** Add an isolated Postgres suite running migrations and critical writes. Add a minimal browser lane for coach upload-to-result, player scope, expired share and failure recovery. Retain an independent synthetic production smoke. Align the documented root gate and CI policy, and keep formatting cleanup in a separate low-risk change. [CI workflow](https://github.com/pulkit777exe/coach-xyz/blob/d059343/.github/workflows/ci.yml) · [Reachability evidence](https://github.com/pulkit777exe/coach-xyz/blob/d059343/docs/web-reachability.txt)

### F16 · Runtime schema initialization and configuration can obscure environment mistakes

**Priority P1 · Verified code and partial live metadata.** The API self-initializes schema levels in parallel and backfills legacy share tokens at startup. This reduces initial setup steps. It also couples API availability to DDL, schema drift, application-role grants and competing instances. Git, the connected Neon project, Docker’s root dotenv and Bun’s local dotenv do not automatically identify the same target. The inspected local dotenv files point at distinct endpoints. The connected `coach0` default catalog has no CoachXYZ core relations. That does not establish the production backend’s state.

**Correction and acceptance.** Inventory exact targets privately and document one staging path. Establish migration ownership and a versioned compatibility check for fresh initialization and upgrades from real schema snapshots. Separate application readiness from starting migrations on requests. Verify org tables, attendance conflict keys, schedule team scope, share hash backfill and reanalysis fields on the actual intended database. [Schema initialization](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/historyStore.ts#L204) · [DDL](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/dbSchema.ts)

### F17 · Attendance bulk writes can leave partial updates in the release

**Priority P1 for academy operations · Confirmed path.** The released bulk helper iterates up to the route’s accepted 200 entries and issues separate upserts. A later failure can follow successful earlier writes, leaving the coach unsure what was saved. The local checkout introduces one transaction and three mock-backed tests. That is the correct direction, but the fake proves propagation of the failure rather than rollback in Postgres. The local deletion of a separate transaction suite would lose existing coverage if shipped as-is.

**Correction and acceptance.** Carry forward the transaction and retain both suites. Verify a deliberately failing middle row under real Postgres, including no persisted earlier row and coherent retry behavior. Verify duplicate students/dates, cross-team scope, invalid calendar dates, and whether one attendance record per date is adequate when a team has multiple sessions. [Bulk route](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/org/attendance.ts#L142) · [Released helper](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/lib/orgAttendance.ts#L90)

### F18 · Cache and artifact lifecycle need bounded storage and concurrency guarantees

**Priority P2 for a demo, P1 at sustained load · Confirmed gaps in traced maintenance.** The pipeline writes tracking, judgments and matchup files into a persistent cache directory. The engine maintenance paths expire sessions and purge results/events, while active-work cleanup is job-specific. No age/size cap for the pipeline’s cache was found in those paths. Cache file writes are separate from publication, concurrent work can encounter intermediate or stale cache content, and an unreadable cache is retried rather than providing a storage guarantee. Eviction or deletion behavior for cached derived athlete data should be part of operations.

**Correction and acceptance.** Add atomic cache writes, bounded eviction, metrics and a resource model for work/media/cache directories. Exercise concurrent requests for the same clip, filesystem-full handling, interrupted render, artifact publish failure and engine restart during work. [Pipeline cache](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/pipeline.py#L195) · [Maintenance](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/main.py) · [Engine purge](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/jobs.py#L196)

### F19 · Shared summaries and media availability are distinct capabilities

**Priority P2 · Confirmed response and page.** Public resolution checks expiry, handles missing analysis and redacts wellness signals. The public page presents a video availability row, but the inspected public flow exposes a summary rather than a scoped video player or media download. Availability can also be stale because it comes from the stored analysis. The share route prunes expired rows when writing tokens, so after cleanup “expired” may become “not found” rather than remaining permanently distinguishable. Both behaviors can be defensible if the UI communicates the policy.

**Correction and acceptance.** Define what a share link authorizes and what it displays. If it grants only summary access, label that directly and omit confusing media state. If it grants video, keep a scoped revocable media capability and test expiration while a tab is open. Verify revocation, team scope, wellness redaction and behavior when artifacts have aged out. [Public share response](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/share.ts#L157) · [Share page](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/app/share/%5Btoken%5D/page.tsx#L217)

### F20 · Public messaging and branding need a launch polish pass

**Priority P2 · Live and source-observed.** The home page says “Any format,” implies detection of every athlete and every repetition, and presents a 60-second analysis message. The actual upload gate accepts selected container types, pose tracking follows a target athlete, model footage has a budget, and results can abstain or take longer. Hardcoded testimonial quotes appear in the public landing UI. Their provenance was not part of this audit. The Auth0 screen exposes the dev tenant description, and the landing footer renders “Cookie settings” as text. Copy, actual browser affordances and the privacy policy should agree.

**Correction and acceptance.** Replace absolutes with supported formats, typical measured durations and the exact scope of analysis. Confirm permission for each testimonial before publishing. Use production branding for login and audit the cookie, analytics and privacy controls against actual behavior. [Landing page](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/components/LandingPage.tsx) · [Public site](https://coach0.vercel.app/)

### F21 · Support, delivery and operational diagnostics are incomplete by design

**Priority P2, rises if email is a product promise · Source-confirmed and live-unverified.** Resend integration has explicit no-provider states and scoped recipient rules. Reports and attendance exports can return a provider failure, and invite batches report per-recipient results. A provider accepting a send request does not establish delivery. The audited flow does not include a verified delivery or bounce reconciliation path. The app should distinguish queue acceptance, generation, send acceptance and delivery. For operators, captured request IDs and structured logs are a good start, while per-stage latency and queue age are needed to understand outages.

**Correction and acceptance.** Use an approved staging inbox to exercise invite receipt, replay prevention, report export and attendance export. Capture terminal delivery outcomes if the provider supports them. Inspect whether sensitive report contents and diagnostic identifiers appear in the intended retention and redaction policies. [Email routes](https://github.com/pulkit777exe/coach-xyz/blob/d059343/server/src/routes/email.ts) · [Reports UI](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/components/org/ReportsClient.tsx)

## 5. Feature-by-feature correctness register

“Tested” below means a relevant repository test or fixture ran. “Traced” means the source path was checked. “Live” applies only to an observed production interaction. A status applies to the behavior stated in that row.

### 5.1 Identity, access and organization workflows

| Surface | What exists and what is supported by evidence | Smallest next correctness check |
| --- | --- | --- |
| Auth0 login, signup and logout | Live signed-out dashboard redirect worked. Auth0 middleware runs in Next.js and account/role reads use cached request-local data. Callback, verified email, account linking and logout were traced only. | Login and logout as a fresh coach, invited staff member and linked player. Check return destination, session expiry and an unverified email. |
| API identity boundary | Next.js forwards a scoped allowlist through the service proxy. Bun verifies the shared service credential and a verified subject. Direct capability operations use signed attribution where required. Guard, attribution and mint tests passed. | Verify the configured URLs, shared credentials and token lifecycle in staging from the browser through both API tiers. |
| Org switching and personal fallback | Preferred org is selected against memberships. Staff and player faces are separated. Falling back on membership unavailability can make outages look like a new workspace. F01 applies. | Make an org service read fail and confirm the UI shows a retryable org outage. Test switching while two tabs have different workspaces. |
| Member role changes, removal and invitations | Role and scope checks, invitation hashing, expiry and transaction-backed acceptance are present. Membership table mismatch affects important real-SQL paths. | Run owner and scoped-staff cases on the real schema. Check duplicate acceptance, expiry, revocation, attempted self-escalation and last-owner invariants through ordinary role workflows. |
| Students and roster | Roster CRUD, import, lookup, assignment and scoped student detail are implemented. Route and validation tests ran. | Import mixed valid and invalid rows, resolve duplicate email and international names, then confirm persisted counts and a CSV round trip. |
| Teams and seasons | Team management and seasons are implemented with scope-aware routes. | Transfer a player between teams and check current and historical visibility. Exercise empty teams, archived seasons and removal with dependent records. |
| Attendance | Daily student records, batch support, summary and export are implemented. Released bulk writes have partial-write risk, and the local transaction correction is unpublished. | Simulate DB failure after an earlier row, concurrent coach edits and two sessions on the same date. Document how the single daily mark is intended to work. |
| Schedule | Calendar, event create/edit/delete and team-aware filters were traced. | Verify timezone boundaries, all-day events, locale week start, team visibility, cancellation status and staff access with no teams. |
| Objectives and training plans | Objective and plan routes exist with org scope and dashboard views. | Complete an objective, change dates or assign a plan as different roles. Check empty, loading, stale-save and player-visible states. |
| Wellness | Wellness checks have dedicated scope rules and a public share redaction path. Relevant contract tests ran. | Verify medical privilege and ordinary coach/player boundaries using synthetic details. Confirm export, share, recommendation and audit surfaces handle the same scope. |
| Performance and trends | Metrics and event histories feed player and coach views. Input validation and contract tests ran. | Test timezone, duplicate timestamps, units, low event counts, games with no decisive result and player reassignment. |
| Competition data | The org competition API implements seasons and matches. A complete daily match-analysis workflow was not established. | Trace a match entry through result editing, team scope, report rendering and player visibility. Keep market-facing claims aligned with implemented match features. |
| Player self-service and self upload | Own-scope API and player hub tests ran. Player has self upload and read surfaces for analyses, objectives, attendance, reports and schedule. | Log in as two disposable linked players and inspect what each can view, download and upload. Cover unlinked player, multiple affiliations and transfer during an active session. |
| Settings and privacy | Account, profile, preferences and org settings are implemented. Privacy copy describes data rights and account deletion requests. | Validate the entire request, review and completion flow and the user-facing receipt. Exercise server profile failure, stale role/session and cross-device preference persistence. |
| Notifications and audit | Notification APIs and SSE plus audit logging exist. Real DB notification cases were among the skips. | Test reconnect, duplicates, initial catch-up, permission changes and read persistence. Review action coverage and access to exports on the intended database. |

### 5.2 Clip upload, processing and output

| Surface | What exists and what is supported by evidence | Smallest next correctness check |
| --- | --- | --- |
| Public upload vs coach and player upload | Public landing has a live file chooser. Dashboard and player have separate entry surfaces over common transport and polling code. | Submit the same synthetic MP4 from all three entry points and confirm consistent limits, status, ownership and history behavior. |
| File limits and mode selection | There are client and server size gates and a signed direct-to-storage policy for object storage. Documented maximum is 500 MB. | Test exact size limit, zero byte, unusual MIME, file extension mismatch, long footage, HTTP interruption, browser resume/retry and CORS of the real bucket. |
| Scan progress and scan session | Progress is streamed and scan sessions have SQLite-backed expiry. The browser has an idle watchdog. | Exercise slow connections, two uploads at once, disconnect after upload and tab reload. Show clear progress, last update and recoverable error states. |
| Athlete detection and identity | Detector builds player candidates. The tracker uses visual matching and emits structured identity failures. Fixture tests cover controlled action and crossing. | Use occlusion, repeated uniforms, handoff, body leaving frame and returning. Compare selected identity with manually annotated identity per segment. |
| Alternate angle handling | Engine sessions can store multiple angles. Single analyses resolve one selected source. Camera gates limit measurement eligibility when conditions are unsupported. | Select primary and secondary clips of the same athlete, then rename/replace an angle, reanalyse and confirm exact source/view provenance. Describe the feature as single-view per run unless true fusion is added. |
| Analysis job state | Postgres admission, durable queue, engine polling and retry paths exist. Some persistence and cancellation contracts diverge. F02 and F06 apply. | Close the browser mid-job, restart a worker, reconnect later and confirm exactly one correctly finalized history entry. |
| Media watch and findings | Dashboard can seek from findings and moments. Test coverage includes focus and seek wiring. F05 covers the transport gap. | Verify duration, 0-second marker, final marker, unbuffered late marker, expired media and missing render on Safari and Chromium. |
| Findings review and clips | Org access, finding review and clips endpoints exist. Help confirm that each visible review action persists through reload and that historical findings retain the intended review state. | Approve and flag separate findings, reload, create a clip at event boundaries and verify the persisted actor, state and time range. |
| Results and drill cards | Versioned summary normalization, score/coverage separation, structured drill cues and history rendering exist. Legacy compatibility tests passed. | Exercise a legacy result, a current result, no events, mixed unknown/confirmed outcomes and a missing artifact. Verify drill provenance and avoid generic coaching cues presented as measured findings. |
| Analysis chat | SSE streaming and persistence paths are implemented, with degraded fallback. Scope and route contracts passed. Real DB chat tests skipped. | Stream over a slow connection, refresh, cancel, resend, clear and check history ordering. Verify model context, fallback labeling and references on the correct analysis. |
| Compare and deep-dive | A beta comparison page and persisted parent lineage exist. F08 and F12 apply. | Compare like-for-like clips across repeated runs, and reject or clearly qualify differences in source, pack, action, camera and evidence completeness. |
| Share and revoke | Public summaries include expiry and a redacted parent result. Routes include mint and revoke. | Open from a signed-out browser, verify no unintended health data, revoke, then verify reload and expiration with media missing. |
| Output exports | The engine produces result/manifest, evidence, event and measurement exports plus media and thumbnails where available. UI exposes only selected artifacts through the reviewed workflows. | Compare canonical JSON, CSV and UI numbers for the same event and verify spreadsheet escaping, unit consistency, actual download availability and export permissions. |
| Historical data and search | Analysis history has pagination and filters. Global and sidebar search have scoped UI paths. | Search older items, confirm stale responses do not overwrite newer searches, verify empty and backend-error states, and check performance at realistic academy volume. |
| AI reports | Reports have generation, queue, persistence and output paths. Report creation and AI generation have different capability checks. | Generate from sparse, normal and mixed-scope data, verify view/export visibility, confirm final status survives refresh and ensure AI prose matches cited facts. |
| Email send | Scoped recipients, optional Resend configuration and failure handling exist. | Use an approved staging address to check no-config status, accepted send, actual delivery, bounce, mixed invite results and audit events. |

### 5.3 Product, UX, and operability

| Surface | Audit note | Acceptance evidence needed |
| --- | --- | --- |
| Public content | Home and pricing rendered live. Landing promises need tightening. About, features, blog, contact, privacy and terms routes exist. | Public path checklist, page metadata, mobile and keyboard navigation, descriptive CTA destinations and empty/error pages. |
| Dashboards by role | Role-specific navigation, data fetches and dashboard shell exist. Signed-out redirect is verified. Signed-in mobile and desktop layouts are open. | Test owner, medical, coach, analyst and player at narrow/mobile and wide breakpoints with keyboard and reduced motion. |
| Accessibility | The web suite includes accessible-name and interaction regression tests. Those checks do not establish contrast, complete keyboard order or assistive-tech playback. | Check focus on upload, modal, timeline, sidebar, CSV import and status alerts. Review visual contrast, zoom, screen-reader announcements and touch target ergonomics. |
| Component architecture | Shared tokens and UI primitives exist. There are separate landing and dashboard entry surfaces, plus a large detail component handling multiple workflows. | Refactor only where repeated changes show real cost. Keep playback and data guards reusable, and use browser checks to prevent regressions. |
| Performance | Request-local caching is a sound fit for authenticated data. Some dashboard surfaces coordinate several reads and lists. The repo has no production runtime measurements in this audit. | Capture p50/p95 for signed-in navigation, time to first scan event, queue wait, tracking, inference, render, and time to video start. Stratify by input dimensions and cold vs warm runtime. |
| News | Code has a feed license registry, attribution and a per-source kill switch. | Confirm usage rights with the relevant owner, verify timezone/dedup/parser behavior and distinguish upstream unavailability from an empty feed. This was a code audit of the gate rather than a legal review. |
| Support and onboarding | Help, support, contact and login paths exist. The contact UI delegates to the mail client. | Verify a new coach can create a workspace, invite a player and produce the first analysis without tribal knowledge. Record where help copy promises unavailable features. |
| Pricing | Public plans render and link to signup/contact. Membership billing status and queue priority are distinct from self-serve purchase and monthly metering. | Verify one consistent entitlement contract and state for upgrades, downgrades, quota exhaustion and account recovery before paid launch. |
| Logs and tracing | Sentry, structured logging and request IDs exist. | Find the same staging job in web, API and engine logs. Include stage deadline, source/result availability and manual-recovery status, while keeping sensitive metadata out of broad log access. |
| Backup and recovery | Postgres queue and history can persist independently of media. A fully aligned restore drill was not observed. | Restore metadata and playable media from a known staging snapshot and verify link invalidation, rollback and age-based cleanup. |
| Documentation | Repo has architecture, setup, manual QA and CI parity docs. Some claims lag the code, including older test counts, in-memory session language while sessions use SQLite, and the transaction assurance discussed in F06. | Derive commands and invariants from the released code and revise stale sections alongside each fix. |

## 6. The local work that has not shipped

| File in the original checkout | Local delta | Assessment |
| --- | --- | --- |
| `server/src/lib/orgMembers.ts` | Seven query sites now use `coach_users` | Ship as the first isolated fix after real-Postgres verification. |
| `server/src/lib/orgAttendance.ts` | Adds a transaction-aware upsert and runs the batch inside one transaction | Preserve. Verify rollback with a real failed statement. |
| `server/tests/setAttendanceBatch.test.ts` | Three tests for empty input, shared transaction and propagating a middle-row failure | All three passed locally. Mock tests complement DB tests. |
| `server/tests/atomicityTransactions.test.ts` | Released file is absent locally | Restore the file in the remediation branch and revise its expected relation name. Its released cases still add coverage for invitations, findings, player events and ownership. |
| Research artifacts and local notes | Unpublished report/ZIP and Markdown notes | Keep review and artifact publication separate from functional fixes. Local notes help identify staging checks but do not establish production state. |

This comparison used file bytes for paths in the released tree, then compared the original checkout’s untracked paths against that tree. Comparing Git’s local status alone would have mistaken many already-shipped files for fresh work. Use the clean `main` checkout to build new remediation commits.

## 7. Analysis quality and research validity

### What the engine can support today

- A single visible athlete tracked in one camera view, with an approximate per-action timeline and pose-based criterion estimates.
- Separate measured and qualitative evidence, plus abstention states for missing, invalid-view, or low-confidence inputs. The qualitative model can add descriptions or ratings, while measured scores stay tied to measured criteria.
- Clip-specific notes, structured drill cards where available, exportable provenance and candidate/review state.
- Frame-space activity maps. These show positions within the image, and camera motion affects interpretation. They do not represent physical pitch coverage, distances or positioning after calibration.
- Six product sport packs and a generic fallback. The repo flags the pack definitions as proposed and marks research aggregation as disabled until validated. The three explicitly researched actions are cricket off-drive, football instep kick and basketball free throw. Each sport and action needs its own evidence before extending biomechanical validity claims to other footage.

### What needs a separate validation study

- **Pose validity.** Compare landmark-derived angles against independent human annotation for each allowed view. Include camera height, angle, motion, focal length effects, occlusion, frame rate and athlete scale. Inspect the effect of smoothing and gap interpolation before using fine timing or range differences.
- **Event retrieval.** Score detection precision, recall and timing error at explicit tolerances. Break out candidate generation, model confirmation and outcome labels. Include false positives from warm-up actions, repeated attempts, athlete crossing and irrelevant parts of a clip.
- **Coaching judgment.** Use two independent qualified raters and an adjudication rule. Compare pose-only, model-only where available, rules fallback and hybrid outputs on the same held-out clips. Record agreement, uncertainty and contradiction rates.
- **Calibration.** Publish the meaning of each confidence number and measure how empirical correctness changes across its bands. Report sample counts and intervals. A visibility-derived confidence value describes visibility, and model certainty requires its own calibration.
- **Fairness and repeatability.** Sweep views, body sizes, kit, skin tones, lighting, compression, camera motion and accessibility-relevant variations. Separate performance by condition instead of presenting a pooled metric that hides gaps.
- **Scope.** Expected goals, ball speed, spin, tactical spacing, calibrated physical distances and full-match player event feeds require different evidence or additional instrumentation. The app’s own performance module already lists several such unavailable metrics.
- **Study hygiene.** Preserve dataset provenance, consent, annotation instructions, held-out splits, model and pack versions, and a result export for each configuration. Set acceptance thresholds before examining held-out results. Treat an initial pilot as feasibility evidence.

The first credible experiment would use a single bounded action, 30–50 consented clips across realistic camera conditions, two raters and held-out evaluation. That would establish a useful accuracy baseline for one trajectory. Validation for other sports, long-match analysis and athlete ranking would require separate studies.

Sources · [Engine evidence and scope](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/measure.py) · [Unavailable metrics](https://github.com/pulkit777exe/coach-xyz/blob/d059343/engine/core/performance.py) · [Sport configurations](https://github.com/pulkit777exe/coach-xyz/tree/d059343/engine/sports) · [Movement map](https://github.com/pulkit777exe/coach-xyz/blob/d059343/web-next/components/analysis/MovementMap.tsx)

## 8. Remediation order and launch gates

| Phase | Work in scope | Evidence required to close |
| --- | --- | --- |
| A · Establish a correct DB baseline | F01 and F17, restore the transaction regression, resolve F16 environment identity | DB-backed tests against both fresh schema and existing-schema upgrade. Owner, invited coach and player each see the intended workspace. A partial attendance batch rolls back. |
| B · Make the video lifecycle reliable | F02–F06 and F08 | A single linked multi-angle fixture survives normal completion, retry, cancellation and backend restart. A revoked/deleted fixture becomes unavailable as specified. Late-marker seek works with a partial response. |
| C · Validate analysis claims | F09–F12 and F20 | Session coverage and denominators agree across UI and export. Research pilot metrics are published for one action. Production copy and limitations match measured results. |
| D · Prove operational readiness | F07, F14–F16, F18, F19 and F21 | Postgres integration and browser smoke run against controlled fixtures. Readiness and rollback drills have recorded outcomes. Queue, media lifetime, retention and provider states expose meaningful monitoring. |
| E · Make paid launch coherent | F13 plus verified support, delivery and privacy operations | The advertised plan matches actual entitlements, every signup path reaches a useful first action, and the owner can verify data deletion, delivery and failure recovery. |

### Minimal staging scenario set

1. **Fresh owner to first analysis.** Sign in, bootstrap an org, choose a player from a two-person portrait recording, analyse it, close the browser, return and verify the result, drill and late timestamp.
2. **Staff and player boundary.** Invite staff with team scope, invite a player, switch org, and exercise the player’s own videos, roster and reports in independent sessions.
3. **Durability and failure.** Interrupt a slow scan, disconnect the browser during analysis, cancel queued and running jobs, and restart the engine. Confirm bounded retries, matching status and recoverable results.
4. **Clinical and report boundary.** Use synthetic wellness data and check medical role, ordinary coach, player and public share views. Send test reports to an approved staging mailbox and verify receipt.
5. **Artifact expiry and deletion.** Accelerate staging TTLs. Confirm visible availability at each lifecycle stage and verify the defined purge behavior across metadata, source, result, cache and share.
6. **Analytics validity.** Run one cold and one warm pass on each labelled fixture. Compare UI timestamps, exports, rendered video, omissions, aggregate denominators and score availability.
7. **UX and startup resilience.** Run signed-out paths, phone and desktop layouts, keyboard-only upload, narrow timeline, analytics disabled, slow API, absent email provider and expired share.
8. **Release parity.** Record Vercel, Render, engine and migration revisions. Run the same diagnostic on the release candidate and deployed stack, and verify rollback compatibility.

### Audit conclusion

The next release should prioritize **correct org membership, real cancellation, durable source/result lifetimes and reliable seeking**. Those are concrete product behaviors coaches will encounter before they benefit from more metrics or dashboards. Keep the experimental analysis labels, use representative footage to establish accuracy, and require an authenticated staging run before treating the release as ready for academies.


## Appendix · Exact formatting and integration gaps

The isolated release check reported formatting issues in the following paths. This is currently a developer quality-gate failure. It did not prevent the deployment observed in §2.

| Area | Paths |
| --- | --- |
| Server runtime | `server/src/lib/analyses.ts`, `chatTurn.ts`, `jobGuard.ts`, `orgObjectives.ts`, `registry.ts`, `teams.ts`, `workerJobs.ts` |
| Server tests | `server/tests/admission.test.ts`, `chatRoute.test.ts`, `orgScopeEnforcement.test.ts`, `workerLifecycle.test.ts` |
| Web runtime and tests | `web-next/app/dashboard/students/page.tsx`, `web-next/lib/__tests__/analysisDisplay.test.ts`, `analysisSummary.test.ts` |

The specific run covered released source with reusable local dependencies. It did not reinstall packages or re-run registry audits locally. The remote PR CI run supplied pinned-install, audit and production-build evidence. For the engine retest I removed ambient proxy variables only for the test process to isolate mocked provider construction. Server tests ran with the live database connection disabled. The Postgres read-only catalog lookup and public browser observations were separate from the fixture suites.
