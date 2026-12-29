# Staged rollout, feature flags and shadow comparison

Status: flag evaluation API and rollout runbook added 2026-12-28
(Architecture V2 Phase 15). Automatic production deploys remain disabled;
every release goes through the manual SHA-pinned workflow in
[deploy.md](deploy.md).

## Feature flags

Server-owned evaluation in `server/src/lib/featureFlags.ts`; flags are exposed
only to an authenticated caller at `GET /api/me/features` (through the
identity boundary, bucketed by verified auth0 id). Configuration comes from
the server env `FEATURE_FLAGS` JSON; the browser cannot opt itself in.

Known flags (add new names in `KNOWN_FEATURE_FLAGS` with tests):

| Flag                      | Purpose                              |
| ------------------------- | ------------------------------------ |
| `analysis.compare_beta`   | Compare/deep-dive beta surface       |
| `reports.ai_v2`           | New AI report generation path        |
| `notifications.outbox_v2` | Outbox notification delivery changes |

### Current product-path integration

| Flag                      | Integrated path                                                                                                                                                                                                                                                         | Behavior when off                                                                                                       | Verification                                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reports.ai_v2`           | `POST /api/org/:auth0Id/reports/ai` evaluates the flag for the verified caller; when on, enqueues `prompt_version: "v2"`; `runAiReportProcessor` forwards it only when present; engine `/report` validates `prompt_version` and appends `REPORT_RULES_V2` to the prompt | Payload omits `prompt_version`; worker sends the legacy request shape; engine default `v1` prompt is unchanged          | `server/tests/aiReports.test.ts`, `server/tests/workerLifecycle.test.ts`, `engine/tests/test_api.py`                                             |
| `analysis.compare_beta`   | `/dashboard/compare` reads the caller's flags server-side via `getMyFeatures()`; when on, renders an additive "Provenance differences (beta)" table built by `web-next/lib/compareBeta.ts` `provenanceDiff`                                                             | Additive beta table stays hidden; existing compare page unchanged                                                       | `web-next/lib/__tests__/compareBeta.test.ts`, `server/tests/featureFlags.test.ts`                                                                |
| `notifications.outbox_v2` | `buildAnalysisOutcomeNotification` in `server/src/lib/notificationsEvents.ts` evaluates the flag per analysis owner during outbox delivery; when on, the notification `data` adds an explicit `href`, `outcome` and `notification_version: 2`                           | Legacy notification input is byte-identical (no `href`/`outcome`/version fields) and outbox drain behavior is unchanged | `server/tests/notifications.test.ts`, `server/tests/durableExecution.postgres.test.ts` (flag-on replay row), `server/tests/featureFlags.test.ts` |

Rule shape:

```json
{
  "analysis.compare_beta": { "rollout": 10, "allow": ["auth0|qa-user"] },
  "reports.ai_v2": true,
  "notifications.outbox_v2": { "enabled": false }
}
```

- `true` / `false`: global on/off.
- `{ "enabled": false }`: hard off (overrides rollout/allow).
- `{ "rollout": 0-100 }`: deterministic percentage bucket per flag+subject
  (`sha256(flag:subject)`); missing subject fails closed.
- `{ "allow": [...] }`: explicit subject allowlist (internal testers/canaries).
- `FEATURE_FLAGS_DISABLED=1`: global kill switch; malformed JSON fails closed
  (all flags off).

Configuration lives in `server/.env.example` and the Render dashboard env.
Never put secrets or user PII in flag allowlists; auth0 ids only.

## Rollout sequence for a user-visible or risky change

1. **Local/CI gate:** tests, typecheck, lint, contracts, engine/e2e smoke and
   migration rehearsal on a fresh schema pass on the exact revision.
2. **Staging (isolated data):** deploy engine, server, then web via the manual
   workflow. Verify `/health/deep`, queue drain, outbox lag, sign-in, one
   synthetic analysis and the new behavior behind the flag.
3. **Canary in production:** deploy schema-compatible code with the flag off
   (or `allow` only internal accounts). Confirm no regression in baseline
   metrics: HTTP 5xx/p95, analysis failure rate, `lease_lost`, outbox lag,
   artifact errors.
4. **Ramp:** enable `allow` for internal QA, then `rollout: 5 → 25 → 50 →
100` with observation windows (at least one full queue drain/typical job
   duration per step). After each step check `/health/deep`,
   `/metrics` SLOs and error logs for the flag's code paths.
5. **Kill switch:** set `enabled: false`, remove the allowlist, or set
   `FEATURE_FLAGS_DISABLED=1` in Render env and redeploy; or roll back the
   tier (see [rollback.md](rollback.md)). Flags should default safe when
   absent.
6. **Retire:** once stable at 100%, remove branching/old path in a follow-up
   release and remove the flag name/env entry. Record decisions in release
   notes.

## Shadow validation guidance

For engine/model or summary-contract changes where a wrong result is worse
than a slow one:

- Run the new path in parallel against recorded/synthetic samples offline
  (`engine/evaluation/harness.py`) before any user traffic; compare against
  the previous implementation with the same annotation/protocol and record
  abstention/confidence outcomes (see
  [analysis-quality-validation.md](../analysis-quality-validation.md)).
- In staging, dual-run new and old model/prompt settings on synthetic clips;
  persist only the evaluated output, compare schema validity, event counts,
  quality/abstention flags, latency and cost. Never expose shadow output to
  end users until promoted.
- For database/schema changes, use the expand/contract pattern: add
  additive columns/tables with a numbered `server/migrations` file and bump
  `SCHEMA_VERSION`; deploy code that tolerates both shapes; backfill in
  bounded batches with verification; drop old shape only in a later approved
  release after rollback horizon. Schema downgrade guard stays intact.

## Shadow/legacy component retirement checklist

Record one row per flagged change when it is opened for rollout (copy into
release notes or the migration record):

| Field                     | Value                                                                        |
| ------------------------- | ---------------------------------------------------------------------------- |
| Flag / change             | e.g. `reports.ai_v2`                                                         |
| Revision introduced       | commit SHA                                                                   |
| Shadow/offline comparison | date, sample count, metric deltas (schema validity, flag rate, latency/cost) |
| Ramp history              | dates for allowlist → 5% → 25% → 50% → 100%                                  |
| Rollback horizon ends     | date (at least one full release)                                             |
| Legacy removal PR         | link/SHA                                                                     |

- [ ] New path enabled for 100% and observed for the agreed window.
- [ ] Shadow comparison recorded with pass/fail against the baseline (schema
      validity, abstention/quality rate, latency, cost; no user-visible output
      from shadow runs).
- [ ] Legacy path/flag removed, tests updated, metrics label not orphaned.
- [ ] Docs and env examples updated; stale env vars removed; `KNOWN_FEATURE_FLAGS`
      and `server/tests/featureFlags.test.ts` updated in the same change.
- [ ] Rollback path documented for one release after removal.
