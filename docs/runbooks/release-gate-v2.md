# Release gate / V2 readiness checklist

Status: draft checklist for CoachXYZ release hardening and V2 increments. Use on a clean baseline branch/worktree; do not treat dirty-worktree local runs as release evidence.

## 1. Local/CI gates (required before release)

Run from repo root unless noted.

```bash
npm run check            # typecheck + lint + tests + format:check (server + web-next)
npm run build            # web-next next build
node contracts/verify.mjs
cd server && DATABASE_URL= bun test  # server unit suite (DB suites skip)
cd web-next && npm test -- --no-file-parallelism
cd engine && .venv/bin/pytest tests -q
```

Mandatory DB suites run in the CI `postgres` job and are guarded by
`bun scripts/assertJunit.ts` (skipped/empty tests fail). Locally follow
`docs/runbooks/ci-parity.md#postgres-ci-job-postgres`. Capacity gates follow
`docs/runbooks/capacity.md`; security/DR/rollout checklists live in
`docs/runbooks/secrets-rotation.md`, `docs/runbooks/disaster-recovery.md` and
`docs/runbooks/staged-rollout.md`.

CI parity: follow `docs/runbooks/ci-parity.md`. Verify Node/npm parity for web-next as used by CI.

**Known env-sensitive failures (not release evidence):**

- `server/tests/clipsStore.test.ts` may timeout when DB unreachable/slow.
- `web-next/lib/__tests__/dateSingleSource.test.ts` may ENOENT on `app/__fixture_parallel` in some environments; investigate before release if present.

## 2. Live smoke (env-blocked)

Requires: `DATABASE_URL`/Neon, `SERVICE_TOKEN` on server+web, Auth0, Resend (for email flows), running server/web/engine.

```bash
npm run smoke                          # server/scripts/smokeOrgHttp.ts
cd server && bun scripts/smokeTwoFaces.ts  # if configured
```

Manual QA: follow `docs/runbooks/manual-qa.md`. Cover upload/analyze, chat, share, download, invite/report/attendance email, role-scoped org flows.

## 3. DB migration smoke (Neon/staging)

Verify on staging/Neon before production. Capture SQL output and app startup logs.

### 3.1 `schedule_events.team_id`

Code: `server/src/lib/dbSchema.ts` adds column/index with `IF NOT EXISTS`.

```sql
select column_name, data_type, is_nullable
from information_schema.columns
where table_name = 'schedule_events' and column_name = 'team_id';

select indexname, indexdef
from pg_indexes
where tablename = 'schedule_events' and indexname like '%team_id%';

select count(*) as total,
       count(team_id) as with_team_id,
       count(*) - count(team_id) as null_team_id
from schedule_events;

-- Idempotency smoke
alter table schedule_events add column if not exists team_id uuid;
create index if not exists schedule_events_team_id_idx on schedule_events (team_id);
```

Checks:

- App startup twice succeeds (schema init idempotent).
- Existing schedule reads/writes unaffected.
- Team-scoped schedule queries return expected rows; null-team legacy rows handled as intended.

### 3.2 `share_tokens.token_hash`

Code: `server/src/lib/historyStore.ts` `migrateShareTokensToHash()` runs in `ensureInitialized`; bounded batches (20 x 500), sets `token_hash = sha256(token)` and `token = hash` where `token_hash is null`. Schema: `server/src/lib/dbSchema.ts` defines `share_tokens(token pk, token_hash, ..., expires_at)`.

```sql
select count(*) as total,
       count(token_hash) as with_hash,
       count(*) filter (where token_hash is null) as null_hash
from share_tokens;

select token, token_hash, created_at, expires_at
from share_tokens
where token_hash is null
   or token !~ '^[a-f0-9]{64}$'
   or token_hash !~ '^[a-f0-9]{64}$'
limit 50;

select count(*) filter (where token <> token_hash) as token_mismatch
from share_tokens;

select indexname, indexdef from pg_indexes where tablename = 'share_tokens';
```

Checks:

- App startup twice succeeds; migration is idempotent.
- `null_hash = 0`, `token_mismatch = 0` after migration.
- Existing valid share links resolve via hashed lookup; revoked/expired links behave as before.
- Monitor logs for migration completion/errors.
- Schema debt: `token` PK currently stores hash for migrated/new rows; plan explicit rename/debt migration later.

### 3.3 `analysis_history` reanalysis/provenance columns

Code: `server/src/lib/dbSchema.ts` adds `video_key`, `reanalyzed_from_job_id`, `analysis_kind` (default `standard`) with `IF NOT EXISTS` alters.

