# CoachXYZ architecture

Current architecture for the schema 6 release candidate, verified on 29 December 2026. See [release evidence](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md) for the distinction between isolated qualification and hosted provider verification.

## 1. Service boundaries

```mermaid
flowchart LR
    Browser --> Web[Next.js web]
    Browser --> API[Bun / Elysia API]
    Web --> Auth[Neon Managed Better Auth]
    Web -->|Verified identity proxy| API
    API --> DB[(PostgreSQL application state and jobs)]
    API --> Engine[FastAPI analysis engine]
    Engine --> State[(SQLite or PostgreSQL execution state)]
    Engine --> Media[(Vercel Private Blob / local volume / S3)]
    Engine --> Models[MediaPipe and Gemini]
    API --> Email[Resend]
    Browser -. Scoped direct upload .-> Media
```

| Tier | Responsibilities |
| --- | --- |
| `web-next/` | Public upload, coach dashboard, player hub, authenticated RSC and client interaction, identity and media proxies. |
| `server/` | Identity and permission enforcement, organization data, transactional admission and quotas, durable jobs, history, share capabilities, email, audit and notifications. |
| `engine/` | Player scan, analysis, evidence, annotated output, media storage, execution state, chat and report model calls. |
| `contracts/` | Versioned analysis, role, permission, upload, chat, error, pagination and job-state contracts checked by CI. |

The stack uses Next.js 16, React 19, Tailwind 4, Bun/Elysia and Python/FastAPI. Exact dependency versions belong to the app manifests and lockfiles. Docker uses Python 3.12. CI uses Node 22 and npm for the web, Bun for the API, and Python 3.12 for the engine.

## 2. Persistence and execution

The application is Redis-free. PostgreSQL is the API's durable source of truth and queue broker. See [durable state](docs/DURABLE_STATE.md).

| Data | Source of truth |
| --- | --- |
| People and workspace | `coach_users`, `organizations`, `org_members`, `org_invites`, `teams`, `team_memberships`, `students` |
| Training and academy | `attendance`, `schedule_events`, `matches`, `seasons`, `training_plans`, `training_objectives`, `performance_metrics`, `wellness_checkins`, `coach_reports`, `subscriptions` |
| Video and analysis | `videos`, `analysis_history`, `analysis_stages`, `findings`, `coach_finding_reviews`, `clips`, `player_events` |
| Conversation, sharing and account | `chat_messages`, `video_conversations`, `share_tokens`, `coach_notifications`, `audit_logs`, `privacy_requests` |
| Durable execution and usage | `server_jobs`, `job_attempts`, `job_events`, `outbox_events`, `ai_report_jobs`, `usage_records`, `rate_limit_buckets` |

DDL is defined in `server/migrations/` with a checksummed migration ledger and schema downgrade guard. `server/src/lib/historyStore.ts` coordinates migration or verify-only startup, and `dbSchema.ts` declares schema version 6. Attendance and metrics uniqueness is organization-scoped. Tenant isolation is enforced by scoped queries and server capabilities. See [schema integrity](docs/runbooks/schema-integrity.md).

API workers claim PostgreSQL jobs using `FOR UPDATE SKIP LOCKED`, renew expiring leases and fence writes by attempt. Durable retries, status reconciliation and outbox delivery preserve state across restarts. Shared PostgreSQL rate limits are configurable for multi-instance APIs. The default limiter is in-process.

The engine owns its separate scan sessions, jobs, events and checkpoints. SQLite and local media under `DATA_DIR` are the simplest single-instance configuration. Hosted engines use Vercel Private Blob through the API control-plane signer. Legacy S3 media remains supported. Multiple engines sharing execution require a provisioned PostgreSQL execution schema and common Blob or S3-compatible storage, with per-process scratch directories and fenced publication. See [shared engine state](docs/runbooks/engine-shared-state.md), [scaling](SCALING.md) and [recovery](docs/runbooks/disaster-recovery.md).

## 3. Analysis request flows

### Upload and scan

1. The web prepares an upload and obtains signed attribution for authenticated users.
2. For local storage the API streams multipart upload to the engine. For Private Blob or S3 it requests an upload intent and the browser uploads directly to object storage. The API issues operation-scoped Blob URLs, and the engine streams video bytes directly from Blob. Scan-from-key validates the upload and returns the scan session and detected athlete candidates.
3. The user selects an athlete, sport/role and camera angle where applicable. The scan session links to the raw media object and supports expiry and cleanup.

### Admission and analysis

