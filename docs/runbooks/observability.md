# Observability, metrics and SLOs

Status: local instrumentation added 2026-12-27 (Architecture V2 Phase 12).
Dashboards/alerts still need configuring in the chosen hosted monitoring stack;
this runbook defines the contract they should consume.

## Correlation model

| Hop | Identifier | Where it appears |
|---|---|---|
| Browser request | `x-request-id` header (generated if absent) | Server response header, JSON logs, audit rows (`correlation_id`), forwarded to engine |
| Durable analysis job | `server_jobs.key` / `server_job_id` | `server_jobs`, `job_attempts`, `job_events`, outbox payload, logs, engine `x-request-id` |
| Engine job | `engine_job_id` (equals the server job id) | Engine SQLite `jobs`/`events`/`job_artifacts`, engine logs, server logs |
| Engine stages | `stage`, `version` | Engine `stage.started` / `stage.completed` events (versions come from `engine/core/stages.py`) |
| Artifacts | `name`, `key`, `sha256`, `size_bytes` | Engine `artifact.ready` events and `job_artifacts` registry |
| Outbox delivery | event `id`, `aggregate_key`, `dedupe_key` | `outbox_events`, `outbox_*` logs/metrics |

The worker passes the server job id as the engine request id, so one job id
links the durable queue row, engine job, stage events, artifacts and
notification outbox row.

## Server endpoints

- `GET /health` — liveness only (fast, unauthenticated).
- `GET /health/deep` — DB/engine/queue readiness; requires `x-service-token`
  when `SERVICE_TOKEN` is configured. Returns 503 when any dependency is down.
- `GET /metrics` — Prometheus text exposition; same service-token gate as
  `/health/deep` when configured, and always `Cache-Control: no-store`.

## Metric catalogue

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `coachxyz_http_requests_total` | counter | `method`, `route`, `status` | Requests served; routes are normalised (`:id`, `:token`, `:auth0Id`) |
| `coachxyz_http_request_duration_seconds` | histogram | `method`, `route` | Request latency |
| `coachxyz_job_outcomes_total` | counter | `kind`, `outcome` | Durable job outcomes (`completed`, `retry_scheduled`, `failed`, `lease_lost`) |
| `coachxyz_job_duration_seconds` | histogram | `kind` | Job processing duration |
| `coachxyz_queue_jobs` | gauge | `kind`, `status` | Queue depth (`waiting`, `failed`) |
| `coachxyz_outbox_events` | gauge | `status` | Outbox rows (`pending`, `processing`, `failed`) |
| `coachxyz_outbox_oldest_pending_seconds` | gauge | — | Age of oldest undelivered outbox event |
| `coachxyz_outbox_deliveries_total` | counter | `result` | Outbox drain outcomes (`delivered`, `failed`, `retried`) |
| `coachxyz_process_uptime_seconds` | gauge | — | Process uptime |
| `coachxyz_process_resident_memory_bytes` | gauge | — | RSS |

`lease_lost` outcomes are expected in small numbers during worker restarts or
stuck-job reclaims; a sustained rate indicates jobs exceeding the 13 minute
lease/heartbeat budget or clock skew.

## Recommended SLOs and alert rules

Targets are starting points to calibrate after hosted staging measurements.

| SLO | Target | PromQL alert sketch |
|---|---|---|
| HTTP availability (non-5xx) | 99.5% over 30d | `sum(rate(coachxyz_http_requests_total{status=~"5.."}[5m])) / sum(rate(coachxyz_http_requests_total[5m])) > 0.01` |
| HTTP latency p95 | < 500 ms for `/health` and org reads | `histogram_quantile(0.95, sum by (le) (rate(coachxyz_http_request_duration_seconds_bucket[5m]))) > 0.5` |
| Analysis job success | > 95% of terminal outcomes | `sum(rate(coachxyz_job_outcomes_total{kind="analysis",outcome="failed"}[15m])) / clamp_min(sum(rate(coachxyz_job_outcomes_total{kind="analysis"}[15m])), 1) > 0.05` |
| Queue failure backlog | < 10 failed analysis jobs | `coachxyz_queue_jobs{kind="analysis",status="failed"} > 10` (also reflected by `/health/deep` status `degraded`) |
| Outbox delivery lag | oldest pending < 60 s | `coachxyz_outbox_oldest_pending_seconds > 60` |
| Outbox permanent failures | 0 new in 15m | `increase(coachxyz_outbox_deliveries_total{result="failed"}[15m]) > 0` |
| Artifact integrity | no `artifact.missing` events | alert on structured log/event `artifact.missing` or `artifacts.reconcile` warnings |

Suggested Prometheus scrape config:

```yaml
scrape_configs:
  - job_name: coachxyz-server
    metrics_path: /metrics
    authorization:
      type: Bearer
    # When SERVICE_TOKEN is enabled the server expects x-service-token; use a
    # reverse proxy that injects the header, or a scrape job with a header
    # action instead of a bearer token:
    #   headers: { x-service-token: "<secret>" }
    static_configs:
      - targets: ["server:8000"]
```

## Logs and traces

- Server logs are single-line JSON with a `type` discriminator (`logEvent`).
  Key events: `queue_drain_error`, `stuck_jobs_reclaimed`, `outbox_drained`,
  `outbox_drain_error`, `outbox_events_pruned`, `analysis_job_failed`,
  `analysis_job_retry_scheduled`, `ai_report_job_failed`,
  `notification_outcome_error`.
- Engine logs are JSON (`ts`, `level`, `logger`, `message`, optional
  `exception`). Maintenance sweeps log `maintenance <module>.<sweep> mode=...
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
