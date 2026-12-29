# ADR 0002 — Durable execution and engine state ownership

Status: accepted (2026-12-28)

## Context

The server previously tracked long-running analysis and report work in memory
with coarse database rows, and the Swift-era docs left unclear which process
owned execution state. Workers can crash, restart, or overlap during deploys;
analysis side effects (notifications, usage) must not duplicate.

## Decision

- The server is the durable scheduler for tenant work. `server_jobs` rows use
  PostgreSQL `FOR UPDATE SKIP LOCKED` claims, fencing leases
  (`lease_token`, `lease_expires_at`), and token-guarded renew/complete/fail.
  Attempts and transitions are append-only in `job_attempts` / `job_events`.
- Side effects are written transactionally to `outbox_events` with dedupe keys
  and drained by the worker; delivery failure backs off without losing the
  event.
- The engine owns its own execution detail in SQLite under `DATA_DIR` (jobs,
  events, sessions, upload intents, artifact registry). Exactly one engine
  process may own a data directory: `core/instance_lock.py` takes an exclusive
  non-blocking flock on `DATA_DIR/.engine.lock` at lifespan start and refuses a
  second process with `InstanceLockError`.
- Multiple engine replicas require the opt-in PostgreSQL/S3 execution backend.
  The SQLite configuration continues to require a single scheduling process.

## Consequences

- Retry/backoff, stuck-claim recovery, cancellation and lease expiry are
  recoverable from Postgres alone.
- `/health/deep` and `/metrics` expose queue depth, outbox lag, lease-lost
  outcomes and engine job gauges for alerting.
- The engine SQLite files remain a local/instance-scoped store, not a
  multi-replica database.

## Migration reconciliation

`cd engine && python -m cli.execution_inventory <snapshot.db>` produces a
consistent read-only inventory with per-table row counts and ordered SHA-256
fingerprints, job-state counts, event sequence range and delivery state. It
includes upload intents, retired uploads and artifact rows and flags missing
tables and orphan artifacts. No raw job IDs, upload keys or session credentials
are printed. Record it before and after a protected snapshot/recovery rehearsal.

SQLite remains the active execution-detail store. Prior to a shared PostgreSQL
cutover, drain new admissions, inventory and retain a protected snapshot, import
all records with stable IDs and sequence values, compare counts and fingerprints,
reconcile active jobs and storage references, and enable a single scheduling
owner. The local rehearsal importer creates a versioned, dedicated `coachxyz_engine`
Postgres schema from all six SQLite tables and preserves the two identity
sequence high-water marks. The PostgreSQL runtime migration adds execution attempts, leases and fencing.
Local concurrency, stale-write, S3 publication and restart-recovery checks now pass.
See [shared engine execution state](../runbooks/engine-shared-state.md) for
provisioning, qualification and controlled cutover.

Run only against an isolated local target with a protected source snapshot:

```bash
cd engine
python -m cli.execution_inventory /path/to/protected/snapshot.db
cd ../server
ENGINE_STATE_IMPORT_DATABASE_URL=<isolated-loopback-database> \
  bun scripts/rehearseEngineStateImport.ts /path/to/protected/snapshot.db --apply
```

The importer reads the source inside a SQLite read transaction, applies the
versioned schema under a PostgreSQL advisory transaction lock and verifies a
canonical row fingerprint for every table. It preserves event/artefact IDs
and the next sequence values, including deleted high-water rows. Repeating an
identical snapshot verifies existing rows and the import manifest without
rewriting them. A different snapshot or nonempty unadopted destination fails
without replacing existing rows. It does not activate new execution. Treat the
target database and source snapshot as sensitive data.

Regression: `RUN_ENGINE_IMPORT_DB_TESTS=1` against a dedicated fresh local
Postgres database ran one integration test (11 assertions) covering all tables,
sequence preservation, successful replay and mismatch rejection. The separate
CI JUnit gate now exercises the same fixture.