```sql
select column_name, data_type, column_default, is_nullable
from information_schema.columns
where table_name = 'analysis_history'
  and column_name in ('video_key', 'reanalyzed_from_job_id', 'analysis_kind')
order by column_name;

select count(*) as total,
       count(video_key) as with_video_key,
       count(reanalyzed_from_job_id) as reanalyses,
       count(*) filter (where analysis_kind = 'reanalyze') as reanalyze_kind
from analysis_history;
```

Checks:

- App startup twice succeeds; alters idempotent.
- New analyses persist `video_key` when available; old rows may have null `video_key` (expected).
- Reanalysis endpoint refuses when `video_key` missing (409 `SOURCE_VIDEO_UNAVAILABLE`), enforces 24h/source cooldown, org quota, `analysis.manage` authz (TEAM_GATED, fail-closed on missing scope), and writes `reanalyzed_from_job_id`/`analysis_kind='reanalyze'`/audit `analysis.reanalyzed`.

## 4. Policy decisions (must resolve before changing behavior)

| Decision                   | Current behavior                                                                                                                                                                                                                                                                     | Options                                                                                                                                                                                                                                                                                                            | Recommendation                                                | Code hooks                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Analysis mutation authz    | **A2 implemented (2026-12-02):** dedicated `analysis.manage`/`analysis.delete` capabilities added to server/web permission matrices and TEAM_GATED; cancel/rename/reanalyze require `analysis.manage`, delete requires `analysis.delete`; UI gates detail/chat actions; tests added. | Keep TEAM_GATED fail-closed behavior; extend with explicit ownership/scope decisions if broadened                                                                                                                                                                                                                  | Done in code; verify in clean-worktree gate                   | `server/src/lib/permissions.ts`, `web-next/lib/permissions.ts`, `server/src/routes/auth.ts`, `web-next/components/AnalysisDetailClient.tsx`, tests |
| Email export recipients    | Org owner, active org members, or target student email allowed                                                                                                                                                                                                                       | A) keep; B) org owner/members only; C) student email only with explicit org setting + audit                                                                                                                                                                                                                        | Product/legal decision                                        | email export/report routes, mailer, audit, tests                                                                                                   |
| Unlinked analysis sharing  | Team-scoped staff denied for unlinked analyses; owner-only                                                                                                                                                                                                                           | A) keep owner-only; B) allow with explicit org-wide permission; C) require linking before sharing                                                                                                                                                                                                                  | A or C until ownership explicit                               | `server/src/routes/share.ts`, permissions, UI, tests                                                                                               |
| Audit governance           | **A5 partially implemented (2026-12-02):** `correlation_id` added to audit schema/type/write/read; request correlation IDs derived; sensitive meta redaction added in `audit()`; `AUDIT_RETENTION_DAYS` (default 365, clamped 30-3650) and `pruneAuditLogs()` added.                 | Apply DB migration via documented verified plan before staging/prod; wire/schedule pruning only with approved retention plan; assign Designated Product/Security Owner; configure central security alerts + operations email for sensitive exports/deletes/shares; expand emitter coverage and outcome conventions | Before release claim / before expanding audit surface         | `server/src/lib/audit.ts`, `server/src/lib/dbSchema.ts`, `server/src/lib/orgRoute.ts`, web AuditLog type, runbook/docs                             |
| Invite redeem confirmation | Explicit "Accept invitation" click required before redeeming single-use token (changed from auto-redeem on mount)                                                                                                                                                                    | A) keep explicit confirmation; B) revert to auto-redeem; C) auto-redeem with clearer pre-redeem warning and audit                                                                                                                                                                                                  | A preferred for single-use token safety; confirm with product | `web-next/components/AcceptInviteClient.tsx`, invite accept route/tests                                                                            |

No silent behavior change: implement only selected option with tests, audit, and docs.

### News licensing gate (implemented 2026-12-03)

- `web-next/lib/news.ts` is the source of truth. Only feeds with
  `licenseStatus: 'approved'` are fetched; `pending` and `prohibited` entries stay in the
  registry as review records.
- Current state: **ESPN approved text-only** (unmodified headline, link back, “Provided by
  ESPN”, no advertising in feed content, no summaries/images); **BBC pending** (business
  RSS permission needed); **Guardian and Sky prohibited** (personal/non-commercial terms).
- `canShowSummary` / `canShowImages` must both be false unless the reviewed terms cover
  them. The parser drops the field rather than hiding it in the UI.
