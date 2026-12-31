# Capacity, load baseline and scaling guide

Status: local baseline captured 2026-12-28 (Architecture V2 Phase 11).
This runbook defines the reproducible HTTP load smoke, the analysis queue
capacity model, and the tuning knobs that bound each tier. Hosted staging
measurements and provider cost figures remain operator follow-ups.

## 1. Tiers and hard bounds

| Tier             | Bound                                 | Default                                                                                 | Where                                          |
| ---------------- | ------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Web (Vercel)     | Serverless/edge; request body cap     | `SERVICE_PROXY_MAX_BODY_BYTES`                                                          | `web-next/.env.example`                        |
| Server HTTP      | Postgres pool                         | `max: 5` per server instance                                                            | `server/src/lib/historyStore.ts`               |
| Server worker    | Analysis jobs in flight per instance  | `WORKER_CONCURRENCY=1` (1–16)                                                           | `server/src/lib/workerJobs.ts`                 |
| Server worker    | AI report jobs in flight per instance | `REPORT_WORKER_CONCURRENCY=1` (1–16)                                                    | `server/src/lib/workerJobs.ts`                 |
| Server worker    | Claims per drain tick                 | `ANALYSIS_DRAIN_BATCH=4`, `REPORT_DRAIN_BATCH=2`                                        | `server/src/lib/workerLifecycle.ts`            |
| Server worker    | Poll / outbox drain interval          | `ANALYSIS_QUEUE_POLL_MS=1000`, `ANALYSIS_QUEUE_IDLE_POLL_MS=5000`, outbox batch 20/tick | `server/src/lib/workerLifecycle.ts`            |
| Server worker    | Lease / stuck claim timeout           | 13 minutes, heartbeat 1/3 lease                                                         | `server/src/lib/workerJobs.ts`                 |
| Server admission | Per-IP analysis limit                 | `ANALYSIS_RATE_LIMIT=5` / hour                                                          | `server/src/lib/ratelimit.ts`                  |
| Server admission | Org daily analyses                    | `ORG_DAILY_ANALYSIS_LIMIT=50` / UTC day                                                 | `server/src/lib/analysisPolicy.ts`             |
| Server admission | Anonymous daily analyses              | `ANON_DAILY_ANALYSIS_LIMIT=50` / UTC day                                                | `server/.env.example`                          |
| Server admission | Other paid/expensive routes           | chat 30/h, AI report 10/h + org daily quota, email 20/day, clips 60/h, downloads 60/h   | `server/src/lib/ratelimit.ts`                  |
| Shared limits    | `RATE_LIMIT_BACKEND=postgres`         | Optional; memory is default                                                             | `server/src/lib/ratelimit.ts`                  |
| Engine           | Concurrent analyses                   | `ENGINE_WORKERS=1` (each ~300–500 MB RSS)                                               | `engine/core/config.py`, `engine/.env.example` |
| Engine           | Gemini call spacing                   | `GEMINI_MIN_INTERVAL_S=2` (quota protection)                                            | `engine/.env.example`                          |
| Engine           | Upload size                           | `MAX_UPLOAD_MB=500`; server caps default 150 signed-in / 20 anonymous                   | `engine/.env.example`, `server/.env.example`   |
| Engine           | Media retention                       | `RESULT_TTL_S=30d`, `CACHE_TTL_S=7d`, `SESSION_TTL_S=6h`                                | `engine/.env.example`                          |
| Postgres         | Durable queue                         | `server_jobs` claimed with `SKIP LOCKED`, fenced leases                                 | `server/migrations/0002_*`                     |
| Postgres         | Outbox retry/prune                    | 5 attempts default, exponential backoff, retention pruned                               | `server/src/lib/outbox.ts`                     |

Bottleneck order for real workloads is normally: Gemini/provider quota →
engine worker CPU/RAM → server `WORKER_CONCURRENCY` → Postgres connections /
admission quotas. A single engine instance with SQLite is the hard scale
unit in the default deployment. The opt-in PostgreSQL/S3 engine runtime supports
replicas; qualify its shared-state cutover and lock wait under the staging load
ladder before changing hosted replica counts.

## 2. HTTP load smoke

`server/scripts/loadSmoke.ts` is a dependency-free bounded-concurrency probe
with p95 and error-rate gates. It prints JSON and exits non-zero on failure:

```bash
# From server/; target a local or staging server you own.
LOAD_URL=https://staging.example.com \
LOAD_PATH=/health \
LOAD_REQUESTS=500 \
LOAD_CONCURRENCY=20 \
LOAD_MAX_P95_MS=250 \
LOAD_MAX_ERROR_RATE=0.01 \
bun run load-smoke

# Protected readiness probe (hits Postgres + engine, so use low concurrency).
LOAD_URL=https://staging.example.com \
LOAD_PATH=/health/deep \
SERVICE_TOKEN=... \
LOAD_REQUESTS=30 \
LOAD_CONCURRENCY=2 \
LOAD_MAX_P95_MS=1500 \
LOAD_MAX_ERROR_RATE=0 \
bun run load-smoke
```

