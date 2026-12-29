# Durable state and execution

The API uses PostgreSQL for durable state and work admission. The engine has its own execution database and media artifacts. Redis, BullMQ and Upstash are no longer application dependencies.

| Concern | Durable implementation |
| --- | --- |
| Server-to-engine job registry | `analysis_history` links server and engine job IDs. |
| Analysis and AI-report queue | `server_jobs`, `job_attempts`, `job_events`; workers claim with `FOR UPDATE SKIP LOCKED`. |
| Outcome delivery | Transactional outbox (`outbox_events`) and bounded retry delivery. |
| Share capability | Expiring/revocable hash-only `share_tokens`. |
| AI report state | `ai_report_jobs` and `coach_reports`. |
| Organization usage and rate limits | Transactional usage reservations. Bounded in-memory request limits by default, shared `rate_limit_buckets` with `RATE_LIMIT_BACKEND=postgres`. |
| Notifications | Durable notifications with an in-process SSE fan-out. |
| Engine jobs and checkpoints | SQLite by default, or dedicated PostgreSQL execution state with S3-compatible storage for shared replicas. |
| Media | Immutable raw upload keys and attempt-scoped result artifacts, in local persistent storage or S3. |

`server/src/lib/serverJobsStore.ts`, `workerLifecycle.ts`, `workerJobs.ts` and `outbox.ts` own durable claims, retries, renewal, fencing, completion and outcome delivery. Startup and periodic recovery reconcile expired claims. Repeated submissions use idempotency and existing job IDs. Terminal or stale attempts cannot publish a new result. Configure concurrency, leases and retention using `server/.env.example` and `engine/.env.example`.

The default single-instance engine needs a persistent `DATA_DIR`. When scaling, follow [shared execution state](runbooks/engine-shared-state.md) to drain and reconcile the SQLite snapshot before activating PostgreSQL/S3 state. Use [schema integrity](runbooks/schema-integrity.md), [capacity](runbooks/capacity.md) and [disaster recovery](runbooks/disaster-recovery.md) for operational guidance.
