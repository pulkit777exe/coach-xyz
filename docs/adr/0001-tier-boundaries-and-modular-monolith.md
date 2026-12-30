# ADR 0001 — Tier boundaries and modular monolith

Status: accepted (2026-12-28)

## Context

CoachXYZ ships three independently deployable tiers (`web-next` Next.js,
`server` Bun/Elysia, `engine` Python/FastAPI) in one repository. Before V2 the
import graph crossed tiers implicitly and contained module cycles, making
extraction and testing fragile.

## Decision

- Each tier owns its source tree and must not import another tier's source
  modules. Cross-tier coupling goes through HTTP/JSON and the versioned
  fixtures in `contracts/`.
- Module graphs inside each tier must be acyclic. Shared leaf modules (for
  example `server/src/lib/findingsTypes.ts`) break would-be cycles instead of
  function-local imports of types.
- Server environment variables are read only through `server/src/lib/env.ts`
  helpers, with explicit injection seams for modules that accept an env map for
  tests (`lib/featureFlags.ts`, `lib/mailer.ts`).
- Engine `core` never imports HTTP `routes`; routes are thin adapters over
  `core` orchestration.

These rules are enforced by `node scripts/architectureCheck.mjs`, run in root
`npm run check` and in every CI application job. Adding a new cross-tier import
or cycle requires an explicit ADR update and checker change.

## Consequences

- Shared behaviour ships as contract fixtures plus tests in each tier.
- Extracting a module from a large file is mechanical when the dependency
  direction is already acyclic; no aliases or dual builds are needed.
- The checker is regex-based and dependency-free. It intentionally ignores
  Python function-local imports (lazy seams around runtime work such as the
  pipeline import in `core/jobs.py`).
