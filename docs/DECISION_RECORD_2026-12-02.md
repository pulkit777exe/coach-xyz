# Decision Record - 2026-12-02

Owner decisions received from user. These decisions are binding for implementation unless explicitly changed.

## A. Product decisions

| ID | Decision | Choice | Notes |
|---|---|---:|---|
| A1 | Invite redeem confirmation behavior | **A - Keep explicit confirmation** | No automatic redemption. Current safer behavior kept. |
| A2 | Analysis mutation authorization | **B - Dedicated capabilities** | Introduce dedicated `analysis.manage` / `analysis.delete` capabilities with role mapping, route checks, UI gating, tests, and audit documentation. |
| A3 | Email export recipient allowlist | **A - Keep existing allowlist** | Do not broaden recipient access without explicit product/privacy decision. |
| A4 | Unlinked-analysis sharing | **A - Owner-only** | Keep owner-only access until ownership and organizational scope are explicit. |
| A5 | Audit governance | **A - Define and enforce minimum policy** | See policy below. |

### A5 Minimum audit policy

- **Retention:** 365 days initially, configurable subject to legal and contractual requirements.
- **Required fields:** actor, organization, action, resource, timestamp, outcome, correlation ID.
- **Redaction:** Never store secrets, tokens, credentials, or unnecessary personal data.
- **Review owner:** Designated Product/Security Owner.
- **Alert channels:** Central security alerts and operations email.

## B. Env / DB / release gates

| ID | Decision | Choice | Notes |
|---|---|---:|---|
| B1 | Neon/staging DB smoke | **Run** | Execute documented SQL checks and provide evidence before release claims. Blocked on env/access in this session. |
| B2 | Legacy `video_key` backfill | **Defer** | Do not backfill without reliable source-video mappings. |
| B3 | Live smoke | **Defer** | Blocked until required credentials/services are available. |
| B4 | Clean-worktree release gate | **Propose split plan** | Isolate intended changes into clean worktree/branch and establish reproducible release baseline. |

## C. V2 priorities

| ID | Area | Priority | Notes |
|---|---|---:|---|
| C1 | V2-A Conversation history/model | **Medium** | After higher-risk release/product work. |
| C2 | V2-B Structured drill cards | **High** | Prioritize coach editing and drill assignment workflows. |
| C3 | V2-C Comparison / deep-dive | **High** | Prioritize reanalysis cost/tier controls, cost instrumentation, and provenance correctness before expanding deep-dive usage. |

## D. Public sports data / news decisions (2026-12-03)

| ID | Decision | Choice | Notes |
|---|---|---|---|
| D1 | Newsroom licensing | **Restrict to permitted sources** | Licensed headlines and links with attribution; separately licensed publisher-supplied images are supported following the 29 December update. Per-source registry and kill switch remain required. |
| D2 | Stats provider | **Quality review before selection** | Sportradar for official six-sport provenance; SportsDataIO + Sportmonks/Cricsheet for commercial mid-market; BALLDONTLIE prototype only. Budget decision pending. |
| D3 | Cricket source | **Cricsheet historical; Sportmonks live if needed** | Sportradar if official ICC/ECB/CPL provenance is required. |
| D4 | Heatmap scope | **Frame-space activity first** | No shot chart, court position, or distance claims until calibration and ball tracking exist. Phase 1 `movement_map` (24×14 hip/foot occupancy, translation-only camera gate) is implemented in the dirty worktree; release gate pending. |
| D5 | Post-game linkage | **Manual link + context card** | Read-only external context with source, timestamp, attribution; never merge into measured form scores. |

See `docs/SPORTS_DATA.md` for licensing, quality, and phasing.

## Implementation status (2026-12-02, this session)

- **A1:** Implemented previously/kept (explicit invite confirmation). No change.
- **A2:** Implemented in code (pending clean-worktree release gate/full verification). Added `analysis.manage` and `analysis.delete` to server/web permission matrices and TEAM_GATED; auth analysis mutation routes (`cancel`, `patch/rename`, `delete`, `reanalyze`) now enforce the dedicated capabilities with existing TEAM_GATED fail-closed behavior and self-owner bypass preserved; web detail/chat UI gates manage/delete actions via `analysisDetailCapabilities`; targeted server/web tests added/updated.
- **A3:** Kept existing email export recipient allowlist (owner, active org member, or target student email). No behavior change; explicit coverage still recommended in release slice.
- **A4:** Kept unlinked-analysis sharing owner-only until ownership/scope explicit. No behavior change; explicit coverage still recommended in release slice.
- **A5:** Partially implemented (code-enforceable minimums). `audit_logs` schema includes `correlation_id` (idempotent ADD COLUMN in dbSchema); `server/src/lib/audit.ts` now writes/reads `correlation_id`, derives request correlation IDs, redacts sensitive meta keys/values (tokens/secrets/credentials/passwords/cookies/authorization/bearer/api keys), and exposes `AUDIT_RETENTION_DAYS` (default 365, clamped 30-3650) plus `pruneAuditLogs()` for a documented retention plan. **Not yet complete:** audit-log pruning is not auto-scheduled (avoid undocumented DB-write behavior); staging/prod schema migration must follow documented verified plan; review owner and alert channels remain process/policy requirements to be wired/configured by designated Product/Security Owner and ops.

## Global constraints

- No silent behavior changes.
- No database writes or backfills without a documented, verified plan.
- Every behavior-changing implementation must include tests, audit coverage, and documentation.
- Do not claim release readiness until clean-worktree gate, staging DB checks, CI parity, and applicable live smoke tests have evidence.
- Implement in small, independently reviewable changes.
- Complete release blockers before expanding V2 functionality.

## 29 December 2026 release update

The owner approved the staging-only candidate, free-tier staging setup, and publisher-supplied news images subject to source rights. Hosted CI passed; Render free-tier quota blocks hosted staging until reset. No production deployment is authorized. The owner declined an automatic retry schedule. See [release verification](runbooks/hardening-verification.md).