1. `POST /api/analyze-video` or the self-scoped player admission route validates permissions, session, limits and idempotency. The API records history and enqueues a durable job.
2. The worker submits an idempotent engine job. The engine pipeline prepares media, tracks from the selected athlete observation in both directions within its shot, detects candidate events, reviews shot-bounded context, measures, renders and publishes output. The optional local and bundled container person detector provides independent body localization for large athletes with partial poses. Observed landmarks remain the technique evidence. Checkpoints and execution leases preserve recoverable state.
3. The web polls `/api/job-status/:jobId` with bounded retries and status reconciliation. Engine stage events are persisted separately. Guest and authenticated cancellation respect job capability and ownership. The user can return to an admitted job later.
4. The API persists the versioned summary and findings and publishes outcome notifications. The UI presents confirmed evidence separately from uncertain/candidate moments. A missing measurement stays unavailable. Model review failure falls back to supported pose-based outputs and review guidance.

### Playback, curation and coaching

Authenticated playback traverses the session-aware web media handler and the server download capability. Byte range requests support seeking. Findings and clips use scoped management routes. Chat uses persisted `chat_messages`, with model context grounded in the saved result. Reanalysis and compare retain provenance and respect rollout/usage policy. Coaches can assign practice objectives to students. Share links use revocable, expiring hash-only capability tokens.

New annotated outputs preserve the source timeline, including clips with no confirmed actions. Candidate captions identify unreviewed moments, and the browser player retains native controls with a separate event timeline. The analysis result owns the canonical selected-athlete observations and model checksums. See the [annotated quality and playback plan](docs/runbooks/analysis-quality-validation.md).

The analysis contract is schema 5, distinct from server database schema 6. It records evidence source, measurement validity, confidence, event state, provenance, and quality/failure information. The experimental aggregate is not a validated performance or selection score. See [engine API](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/engine/README.md), [research alignment](docs/RESEARCH_ALIGNMENT.md) and [analysis validation](docs/runbooks/analysis-quality-validation.md).

## 4. Authentication and authorization

Neon Managed Better Auth establishes the web session. `web-next/proxy.ts` is authentication middleware. The allowlisted service proxy forwards `/api/org|auth|email|me/*` with `x-service-token` and `x-verified-auth0-id` from the verified session. `server/src/lib/serviceGuard.ts` rejects invalid service credentials and identity mismatches. Browser-direct capability routes use signed, expiring `x-attribution`, session or job capabilities and scoped checks. Never trust browser-provided account IDs as identity.

Organization membership roles are owner, head coach, junior coach and player. Team membership controls coach visibility and the linked student controls player visibility. The six tested personas include two junior coaches and two players with separate scopes, plus owner and head coach. Guest upload is covered separately. Account origin roles and membership permissions serve different purposes. See [codebase map](docs/CODEBASE_MAP.md) and [role contracts](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/contracts/README.md).

The managed identity is namespaced as `neon|<id>` and linked by unique verified email to existing canonical account keys. The application retains its legacy database ownership columns and service headers for data continuity. See [authentication migration](docs/AUTHENTICATION.md).

The web's permission mirror controls affordances. The API is the authorization boundary. Production requires a shared service token and explicit CORS origins. Secrets and signed capabilities are excluded from logs. Privacy exports are bounded and self-scoped, and organization-wide or media requests require review. Retention is configurable with preview and apply modes. See [security](SECURITY.md) and [privacy requests](docs/runbooks/privacy-requests.md).

## 5. Web architecture

Dashboard RSC pages use `lib/serverData.ts` and `lib/session.ts` for request-local React caching and fresh data. Entity facades are retained for client components and route handlers. Interactivity uses plain fetch and race guards. Heavy visualizations use lazy client chunks. Semantic light/dark tokens and 9UI primitives govern styling. See [design foundations](docs/DESIGN_FOUNDATIONS.md), [frontend audit](docs/runbooks/frontend-audit.md) and [manual QA](docs/runbooks/manual-qa.md).

News is restricted by a publisher licensing registry and a kill switch. Images can be rendered from a separately licensed publisher feed and explicitly permitted HTTPS origins. The current approved ESPN configuration permits headlines and links by default. See [sports data](docs/SPORTS_DATA.md).

## 6. Deployment and operations

The intended topology is Vercel web, Render API and engine, and Neon/PostgreSQL. Repository blueprints disable automatic deployment. Actual production provider settings must be verified because they may differ from the repository. The release workflow pins a successful CI SHA, restricts branch and requires environment review. Staging is isolated from production, with free compute preferred. Local disk must be persistent to retain media across restarts. Configure a bucket only when required by the deployment mode.

Use [setup](setup.md), [deployment](docs/runbooks/deploy.md), [CI parity](docs/runbooks/ci-parity.md), [capacity](docs/runbooks/capacity.md), [observability](docs/runbooks/observability.md) and [release verification](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md). Open provider and accuracy gates are recorded with actual evidence there.

## 7. Code ownership

Use [codebase map](docs/CODEBASE_MAP.md) to locate domain modules, [AGENTS.md](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/AGENTS.md) for implementation conventions, and [architecture decisions](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/adr/README.md) for enduring trade-offs. Critical invariants are tested by the shared contracts, `scripts/architectureCheck.mjs`, database suites, engine suites and six-persona Chromium qualification.
