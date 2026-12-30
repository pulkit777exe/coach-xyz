# Architecture Decision Records

Short records for the structural decisions made during the Architecture V2
modernization. They describe constraints enforced by `scripts/architectureCheck.mjs`
and the shared contract tests, not aspirational future designs.

| ADR | Decision |
| --- | --- |
| [0001](0001-tier-boundaries-and-modular-monolith.md) | Three deployable tiers, strict import boundaries, acyclic modules |
| [0002](0002-durable-execution-and-engine-state.md) | Postgres durable jobs/fencing/outbox; single-authoritative SQLite engine or opt-in fenced shared PostgreSQL runtime |
| [0003](0003-shared-contracts-and-expand-contract-migrations.md) | Repo-root shared contracts and ordered expand/contract SQL migrations |
