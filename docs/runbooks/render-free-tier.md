# Render Free-tier sleep behavior

Reference for the web services in `render.yaml` / `render.staging.yaml`.
Verified against [Render free services](https://render.com/docs/free) and
[health checks](https://render.com/docs/health-checks).

## Platform facts

- **750 Free instance hours per workspace per month**, shared by every Free
  service. When they run out, all Free services are suspended until the next
  month.
- A **Free web service sleeps after 15 minutes** without inbound HTTP requests
  or WebSocket messages. Waking takes about a minute. Spun-down services do not
  consume instance hours.
- The **local filesystem is lost** on restart, redeploy or spin-down.
- While asleep, `/robots.txt` is answered automatically with `Disallow: /`.
  Render health probes only target *running* instances.

## Services

The production names below are those declared in `render.yaml`. Actual connected services observed on 29 December were `coached-server` and `coached-engine`; verify dashboard plan, disk and revision before changing a deployment.

| Service | Plan | Notes |
| --- | --- | --- |
| `coachai-server` (prod) | **Free** | API + Postgres queue worker |
| `coachai-engine` (prod) | Starter (paid) | Always on, 20 GB persistent disk |
| `coachxyz-staging-server` | **Free (planned)** | Isolated staging API; creation blocked by exhausted quota on 29 December |
| `coachxyz-staging-engine` | **Free (planned)** | Creation blocked by quota; local SQLite/media are ephemeral |
| `web-next` | Vercel | Not on Render; public pages do not call the API for anonymous visitors |

## What wakes a service

- Real API requests from the web app (`/api/service` proxy, capability routes,
  job polls while an analysis runs, uploads, downloads).
- `/share/<token>` views: the public page resolves the token through the API.
- Notification SSE reconnects. The client pauses the stream on hidden/idle tabs
  and resumes on visibility/input, so an abandoned tab stops re-waking the API.
- Bots/scanners hitting `/health`, `/`, or random paths.
- Deploys.
- External monitors (UptimeRobot or similar) pointed at Render URLs. This is
  the one non-app source: a 5-minute monitor is effectively an always-on
  keep-alive. Monitor the Vercel frontend instead if you want a signal without
  waking Render. (Owned by the user; handled separately.)

The engine may call a configured webhook callback. Account for that traffic and the durable API reconciliation loop when estimating wake usage.

## Queue behavior when the server sleeps

- **Queued** jobs are durable in Postgres `server_jobs`; sleep only delays them
  until the next wake.
- **Running** jobs can be interrupted mid-claim. On wake, boot-time recovery
  reclaims jobs whose durable leases expired (or fails jobs that exhausted their
  attempts), then the drain runs. The engine job itself is idempotent by
  `engine_job_id`, so a retry attaches to the existing work instead of
  duplicating it.
- A client retry of `POST /api/analyze-video` or `/api/me/analyze` carries an
  `Idempotency-Key`; the server returns the first job for that caller/key
  instead of admitting a second one.
- Worst case after a sleep: an interrupted analysis waits for service wake and lease expiry
  before recovery, unless a user request reconciles it first via status polling.

## Neon

The 1-second queue claim loop (and the 15-second cancellation sweep) keeps the
Neon compute active for as long as the Render server is awake. Once Render
sleeps, the queries stop and Neon can suspend after its idle window. If you want
Neon to suspend sooner, the smallest change is an idle backoff on the drain
timer (kick it immediately on enqueue) rather than a fixed 1-second poll.

## Estimating monthly awake hours

Read each service's usage in the Render Dashboard → Billing → Monthly Included
Usage. A rough model: each wake costs at least 15 minutes (0.25 h), and a busy
period costs its duration instead.

| Scenario | Prod server | Staging server | Staging engine | Total |
| --- | --- | --- | --- | --- |
| Fully idle | 0 h | 0 h | 0 h | **0 h** |
| Low: 3 wakes/day + 1 h activity | ~30 h | ~5 h | ~5 h | **~40 h** |
| Base: 10 wakes/day + 2 h activity | ~100 h | ~15 h | ~15 h | **~130 h** |
| Busy: 30 wakes/day + 3 h activity | ~280 h | ~30 h | ~30 h | **~340 h** |

Assumptions: 30-day month, 15-minute minimum tail per wake, staging used only
during working sessions, production engine paid (not counted). Before removing
the keepalive the prod server alone was ~720 h/month, leaving ~30 h for both
staging services.
