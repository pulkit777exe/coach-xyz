# Shared engine execution state

The default engine still uses SQLite and a single process per persistent data
directory. PostgreSQL runtime mode is opt-in and requires shared Vercel Private Blob or S3-compatible
storage. It uses the existing API and preserves stable server and engine job IDs.

## Provisioning and cutover

1. Validate backups, drain admissions and wait for running work to finish.
2. Inventory a consistent SQLite snapshot with `python -m cli.execution_inventory`.
   On an isolated destination, run the importer described in ADR 0002 and compare
   all table fingerprints, sequence values and artifact references. Ensure
   existing raw and result objects are accessible through the shared backend.
3. Set `ENGINE_STATE_DATABASE_URL` to the intended dedicated PostgreSQL database
   and run `cd engine && python -m cli.migrate_state` with migration privileges.
   Runtime startup checks migration checksums and fails closed for a missing or
   inconsistent schema. Use a runtime identity with only necessary privileges.
4. For hosted media set `STORAGE_BACKEND=blob` and `BLOB_SIGNER_URL` on each engine. Configure the private store credentials and environment-specific namespace on the API. Existing S3 installations may use `STORAGE_BACKEND=s3` with their bucket, endpoint and scoped credentials.
   Configure the web tier `STORAGE_UPLOAD_ORIGINS` with the exact presigned
   POST origin(s), and configure the bucket CORS policy for the web origin.
   Start one engine with a unique writable `DATA_DIR` and verify `/health/deep`,
   scan, upload, resume, ranged download, deletion and object retention.
5. Add a second replica with the same state database and bucket and a separate
   `DATA_DIR`. Verify both process entry points and repeat failure injection and
   the capacity ladder in staging before routing customer traffic.

Do not run the SQLite scheduler against the old state after enabling shared
execution. To roll back before admitting traffic, drain, stop all new workers
and restore the protected SQLite snapshot and objects. After admitting jobs in
PostgreSQL, reversing state requires reconciliation and a fresh recovery plan.

## Execution and recovery

Workers claim queued jobs in bounded batches, with an attempt token and lease.
Heartbeat renewal and writes are fenced by that token. An expired lease can be
recovered automatically up to three attempts. Result objects use immutable
attempt-specific keys, and only the current attempt can publish the authoritative
artifact registry. Deletion removes each known attempt prefix and the legacy
result prefix; retention revisits superseded attempts for late uploads. Configure
a dedicated bucket lifecycle for abandoned multipart uploads. Event delivery is
serialized with a database advisory lock.

`ENGINE_STATE_POOL_SIZE` defaults to 8 connections per process and
`ENGINE_LEASE_SECONDS` to 120 seconds. Keep connections within the managed
provider limit, including web/server pools. Shared writes currently take a
transaction-scoped advisory lock. Measure lock wait, queue lag, heartbeat renewal,
provider latency and memory under load before increasing concurrency. A shared
state database and S3 bucket do not remove provider rate limits.

Local qualification exercises concurrent claims, expired-lease fencing, shared
sessions/event sequence, restart recovery, and independent processes contending
for a job while a stale process attempts to publish an S3 result. On December 29,
all 282 engine tests passed with no skips, the real two-engine HTTP media smoke
passed, and independent database/object restore preserved 13 artifact checksums.
Six synthetic authenticated personas and a guest completed actual browser S3
media workflows. Hosted staging, managed-provider backup/restore and capacity
qualification remain release gates.

For Neon, use the direct endpoint for `ENGINE_STATE_DATABASE_URL` because the engine owns its psycopg pool and requires startup session parameters for the dedicated schema and statement timeout. The application API can continue using the pooled Neon endpoint.
