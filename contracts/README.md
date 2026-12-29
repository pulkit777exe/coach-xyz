# CoachXYZ shared contracts

Canonical, versioned fixtures shared by the Python engine, Bun server and
Next.js web app. Tests in all three tiers read these files directly so drift
between layers fails CI instead of silently changing wire behavior.

Layout:

- `analysis/analysis_summary.v5.json` — canonical analysis summary fixture
  produced by `engine/core/summary_contract.py` (`SUMMARY_SCHEMA_VERSION = 5`)
  and consumed by `web-next/lib/analysisSummary.ts`
  (`ANALYSIS_SUMMARY_SCHEMA_VERSION = 5`).
- `api/pipeline_states.v1.json` — engine pipeline state machine state names
  and forward flow, mirrored in `engine/core/jobs.py`, `server/src/types/index.ts`
  and `web-next/types/index.ts`.
- `api/roles.v1.json` — account roles, organization roles, legacy role
  canonicalization, permission vocabulary, grants, role→permission matrix and
  route floors mirrored by `server/src/lib/{userRoles,orgMembers,permissions}.ts`
  and `web-next/lib/{userRoles,members,permissions}.ts`.

- `api/route_permissions.v1.json` — route permission floors and scopes.
- `api/errors.v1.json` — shared error codes and response conventions.
- `api/job_states.v1.json` — durable job lifecycle and terminal state semantics.
- `api/upload.v1.json` — upload capabilities, constraints and request shapes.
- `api/chat.v1.json` — chat and stream message contract.
- `api/pagination.v1.json` — shared pagination contract.

Rules:

1. Additive fields within a contract version are allowed.
2. Breaking shape/semantic changes require a new versioned file (for example
   `analysis_summary.v6.json`) and coordinated producer/consumer updates.
3. Historical fixtures stay in the repository for backward-compatibility tests.
4. Run `node contracts/verify.mjs` (also part of CI) after editing contracts.
