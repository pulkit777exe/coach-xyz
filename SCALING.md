# CoachXYZ scaling plan

The application uses Next.js for the web tier, Elysia/Bun for the API and
worker, and FastAPI/Python for video analysis. PostgreSQL stores API data and
its durable job queue. Engine execution defaults to SQLite and local object
storage. A separately provisioned PostgreSQL execution backend and S3-compatible
storage support fenced engine replicas.

## Deployment modes

| Deployment | API state | Engine state | Media | Engine replicas |
| --- | --- | --- | --- | --- |
| Local development | PostgreSQL or disabled history | SQLite | Local disk | One |
| Existing deployment | PostgreSQL | SQLite | Local disk or S3 | One per independent state directory |
| Shared execution | PostgreSQL | Dedicated PostgreSQL schema | Shared S3-compatible bucket | Multiple, after qualification |

Web and API instances can scale independently. Each API worker claims durable
jobs with an expiring, fenced lease. Each engine replica claims execution
attempts using a second fenced lease and publishes only its own artifact keys.
Additional replicas can recover queued work and expired claims. Access to media
remains scoped through the server and engine authorization boundaries.

## Scaling prerequisites and constraints

1. Provision the shared engine schema explicitly and reconcile the drained
   SQLite snapshot, including event sequences and existing media references.
2. Configure shared object storage and dedicated writable scratch directories for
   each engine replica.
3. Use `RATE_LIMIT_BACKEND=postgres` on API replicas to enforce shared rate
   windows, and retain transactional admission quotas and queue limits.
4. Set worker concurrency according to measured CPU, memory, Gemini quotas and
   database connection capacity. Start with `WORKER_CONCURRENCY=1`,
   `ENGINE_WORKERS=1` and `ENGINE_STATE_POOL_SIZE=8` per engine process.
5. Measure queue wait, provider backoff, lease renewal, storage latency and
   artifact cleanup. Stop increasing concurrency when the staging gates fail.

## Verification and rollout

- [Capacity and load ladder](docs/runbooks/capacity.md) documents current limits,
  the HTTP probe and the staging measurement gates.
- [Shared engine execution](docs/runbooks/engine-shared-state.md) documents
  schema provisioning, state reconciliation, failure recovery and rollback.
- [Observability](docs/runbooks/observability.md) identifies the available
  metrics, diagnostics and alert conditions.
- [Staged rollout](docs/runbooks/staged-rollout.md) defines the release gates.

The shared runtime has passed isolated concurrent claim, lease expiry, event
ordering, restart and stale publication checks. Real provider quota, load and
backup-recovery qualification are required before changing hosted replica counts.
