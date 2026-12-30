# Observability, metrics and SLOs

Status: local instrumentation added 2026-12-27 (Architecture V2 Phase 12).
Dashboards/alerts still need configuring in the chosen hosted monitoring stack;
this runbook defines the contract they should consume.

## Correlation model

| Hop                  | Identifier                                  | Where it appears                                                                               |
| -------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Browser request      | `x-request-id` header (generated if absent) | Server response header, JSON logs, audit rows (`correlation_id`), forwarded to engine          |
| Durable analysis job | `server_jobs.key` / `server_job_id`         | `server_jobs`, `job_attempts`, `job_events`, outbox payload, logs, engine `x-request-id`       |
| Engine job           | `engine_job_id` (equals the server job id)  | Engine SQLite or PostgreSQL `jobs`/`events`/`job_artifacts`, engine logs, server logs                        |
| Engine stages        | `stage`, `version`                          | Engine `stage.started` / `stage.completed` events (versions come from `engine/core/stages.py`) |
| Artifacts            | `name`, `key`, `sha256`, `size_bytes`       | Engine `artifact.ready` events and `job_artifacts` registry                                    |
| Outbox delivery      | event `id`, `aggregate_key`, `dedupe_key`   | `outbox_events`, `outbox_*` logs/metrics                                                       |

The worker passes the server job id as the engine request id, so one job id
links the durable queue row, engine job, stage events, artifacts and
notification outbox row.

## Server endpoints

- `GET /health` — liveness only (fast, unauthenticated).
- `GET /health/deep` — DB/engine/queue readiness; requires `x-service-token`
  when `SERVICE_TOKEN` is configured. Returns 503 when any dependency is down.
- `GET /metrics` — Prometheus text exposition; same service-token gate as
  `/health/deep` when configured, and always `Cache-Control: no-store`.

## Engine endpoints and metrics

The engine exposes the same authentication model: `/health` is open, every
other route including `/metrics` requires `x-service-token` when
`SERVICE_TOKEN` is configured (accepting `SERVICE_TOKEN_PREVIOUS` during
rotation). `/metrics` renders the in-process Prometheus registry in
`engine/core/telemetry.py` (do not confuse with `engine/core/metrics.py`,
which computes sport performance measurements). Route labels use FastAPI
route templates (`/jobs/{job_id}`, `/jobs/{job_id}/artifacts`) so cardinality
stays bounded. Engine logs are JSON with `request_id` and `job_id` context
vars populated by the middleware/job worker.

| Engine metric                                   | Type      | Labels                      | Meaning                                                               |
| ----------------------------------------------- | --------- | --------------------------- | --------------------------------------------------------------------- |
| `coachxyz_engine_http_requests_total`           | counter   | `method`, `route`, `status` | Engine HTTP responses including guard 403s                            |
| `coachxyz_engine_http_request_duration_seconds` | histogram | `method`, `route`           | Engine request latency                                                |
| `coachxyz_engine_job_outcomes_total`            | counter   | `state`                     | Terminal engine jobs (`completed`, `degraded`, `failed`, `cancelled`) |
| `coachxyz_engine_job_duration_seconds`          | histogram | —                           | Engine job execution duration                                         |
| `coachxyz_engine_jobs`                          | gauge     | `state`                     | Jobs in the runtime state database by state, refreshed on successful scrapes                 |
| `coachxyz_engine_process_uptime_seconds`        | gauge     | —                           | Engine process uptime                                                 |

The engine takes an exclusive `flock` on `DATA_DIR/.engine.lock` at startup
(see ADR 0002); a second engine process on the same data directory fails
loudly instead of corrupting SQLite state. Engine job outcomes and `/metrics`
scrapes are the engine-side counterparts to the server queue metrics.

## Metric catalogue

| Metric                                   | Type      | Labels                      | Meaning                                                                       |
| ---------------------------------------- | --------- | --------------------------- | ----------------------------------------------------------------------------- |
| `coachxyz_http_requests_total`           | counter   | `method`, `route`, `status` | Requests served; routes are normalised (`:id`, `:token`, `:auth0Id`)          |
| `coachxyz_http_request_duration_seconds` | histogram | `method`, `route`           | Request latency                                                               |
| `coachxyz_job_outcomes_total`            | counter   | `kind`, `outcome`           | Durable job outcomes (`completed`, `retry_scheduled`, `failed`, `lease_lost`) |
| `coachxyz_job_duration_seconds`          | histogram | `kind`                      | Job processing duration                                                       |
| `coachxyz_queue_jobs`                    | gauge     | `kind`, `status`            | Queue depth (`waiting`, `failed`)                                             |
| `coachxyz_outbox_events`                 | gauge     | `status`                    | Outbox rows (`pending`, `processing`, `failed`)                               |
| `coachxyz_outbox_oldest_pending_seconds` | gauge     | —                           | Age of oldest undelivered outbox event                                        |
| `coachxyz_outbox_deliveries_total`       | counter   | `result`                    | Outbox drain outcomes (`delivered`, `failed`, `retried`)                      |
| `coachxyz_process_uptime_seconds`        | gauge     | —                           | Process uptime                                                                |
| `coachxyz_process_resident_memory_bytes` | gauge     | —                           | RSS                                                                           |