Other env knobs: `LOAD_TIMEOUT_MS` (default 5000). For a protected user read, set `LOAD_AUTH0_ID` together with `SERVICE_TOKEN` to supply the verified caller header. The report includes request
count, error rate, throughput, min/mean/p50/p95/p99/max latency, status
buckets and gate violations.

### Local baseline (2026-12-28)

Environment: local dev machine, server started with `DATABASE_URL=` (history
store disabled) and `SERVICE_TOKEN=local-load-token`.

| Target        | Requests / concurrency | Result                                                    |
| ------------- | ---------------------- | --------------------------------------------------------- |
| `GET /health` | 500 / 20               | 500/500 200s, 0% errors, throughput ~41k rps, p95 ~1.6 ms |

This proves the script/gate wiring and the liveness path overhead only. It
does **not** measure Postgres, engine, Gemini or analysis capacity; run the
ladder below on staging with real dependencies.

### Local shared-runtime ladder (2026-12-29)

Two Bun API replicas used one PostgreSQL 17.12 database and PostgreSQL-backed
rate limiting. Two FastAPI engine replicas used one engine-state database,
one S3-compatible MinIO bucket and one worker apiece. Each API replica had two
analysis worker slots. A synthetic 14-second video and deterministic fixture
pose/model providers were used; provider charges and real sports footage were
excluded.

| Probe                                                      | Result                                                                                                                                                                        |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Liveness, 500 requests at concurrency 20 per API           | 1,000/1,000 HTTP 200; p95 5.33 / 9.39 ms                                                                                                                                      |
| Protected readiness, 30 requests at concurrency 4 per API  | 60/60 HTTP 200; p95 22.90 / 32.38 ms                                                                                                                                          |
| Authenticated list reads, concurrency 5 and 20 on each API | 300/300 HTTP 200; worst p95 43.73 ms                                                                                                                                          |
| Five simultaneous analysis admissions                      | 5/5 completed; admission p95 18 ms; completion p50 4.29 s, p95 7.25 s                                                                                                         |
| Twenty simultaneous analysis admissions                    | 20/20 completed; admission p95 37 ms; completion p50 12.37 s, p95 21.47 s                                                                                                     |
| Work reconciliation                                        | 25 server and engine jobs completed on first attempt; engine A handled 13, B handled 12; max server queue wait 19.55 s                                                        |
| Process RSS during the load                                | Engine A 325.4 MiB, B 332.9 MiB; API A 97.6 MiB, B 95.7 MiB                                                                                                                   |
| Real worker termination                                    | A running HTTP engine was killed; the survivor recovered its naturally expired lease, completed attempt two and published exactly one terminal result with valid S3 checksums |
| Actual MediaPipe runtime                                   | Cached lite model initialized with provider key unset, returned `NO_PLAYERS_DETECTED` for an empty 320×240 clip; 4.0 s, peak RSS 310.6 MiB                                    |

The first 20-job preparation attempt observed expected bounded scan-slot
backpressure (`503 QUEUE_UNAVAILABLE`). The browser now retries that explicit
pre-scan rejection using the same already-uploaded object; network and other
ambiguous failures remain non-replayable. A Chromium fault-injection check
observed exactly one real S3 POST, two scan-from-key requests for the same key,
and one completed analysis. Status polling uses verified-account
limits with IP fallback for guests, preventing multiple authenticated athletes
on the same academy network from exhausting one shared status bucket.

To reproduce the local synthetic job ladder against two isolated API and engine
replicas, configure both APIs with `RATE_LIMIT_BACKEND=postgres` and
`WORKER_CONCURRENCY=2`, and execute from `engine/`:

```bash
SERVICE_TOKEN=<fixture-token> \
CAPACITY_API_URLS=http://127.0.0.1:18110,http://127.0.0.1:18111 \
CAPACITY_VIDEO_FILE=/tmp/synthetic-training.mp4 \
python -m tests.shared_capacity_smoke
```

The probe creates synthetic identities and uses presigned object uploads; use
a disposable database and bucket. CI now repeats this gate alongside real
process-death recovery. These short synthetic clips establish concurrent
execution and safety boundaries. They do not establish sustained production
capacity, model-provider latency/cost, or accuracy on annotated sports footage.

### Staging ladder (record results here)

Run each rung on an isolated staging database/engine, record revision and
config, and stop if errors exceed 1% or p95 exceeds the gate.

