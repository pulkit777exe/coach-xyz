# CoachXYZ Setup Instructions

## Overview

This document explains how to run the CoachXYZ system locally. The project has three tiers:

- **`engine/`** — Python (3.11+ locally, 3.12-slim in Docker) + FastAPI video-analysis pipeline (MediaPipe + Gemini)
- **`server/`** — Bun + Elysia middleware (Postgres-backed durable queue, org data layer, PostgreSQL persistence)
- **`web-next/`** — Next.js 16 + React 19 frontend (npm, not bun)

The engine CLI lives at `engine/cli/`.

## Prerequisites

- Docker (recommended) — dev setup is driven by `docker-compose.yml`
- Python 3.11+ (for non-Docker engine; Docker uses 3.12-slim)
- Bun 1.x (for non-Docker server)
- Node 22 + npm (for the frontend; web-next uses npm, CI uses `npm ci`)

## Quick start (Docker)

```bash
cp .env.prod.example .env
# Fill in SERVICE_TOKEN, managed-auth vars and GEMINI_API_KEY (required by Compose interpolation).
# The development Compose file uses its bundled local PostgreSQL database.
docker compose up --build
```

- Engine: http://localhost:8001 (`/health`)
- Server: http://localhost:8000 (`/health`, Swagger at `/swagger`)
- Web: http://localhost:3000
- PostgreSQL: localhost:5432 (disposable development data by default)

The server depends on the engine being healthy and will wait (`condition: service_healthy`). For a migration-role connection, run `cd server && SCHEMA_MIGRATION_MODE=apply bun run migrate`. Application deployments can then use `SCHEMA_MIGRATION_MODE=verify` with runtime credentials after verifying the matching ledger. See `docs/runbooks/schema-integrity.md`.

## Local setup (without Docker)

### 1. Engine (Python)

```bash
cd engine
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env           # optional: GEMINI_API_KEY, SERVICE_TOKEN, DATA_DIR
python -m uvicorn main:app --host 0.0.0.0 --port 8001
```

`GEMINI_API_KEY` is optional for local development. Without a working provider, supported analysis paths use pose measurements, deterministic feedback and explicit review limitations. Live model review requires a valid key.
Production (`ENVIRONMENT=production`) refuses to start without `SERVICE_TOKEN`.

Docker includes the checksummed EfficientDet-Lite0 person detector. To enable the same independent body localization in a local engine installation, place the official int8 artifact in the configured `DATA_DIR/models` directory or set `PERSON_MODEL_PATH` to it. From `engine/` with the default data directory:

```bash
mkdir -p data/models
curl -fsSL -o data/models/efficientdet_lite0.tflite \
  https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite
echo '0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb  data/models/efficientdet_lite0.tflite' | sha256sum -c -
```

If the local model is absent or cannot be initialized, analysis uses pose-based localization.

Run the test suite:

```bash
python -m pytest tests/ -q
```

### 2. Server (Bun + Elysia)

```bash
cd server
bun install
cp .env.example .env           # set ENGINE_URL, DATABASE_URL, SERVICE_TOKEN, SENTRY_DSN
bun run dev                    # or bun run start
```

Required env: `ENGINE_URL` is required — the server exits at boot if it is unset (local
default in `.env.example` is `http://localhost:8001`). `DATABASE_URL` is optional —
history, the durable analysis queue, share tokens, org data and rate-limit-backed features
degrade gracefully when absent. Rate limits default to scan 10/min, analysis 5/hr, chat 30/hr,
download 60/hr, scan-progress 30/min, clips 60/hr, email 20/day per org, AI reports 10/hr per
org (see `server/.env.example`). `RETENTION_DAYS` (default 365) drives the daily prune sweep;
`ORG_DAILY_ANALYSIS_LIMIT` (default 50) caps analyses per org per UTC day;
`WORKER_CONCURRENCY` (default 1) sizes the analysis worker. There is no Redis or BullMQ.

### 3. Frontend (Next.js)

```bash
cd web-next
npm ci
cp .env.example .env.local     # set NEXT_PUBLIC_API_URL, managed-auth vars, NEXT_PUBLIC_SENTRY_DSN, SERVICE_TOKEN
npm run dev
```

Frontend: http://localhost:3000

Managed Better Auth is required for `/dashboard/*`, `/account`, and authenticated uploads. Minimal vars:
`NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET` (at least 32 characters),
`APP_BASE_URL=http://localhost:3000`.