- `NEWS_ENABLED_SOURCES` is a comma-separated kill switch. Unset = all approved feeds; an
  empty value disables the Newsroom. It can never enable a pending/prohibited feed.
- Tests: `web-next/lib/__tests__/news.test.ts` covers registry approval, attribution,
  summary/image restrictions, kill switch, and fetch failures.
- Before release: re-check ESPN’s RSS terms and record the review date; the Newsroom
  section is now in privacy/terms; obtain BBC permission only if cricket/tennis coverage
  is required. If ESPN is rejected by counsel, change its status to `pending` or
  `prohibited` — no route/UI change is needed, and the page will show the paused state.
- Do not add a new feed without its terms URL, attribution, summary/image permissions, and
  a test assertion that rejected sources are not enabled.

### A5 audit governance minimums (policy/process)

- **Retention:** `AUDIT_RETENTION_DAYS` defaults to 365 (clamped 30-3650) in `server/src/lib/audit.ts`; `pruneAuditLogs()` exists. `AUDIT_PRUNE_ENABLED=false` by default; when set `true`, worker sweeps call `pruneAuditLogs()` (DB delete). Do **not** enable in staging/prod without a documented, verified retention/backup/rollback plan. No DB writes/backfills without a documented, verified plan.
- **Required fields:** audit records include actor (`actor_auth0_id`), organization (`org_auth0_id`), action, resource (`resource_type`/`resource_id`), timestamp (`created_at`), outcome (`result`), and correlation ID (`correlation_id`). Request correlation ID is derived from `x-request-id` or generated UUID.
- **Redaction:** `audit()` redacts sensitive meta keys/values (tokens/secrets/credentials/passwords/cookies/authorization/api keys/service tokens/bearer) and truncates oversized strings. Emitters must still avoid placing unnecessary personal data in meta.
- **Review owner:** Designated Product/Security Owner (process owner; assign by name in ops/security roster before release claim).
- **Alert channels:** Central security alerts and operations email (process/integration; configure routing for sensitive exports/deletes/shares before release claim).

## 5. V2 completion status

### V2-A Conversation history/model — partial

Done: recent analyses sidebar, search/filter/rename, chat switching.
Remaining: dedicated conversation model/metadata, message counts/unread, server-side pagination/filter, pin/archive, clearer provenance.

### V2-B Structured drill cards — partial

Done: `AnalysisSummaryDrillCard` read model + fallback from `priority_drill`/focus areas; ResultsSummary card rendering.
Remaining: engine-emitted structured `drill_cards` in summary contract/prompt, export/PDF schema, chat drill-card rendering/actions, coach edit/assignment workflow.

### V2-C Comparison / deep-dive — partial

Done: beta compare page (`/dashboard/compare`), compare/new-analysis/source-compare links from analysis detail; conservative reanalysis endpoint/UI with `analysis.manage` permission check, 24h/source cooldown, shared org daily analysis quota, source `video_key` guard, provenance fields (`reanalyzed_from_job_id`, `analysis_kind`), usage record `analysis_reanalyze`, and audit `analysis.reanalyzed`.
Remaining: stricter reanalysis controls/gating (no separate reanalysis cost/tier gate today; reanalysis shares org daily analysis quota; model/params fixed to source/default); legacy analyses with null `video_key` cannot be deep-dive reanalyzed until backfilled (env/DB-gated manual process). Blocked by product/schema/instrumentation decisions: saved comparisons, trend comparisons, cost UI. Remaining UI: richer provenance diff visualization.

### V2-D Frame-space activity map — Phase 1 implemented (dirty worktree, release-gated)

Done: additive `movement_map` in the engine summary contract (24×14 hip/foot-midpoint
occupancy, samples/coverage/time range, translation-only camera gate), web read model,
activity card, and tests. The card is hidden for old summaries and withholds the grid when
the camera is classified as panning. It explicitly says the map is camera-relative and is
not court position, distance, speed, or a shot chart. A sport-specific focus view uses the
more visible wrist landmark (basketball/baseball/cricket/hockey/tennis) or more visible ankle (kick)
(football); these are pose landmarks, not equipment tracking.
Remaining: clean-worktree port and release gate; camera-motion estimation is
translation-only (zoom reports `unknown`); no court calibration, ball tracking, distance,
or shot charts until a separate CV workstream exists.

## 6. Release evidence to capture

- Git SHA / branch / clean worktree confirmation.
- Command outputs for gates above.
- DB smoke SQL outputs and startup logs.
- Manual QA checklist with pass/fail and screenshots for key flows.
- Policy decision record and corresponding code/test changes.
- Known env-blocked items and explicit sign-off.
