# ADR 0003 — Shared contracts and expand/contract migrations

Status: accepted (2026-12-28)

## Context

Analysis summary shapes, pipeline states, roles/permissions and route authz
were duplicated in all three tiers with no automatic drift detection. Schema
changes were applied imperatively by `ensureInitialized`, which made ordered
delivery and rollback risk unclear.

## Decision

- Canonical versioned fixtures live in repo-root `contracts/` and are read
  directly by tests in all three tiers. `node contracts/verify.mjs` validates
  structure; each tier asserts its constants/producers match the fixture.
- Additive fields stay within a contract version. Breaking changes require a
  new versioned file and coordinated producer/consumer updates; old fixtures
  remain for one compatibility window.
- Schema changes ship as ordered, checksummed SQL files in `server/migrations/`
  recorded in `coachxyz_ddl_migrations` and applied under an advisory lock.
  `SCHEMA_VERSION` is bumped with the migration set and downgrades fail closed.
- New columns/tables are additive first (expand), code writes both/reads old
  and new during rollout, and destructive cleanup lands in a later release
  (contract) after deployed code no longer needs the old shape. See
  `docs/runbooks/staged-rollout.md` for the procedure.

## Consequences

- A single-sided rename fails contract tests in CI instead of in production.
- Migrations are deterministic and replayable on fresh Postgres; changed SQL
  checksums fail closed rather than silently diverging.
- Cross-tier wire changes are reviewable as a fixture version bump plus
  producer/consumer changes in one PR.