`SERVICE_TOKEN` must match the server's value — it authenticates the identity-bearing
proxy (`web-next/app/api/service/[[...path]]/route.ts`) to the server. Unset only in local dev,
where the server guard is inert and logs a warning on startup. See [architecture authentication](ARCHITECTURE.md#4-authentication-and-authorization).

## Root orchestration

Install the repository development tooling with `npm ci` from the root. The repo-root `package.json` drives both TypeScript apps (the engine stays separate):

```bash
npm run dev          # node .scripts/dev.mjs: server (:8000) + web (:3000)
DATABASE_URL= npm run check # typecheck + lint + tests + format check (both TS apps)
npm run typecheck    # server tsc + web tsc
npm run lint         # server eslint + web eslint
DATABASE_URL= npm run test  # server unit tests + web vitest without live DB
npm run build        # web next build
npm run smoke        # server live HTTP smoke (needs .env + running server + Neon DB)
```

Per-app: `npm run dev:server`, `npm run dev:web`. Server uses `bun`, web-next uses `npm`.

## Environment variables

| Variable | Where | Default | Required |
|---|---|---|---|
| `GEMINI_API_KEY` | engine | — | no (deterministic fallback without it) |
| `GEMINI_MODELS` | engine | `gemini-3.8-flash,gemini-3.8-flash-lite` | no |
| `GEMINI_MIN_INTERVAL_S` / `GEMINI_TIMEOUT_S` / `GEMINI_THINKING_BUDGET` | engine | `2` / `240` / `0` | no |
| `DATA_DIR` | engine | `./data` | no (persistent disk in production) |
| `STORAGE_BACKEND` | engine | `local` (dev), `blob` (hosted), `s3` (legacy) | no |
| `ENGINE_STATE_DATABASE_URL` | engine | empty (SQLite state); direct/unpooled Neon URL when enabled | yes for shared PostgreSQL/object-storage execution |
| `S3_BUCKET` / `S3_REGION` / `S3_ENDPOINT_URL` (+ AWS creds) | engine | — | yes (when `STORAGE_BACKEND=s3`) |
| `MAX_UPLOAD_MB` / `ANALYSIS_FPS` / `ENGINE_WORKERS` | engine | `500` / `12` / `1` | no (the server caps browser uploads lower: 150 MB signed in, 20 MB guest) |
| `ENVIRONMENT` | engine | `development` | no (`production` enforces the token + CORS checks) |
| `SERVICE_TOKEN` | engine + server + web-next | — | yes in production (identity boundary; inert if unset in dev) |
| `REQUIRE_SERVICE_TOKEN` | server | — | set to `1` in production |
| `SERVER_URL` | engine | `http://localhost:8000` (CORS) | no |
| `ENGINE_URL` | server | `http://localhost:8001` | yes |
| `FRONTEND_URL` | server | `http://localhost:3000` (CORS) | no |
| `PORT` | server | `8000` | no |
| `WORKER_CONCURRENCY` / `REPORT_WORKER_CONCURRENCY` | server | `1` / `1` | no |
| `SCAN_RATE_LIMIT` | server | `10` (per minute) | no |
| `ANALYSIS_RATE_LIMIT` | server | `5` (per hour) | no |
| `CHAT_RATE_LIMIT` / `DOWNLOAD_RATE_LIMIT` | server | `30` / `60` (per hour) | no |
| `SCAN_PROGRESS_RATE_LIMIT` / `CLIP_RATE_LIMIT` | server | `30` (per min) / `60` (per hour) | no |
| `EMAIL_RATE_LIMIT` / `AI_REPORT_RATE_LIMIT` | server | `20` (per day/org) / `10` (per hour/org) | no |
| `RETENTION_DAYS` | server | `365` (min 30) | no |
| `ORG_DAILY_ANALYSIS_LIMIT` | server | `50` (per org per UTC day) | no |
| `ANON_DAILY_ANALYSIS_LIMIT` | server | `50` (shared per UTC day, durable) | no |
| `ANON_GLOBAL_SCAN_RATE_LIMIT` / `ANON_GLOBAL_INTENT_RATE_LIMIT` | server | `20` / `60` (shared per minute per instance) | no |
| `RETENTION_MODE` / `RETENTION_BATCH_SIZE` | server | `preview` / `500` | no |
| `ENGINE_RETENTION_MODE` | engine | `apply` (also preview and disabled) | no |
| `DATABASE_URL` | server | — | recommended (durable queue/history/org data; graceful degradation) |
| `MAX_NON_UPLOAD_BODY_BYTES` | server | `2097152` | no |
| `SCAN_UPLOAD_MAX_MB` / `ANON_SCAN_UPLOAD_MAX_MB` | server | `150` / `20` | no (signed-in / anonymous scan upload caps) |
| `RESEND_API_KEY` (+ `RESEND_FROM_DOMAIN/NAME`) | server | — | no (email routes return 501 `EMAIL_NOT_CONFIGURED` when unset). `RESEND_FROM_DOMAIN` is a full sender address on a verified domain (bare verified domains map to `noreply@<domain>`; empty uses `onboarding@resend.dev`). |
| `SENTRY_DSN` | engine + server | — | no |
| `NEXT_PUBLIC_SENTRY_DSN` | web-next | — | no (web client errors; build-time `SENTRY_AUTH_TOKEN` uploads source maps) |
| `NEXT_PUBLIC_API_URL` | web-next | `http://localhost:8000` | yes |
| `STORAGE_UPLOAD_ORIGINS` | web-next | empty | yes for browser-direct object uploads |
| `NEWS_LICENSED_IMAGE_SOURCES` / `NEWS_IMAGE_ORIGINS` | web-next | empty | only with publisher image reuse permission and exact HTTPS CDN origins |
| `SERVICE_PROXY_MAX_BODY_BYTES` | web-next | `2097152` | no |
| managed-auth vars (`NEON_AUTH_BASE_URL` / `NEON_AUTH_COOKIE_SECRET`, `APP_BASE_URL`) | web-next | — | yes (for auth) |

Vercel Private Blob is the primary hosted media backend. Choose media storage independently of PostgreSQL.

| Engine configuration | Media and analysis state |
|---|---|
| Single instance, simplest setup | `STORAGE_BACKEND=local`, leave `ENGINE_STATE_DATABASE_URL` and `STORAGE_UPLOAD_ORIGINS` empty. Persist `DATA_DIR` across restarts. |
| Single hosted instance | `STORAGE_BACKEND=blob`, `BLOB_SIGNER_URL` pointing to the API, and private store credentials on the API. Persist `DATA_DIR` for SQLite state. |
| Multiple engine replicas | `STORAGE_BACKEND=blob` and `ENGINE_STATE_DATABASE_URL` pointing to PostgreSQL. All replicas share the same Blob namespace and state database. |
| Legacy S3 installation | `STORAGE_BACKEND=s3`, configure the bucket and browser upload origin. |

A host with an ephemeral filesystem needs durable storage to retain videos and
analysis state across redeploys. For self-hosting, a persistent local volume is
sufficient for a single engine. S3-compatible storage uses immutable
`raw/{session}/{angle}/{uuid}.mp4` sources plus one `results/{job}.mp4` per
analysis, with presigned browser-direct uploads (`POST /upload-intent` →
`POST /scan-from-key`). Set `STORAGE_UPLOAD_ORIGINS` on the web tier to the exact
HTTPS origin(s) returned by the presigned upload endpoint (comma-separated).
Configure the bucket CORS policy for the web origin and POST requests. For a local
MinIO fixture, use its exact loopback HTTP origin.

### Private Blob configuration

1. Create or select a private Blob store. Set `BLOB_PRIVATE_STORE_ID` and `BLOB_PRIVATE_READ_WRITE_TOKEN` on the Bun API only. Use a separate store or a distinct `BLOB_OBJECT_PREFIX` for staging.
2. Set the engine's `STORAGE_BACKEND=blob`, `BLOB_SIGNER_URL` to the API base URL, and the shared `SERVICE_TOKEN` on API and engine. The signing endpoint fails closed without a token.
3. Set `STORAGE_UPLOAD_ORIGINS` in the web environment to the actual signed upload origin (currently `https://vercel.com`). Set `MEDIA_DIRECT_ORIGINS` on API and web to the exact private store origin returned by a signed GET. A blank media origin retains authenticated proxy streaming.
4. Enable `DEFER_ANNOTATED_RENDER=true` after qualifying source playback and on-demand exports. The pipeline uses the same canonical source clock for analysis and annotated rendering.
5. Run the opt-in live Blob integration against an isolated signer namespace before switching an existing installation. Copy and checksum existing media before changing any existing storage backend. A backend change alone does not migrate stored bytes.

See [Vercel Private Blob](https://vercel.com/docs/vercel-blob/private-storage) and [signed URL SDK reference](https://vercel.com/docs/vercel-blob/using-blob-sdk#signed-urls).

## VSCode Tasks

`.vscode/tasks.json` wires up Docker-compose tasks for engine + server + frontend (build/up/logs).
Open the Command Palette (`Ctrl+Shift+P`) → "Tasks: Run Task" to use them.

## Usage

1. Open http://localhost:3000
2. Upload a video (MP4/MOV/AVI/MKV, ≤150 MB signed in / ≤20 MB guest). The system detects players and either auto-analyses
   single-player clips or asks you to pick a player.
3. Wait for analysis (30–120s), then view results and chat with the AI coach.
4. Download the annotated video from the results or dashboard detail page.

## Coach dashboard & player hub

Account roles (`coach` or `player`) describe how the account originated.
Live membership roles determine the available actions in each academy.

| Membership | Main workflow |
|---|---|
| Owner | Set up a workspace and teams, add roster entries, invite staff and players, manage usage and permissions, and monitor reports. |
| Head coach | Manage assigned teams, run analyses, review findings, assign objectives, schedule sessions and send reports. |
| Junior coach | Read assigned team information, analyze clips, mark attendance and draft reports. |
| Player | View the personal hub, analyses, feedback, objectives, reports, attendance and schedule; upload clips and submit a follow-up. |

Sign in using the address on your invitation and accept the link. The new
academy becomes the selected workspace. Use the organization selector to
switch between active memberships. A newly invited account on a fresh device
opens the academy when its personal workspace is empty.

The dashboard is served at `/dashboard`; the Player Hub is served at
`/player` or the dashboard landing of a selected player membership.
Role enforcement lives in the server guard (`serviceGuard.ts` and
`permissions.ts`), with organization/team/self scopes. The role-specific
navigation and controls reflect those server permissions.

The current self-service player scope supports one linked roster enrollment;
simultaneous player enrollment across multiple academies still needs explicit
selection.

## Test suites

```bash
cd engine   && python -m pytest tests/ -q
cd server   && DATABASE_URL= bun test
cd web-next && npm test
```

Or run everything TypeScript with `DATABASE_URL= npm run check` from the repo root (adds
`tsc --noEmit`, eslint, and prettier checks). The live smoke suite
(`server/scripts/smokeOrgHttp.ts`) needs `.env` + a running server backed by
Neon. DB-integration tests run against the live DB locally (Bun autoloads
`server/.env`) and skip in CI without `DATABASE_URL`. Fully offline: blank the
infra env (`DATABASE_URL` empty) — rate limiting falls back to in-memory and DB
tests skip, so the suite runs green with no network.

## Supported sports

Gemini auto-detects the sport unless forced via the `sport` parameter; per-sport
positions, camera-angle guidance, scoring rules, and in-video key metrics live in
`engine/sports/*.json`.

| Sport | Result values scored |
|---|---|
| Basketball | made, missed (shots, 3-pointers, layups tracked) |
| Football | goal, missed, saved, offside, blocked |
| Cricket | four, six, boundary, wicket, dot ball, singles, twos, threes |
| Tennis | winner, error, in play, ace, double fault |
| Baseball | hit, out, error, walk, strikeout, home run |
| Hockey | goal, save, missed, blocked, post |

## Architecture

```
coach-xyz/
├── engine/          # Python FastAPI analysis engine (MediaPipe + Gemini, local/S3 storage)
│   └── sports/      # Per-sport config JSON (events, positions, camera angles, scoring, key metrics)
├── server/          # Bun/Elysia middleware (Postgres durable queue, org data layer, Supabase history, rate limiting)
├── web-next/        # Next.js 16 frontend (pipeline SPA + coach dashboard + player hub + marketing)
├── docs/            # feature docs + durable-state/architecture notes + runbooks
├── docker-compose.yml       # dev compose (engine + server)
├── docker-compose.prod.yml  # hardened prod compose
└── render.yaml              # Render blueprint (engine starter + server free)
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full data model and request flows.