`lease_lost` outcomes are expected in small numbers during worker restarts or
stuck-job reclaims; a sustained rate indicates jobs exceeding the 13 minute
lease/heartbeat budget or clock skew.

## Recommended SLOs and alert rules

The local [Prometheus rules](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/infrastructure/observability/prometheus-alerts.yml) define eleven staging alerts covering HTTP availability/latency, scrape failures, analysis failure rates, queue backlog, outbox lag/failure and engine failure/duration. The terminal failure denominators exclude retries and cancellations. Shared queue gauges use `max` across API replicas to avoid multiplying the underlying database counts. The shared-runtime alerts cover unreadable engine state and expired leases that remain unrecovered.

Targets are provisional and require staging traffic measurements. Artifact integrity still uses the structured `artifact.missing` event and reconciliation warnings. The YAML was parsed locally and all referenced metric names were checked against their producers. Run `promtool check rules infrastructure/observability/prometheus-alerts.yml` with the deployed Prometheus version before enabling the rules; a local promtool binary was unavailable.

Suggested Prometheus scrape config (when `SERVICE_TOKEN` is set, inject
`x-service-token` via the service mesh/reverse proxy or a relabeling step;
neither tier accepts a bearer token for service auth):

```yaml
scrape_configs:
  - job_name: coachxyz-server
    metrics_path: /metrics
    # headers: { x-service-token: "<secret>" } via proxy/relabel
    static_configs:
      - targets: ['server:8000']
  - job_name: coachxyz-engine
    metrics_path: /metrics
    # headers: { x-service-token: "<secret>" } via proxy/relabel
    static_configs:
      - targets: ['engine:8001']
```

Both tiers serve `/metrics` with `Cache-Control: no-store`. A scrape that
receives 403 means the scrape job's token is missing or stale (see
[secrets-rotation.md](secrets-rotation.md)).

## Logs and traces

- Server logs are single-line JSON with a `type` discriminator (`logEvent`).
  Key events: `queue_drain_error`, `stuck_jobs_reclaimed`, `outbox_drained`,
  `outbox_drain_error`, `outbox_events_pruned`, `analysis_job_failed`,
  `analysis_job_retry_scheduled`, `ai_report_job_failed`,
  `notification_outcome_error`.
- Engine logs are JSON (`ts`, `level`, `logger`, `message`, optional
  `exception`). Uvicorn raw access logs are disabled to protect capability URLs. Slow HTTP request logs use route templates. Maintenance sweeps log `maintenance <module>.<sweep> mode=...
count=...`.
- Sentry is initialized on server (`src/instrument.ts`) and engine
  (`main.py`) and uses environment-tagged releases; set `SENTRY_DSN` on server
  and engine and `NEXT_PUBLIC_SENTRY_DSN` on web.
- OpenTelemetry SDK/collector is not wired yet; the correlation headers and
  structured fields above are the trace join keys when it is introduced.

## Operational checks

1. `/health/deep` must stay 200 with `checks.queue.waiting` near zero during
   normal operation; investigate sustained waits or any `failed > 10`.
2. Scrape `/metrics` with the service token and alert on the rules above.
3. When `coachxyz_outbox_oldest_pending_seconds` grows, verify the worker is
   running (`hasRecentQueuePoll` in `/health/deep`) and inspect
   `outbox_events.last_error` for handler failures.
4. Run `artifacts.reconcile(preview=True)` (engine maintenance does this
   automatically) after storage incidents; `GET /jobs/{id}/artifacts?verify=true`
   verifies a single job's checksums.

### Shared engine state

`coachxyz_engine_state_ready` reports whether a scrape could read the runtime
state database. `coachxyz_engine_expired_leases` reports running attempts whose
lease has expired. `/health/deep` exposes `state_backend` and `state_ready` and
returns 503 when state is unavailable. In PostgreSQL mode, each replica reads the
same shared job and expired-lease counts. Aggregate those gauges with `max`, and
sum per-process outcome counters. Alert on sustained expired leases or any
state-readiness failure alongside queue age.