| Rung | Target                                           | Concurrency                            | Gate                                            | Measured                 |
| ---- | ------------------------------------------------ | -------------------------------------- | ----------------------------------------------- | ------------------------ |
| 1    | `GET /health`                                    | 10 → 50                                | p95 < 250 ms, 0% errors                         | _pending hosted staging_ |
| 2    | `GET /health/deep`                               | 1 → 4                                  | p95 < 1500 ms, 0% errors                        | _pending_                |
| 3    | Authenticated read endpoint (e.g. analyses list) | 5 → 20                                 | p95 < 500 ms, < 1% errors                       | _pending_                |
| 4    | 5 concurrent analysis admissions, then 20        | bounded by `WORKER_CONCURRENCY`/engine | no lease loss, < 5% failed, queue waits bounded | _pending_                |

For analysis runs, also record:

- `/health/deep`: `checks.queue.waiting`, `checks.queue.failed`, engine latency.
- `/metrics`: `coachxyz_job_duration_seconds` quantiles,
  `coachxyz_job_outcomes_total`, `coachxyz_outbox_oldest_pending_seconds`.
- `server_jobs` wait time (`started_at - created_at`) and attempt count per
  job; engine stage durations from `job_events` / engine logs.
- Engine RSS on the engine host (`coachxyz_process_resident_memory_bytes` is
  server-only today; use host/container metrics for engine).

## 3. Sizing formula

For a steady arrival rate `λ` (analyses/minute) and mean analysis time `S`
(minutes per job including provider wait):

1. Required parallel engine slots `C = ceil(λ × S × safety)` with safety 1.5
   for burst/retry headroom. `ENGINE_WORKERS` must be ≥ `C` per engine
   replica, or add engine replicas once state is shared.
2. Server `WORKER_CONCURRENCY` must be ≥ total engine slots the server
   dispatches to; each in-flight analysis holds one Postgres connection at a
   time (pool `max: 5`), so keep combined analysis + report concurrency and
   request traffic within pool capacity or raise the pool deliberately.
3. Provider spacing: if Gemini calls take `G` seconds spacing per analysis
   and each analysis makes `k` calls, effective provider-limited throughput
   is `60 / (k × G)` analyses/minute per provider key. Increase quota before
   increasing workers.
4. Storage growth per analysis ≈ source video bytes (raw retained until last
   engine reference) + rendered result + proxy/cache intermediates up to
   `CACHE_MAX_MB` (default 1 GiB) + model artifacts. Confirm persistent disk
   headroom for `RESULT_TTL_S` retention before raising concurrency.
5. Quotas: per-org/day and anonymous/day caps are admission limits, not
   throughput targets; coordinate them with tenant demand (`ORG_DAILY_ANALYSIS_LIMIT`,
   `ANON_DAILY_ANALYSIS_LIMIT`).

## 4. Interpreting degradation

| Signal                                | Likely cause                                      | First action                                                                                      |
| ------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `queue.waiting` rises, `failed` flat  | Arrival > worker/provider capacity                | Check engine RSS/`ENGINE_WORKERS`, Gemini spacing/quota, raise engine slots or throttle admission |
| `lease_lost` outcomes increase        | Job ran past 13 min lease/heartbeat or clock skew | Inspect engine/provider stalls, then scale workers/provider timeout                               |
| `outbox_oldest_pending_seconds` grows | Worker not polling or handler failure             | Check `/health/deep` worker poll, `outbox_events.last_error`                                      |
| HTTP 429 spikes                       | Per-IP/org/global limits                          | Verify expected traffic; tune specific `*_RATE_LIMIT` only after quota review                     |
| DB latency rises with HTTP load       | Pool saturation (5) or slow queries               | Add indexes/query fixes; scale server instances carefully with shared rate-limit backend          |
| Engine disk fills                     | Retention too long or uploads unattended          | Run engine maintenance preview, verify retention knobs and cleanup                                |

See [observability.md](observability.md) for metric names/SLOs and
[render-free-tier.md](render-free-tier.md) for the Render sleep/disk limits
that affect the default deployment.

With `RATE_LIMIT_BACKEND=postgres`, anonymous global scan and upload-intent
capacity also uses shared PostgreSQL counters. An unavailable shared counter
denies requests until it recovers, so API replicas cannot multiply the configured
capacity during a database incident. The default memory configuration retains
per-instance limits.

## Idle worker qualification (31 December 2026)

Two disposable API instances on fresh PostgreSQL 17.12 databases were warmed before a 30-second idle measurement. With `ANALYSIS_QUEUE_IDLE_POLL_MS=1000` the database recorded 102 transaction commits; with the five-second idle setting it recorded 29 (72% fewer). This includes periodic worker maintenance in the measurement window. New local admissions reset the idle delay, and active jobs preserve the configured one-second polling tick. Remote admissions and scheduled retries are discovered on the bounded idle poll.

The six-persona media and cancellation qualification passed with the new default. Local load smoke also passed 400 health requests at concurrency 20 (p95 7.25 ms) and 150 authenticated roster requests at concurrency 10 (p95 5.05 ms), with zero errors. These are loopback measurements, not hosted latency or provider cost estimates.
