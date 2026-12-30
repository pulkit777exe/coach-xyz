# Local CI parity (web-next / server / engine) — prep and interpretation

This runbook documents the **expected** local commands and environment prerequisites to mirror CI, based on repo scripts and `.github/workflows/ci.yml`.

The December 29 release candidate passed hosted CI on all six jobs, including the web production build and 1,039 Vitest cases. Provider-specific staging remains a separate gate. See [verification evidence](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md).

## CI sources of truth

- Workflow: `.github/workflows/ci.yml`
- Root orchestration: `package.json`
- App manifests: `web-next/package.json`, `server/package.json`, `engine/requirements.txt`

Always run app commands from the app directory (see `AGENTS.md`: avoid bare `bunx`/`npx` from repo root so local binaries resolve correctly). Verify file writes landed after edits.

## Tool versions (match CI when chasing parity)

| Surface  | CI / target                                                          | Notes                                                                                           |
| -------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| web-next | **Node 22.x** (`actions/setup-node v7.2.0`, `node-version: 22`), npm | CI uses `npm ci` and lockfile `web-next/package-lock.json`.                                     |
| server   | **Bun** latest via `oven-sh/setup-bun v2.2.0`                        | CI uses `bun install --frozen-lockfile`.                                                        |
| engine   | **Python 3.12** (`actions/setup-python v7.1.0`)                      | Match `engine/Dockerfile` / CI; local 3.11+ may behave differently for version-specific issues. |

In sandboxed environments without Node/npm, `bunx tsc` / `bunx eslint` / `bunx vitest run` / `bunx next build` can be useful smoke checks but are **not** npm/Node CI parity.

## Environment files and variables

Copy the checked-in examples and fill required values; keep secrets local and never commit real values.

| App      | Example file            | Commonly needed for parity / smoke                                                                                                                                                                                                                                                                                                                                               |
| -------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| server   | `server/.env.example`   | `DATABASE_URL` (Neon/Postgres; required for DB-backed flows), `PORT`, `FRONTEND_URL`, `ENGINE_URL`, `SERVICE_TOKEN` (+ `REQUIRE_SERVICE_TOKEN=1` in prod-like runs), `RESEND_API_KEY` / `RESEND_FROM_*` for live email, rate/retention knobs as needed, `SENTRY_DSN` optional.                                                                                                   |
| web-next | `web-next/.env.example` | `NEXT_PUBLIC_API_URL`, Managed Better Auth vars (`APP_BASE_URL`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET`), `SERVICE_TOKEN` must match server for identity-proxied org routes, `SERVICE_PROXY_MAX_BODY_BYTES` optional, `NEXT_PUBLIC_SENTRY_DSN`/`SENTRY_AUTH_TOKEN` optional. `vitest.config.mts` sets `NEXT_PUBLIC_API_URL=http://localhost:3000` for tests. |
| engine   | `engine/.env.example`   | `SERVICE_TOKEN` (must match server when enforced), `SERVER_URL`, `GEMINI_API_KEY` optional (analysis can degrade/complete without quota in supported paths), storage/model/runtime knobs (`DATA_DIR`, `STORAGE_BACKEND`, etc.), `SENTRY_DSN` optional.                                                                                                                           |

For full-stack/manual flows, server, web-next, and engine must agree on URLs/tokens (`NEXT_PUBLIC_API_URL` → server, `ENGINE_URL` → engine, shared `SERVICE_TOKEN`).

## web-next (CI job `web-next`)

**CI:** Ubuntu, Node 22, shared contracts + architecture check, root tooling lockfile install, root audit and formatting check, web `npm ci`, `npm audit --audit-level=moderate`, `npm run type-check`, `npm run lint`, `npm test`, `npm run build`.

**Local parity (from `web-next/`):**

```bash
node -v   # target Node 22.x to match CI
npm ci
npm audit --audit-level=moderate
npm run type-check
npm run lint
npm test
npm run build
```

**Prereqs/notes:**

- Use lockfile-resolved install (`npm ci`) for parity; `npm install` can drift.
- Some checks/build behavior may depend on env vars present in CI/runtime (e.g. managed-auth/Sentry/public config). Compare with `web-next/.env.example` and CI secrets when reproducing CI-only failures.
- `npm test` runs Vitest (`vitest run`) per `web-next/package.json`.

## server (CI job `server`)

**CI:** Bun latest, shared contract verification (`node contracts/verify.mjs`), architecture check (`node scripts/architectureCheck.mjs`), `bun install --frozen-lockfile`, `bun audit`, `bun run type-check`, `bun run lint`, `bun test`, then a liveness load-smoke step (`bun run load-smoke` against a booted server `/health`, 200 requests at concurrency 10, p95 ≤ 500 ms, error rate ≤ 1%).

**Local parity (from `server/`):**

```bash
bun --version
bun install --frozen-lockfile
bun audit
bun run type-check
bun run lint
DATABASE_URL= bun test

# Liveness load smoke (matches CI server job)
PORT=18000 SERVICE_TOKEN=ci-load-token ENGINE_URL=http://127.0.0.1:18001 \
  DATABASE_URL= bun run src/index.ts >/tmp/load-server.log 2>&1 &
server_pid=$!
for _ in $(seq 1 30); do curl -sf http://127.0.0.1:18000/health && break; sleep 1; done
LOAD_URL=http://127.0.0.1:18000 LOAD_PATH=/health LOAD_CONCURRENCY=10 \
  LOAD_REQUESTS=200 SERVICE_TOKEN=ci-load-token bun run load-smoke
kill "$server_pid"
```

**Prereqs/notes:**

- Unit tests expect the configured test environment; live-Neon/integration coverage may require reachable `DATABASE_URL` and related env. Failures from DB connectivity are environmental unless reproduced against the intended database.
- HTTP smoke (`bun run smoke` from `server/`, or `npm run smoke` from root) is **not** part of the `server` unit job above; it runs in the `postgres` job with a live database and service token, and locally it requires `.env`, a running server, and DB/service access.

## postgres (CI job `postgres`)

**CI:** Ubuntu with a `postgres:17` service container, Bun, then:

- isolated retention suite (`RUN_RETENTION_DB_TESTS=1`);
- database-backed store suites (`clipsStore`, `chatMessages`, `notifications`,
  `orgMembers`) with `DATABASE_URL` set;
- fresh-database account-bootstrap, privacy, exhausted-worker, durable
  execution/outbox, rate-limit and academy integration suites
  (`RUN_ACADEMY_DB_TESTS=1`);
- the authenticated org HTTP smoke (`bun run smoke` with `SERVICE_TOKEN`);
- the isolated S3-compatible upload/cleanup integration;
- the synthetic server+engine media smoke (`python -m tests.academy_media_smoke`
  with a fake Gemini key and ffmpeg installed);
- a backup/restore rehearsal (`pg_dump -Fc` the migrated database, restore into
  `coachxyz_restore`, then run `bun run scripts/verifyMigration.ts` against the
  restored copy).

Each mandatory Postgres `bun test` step writes a JUnit report and runs
`bun scripts/assertJunit.ts <report>`; the gate fails if tests are skipped
(for example a mistyped `RUN_*` flag or missing `DATABASE_URL`), if there are
no tests/assertions, or if any test failed. This prevents a silently green
release gate from skipping DB coverage.

**Local parity:**

```bash
# Fresh Postgres 17 (podman example; any local Postgres works)
podman run -d --name coachxyz-pg17 -e POSTGRES_USER=coachxyz \
  -e POSTGRES_PASSWORD=coachxyz_test -e POSTGRES_DB=coachxyz_test -p 55432:5432 postgres:17
# From server/
DATABASE_URL=postgres://coachxyz:coachxyz_test@127.0.0.1:55432/coachxyz_test \
  bun test tests/clipsStore.test.ts tests/chatMessages.test.ts \
    tests/notifications.test.ts tests/orgMembers.test.ts \
    --reporter=junit --reporter-outfile=/tmp/stores-junit.xml
bun scripts/assertJunit.ts /tmp/stores-junit.xml
DATABASE_URL=postgres://coachxyz:coachxyz_test@127.0.0.1:55432/coachxyz_test \
  RUN_ACADEMY_DB_TESTS=1 ENGINE_URL=http://127.0.0.1:18001 \
  bun test tests/academyPostgres.test.ts tests/stuckRecovery.postgres.test.ts \
    tests/accountBootstrap.postgres.test.ts tests/privacy.postgres.test.ts \
    tests/durableExecution.postgres.test.ts tests/rateLimit.postgres.test.ts \
    --reporter=junit --reporter-outfile=/tmp/academy-junit.xml
bun scripts/assertJunit.ts /tmp/academy-junit.xml
```

**Prereqs/notes:**

- Use a **fresh** database per run: reused databases carry migration markers and durable queue rows that invalidate fresh-schema assertions.
- Media smoke needs ffmpeg/ffprobe on `PATH`, `DATA_DIR` on a writable temp dir, and the engine test server on the port the check expects (see `engine/tests/academy_media_smoke.py`).

The PostgreSQL job also exercises natural lease expiry after terminating a real
engine process, and a two-API/two-engine five- and twenty-admission capacity
ladder with shared PostgreSQL rate limits and S3 media.

## browser (CI job `browser`)

**CI:** Ubuntu, Postgres 17 service, Bun, Node 22, Python 3.12, ffmpeg,
Chromium, MinIO and two engine replicas using their own state database and a
shared bucket. The web build includes the exact `STORAGE_UPLOAD_ORIGINS` for
the fixture. After `seedPersonas.mjs` creates the synthetic academy and locally
managed-auth SDK sessions served by the loopback identity fixture, `verifyPersonas.mjs` checks all six scopes, coaching
follow-up and mobile keyboard upload. `PERSONA_MEDIA_FILE` enables real
presigned S3 upload, durable job completion, decoded video playback/range and
cross-scope media denials, as well as the anonymous guest flow and cancellation.
The engine uses deterministic synthetic pose/model providers and a short fixture-only model delay to exercise cancellation reliably.

**Local parity:** the December 29 native PostgreSQL 17.12 and MinIO loopback
fixtures passed all six real media journeys, four unauthorized media denials,
and the guest completion/cancellation checks in Chromium. Source was built in
a temporary copy with dedicated API and web ports. Both the web and server
origins must match the test environment; do not run the synthetic seeder against
a hosted API. Hosted CI still must repeat this gate on the release revision.

## containers (CI job `containers`)

**CI:** Ubuntu, Docker, builds `server/Dockerfile` and `engine/Dockerfile`, then boots each image on a non-default port and probes `/health` (server) and `/health/deep` (engine). This is the only check that exercises the deployed image shape rather than the source tree.

**Local parity (podman works too):**

```bash
podman build -t coachxyz-server:test -f server/Dockerfile server
podman build -t coachxyz-engine:test -f engine/Dockerfile engine
podman run -d --name server -e PORT=18000 -p 18000:18000 \
  -e SERVICE_TOKEN=ci-token -e ENGINE_URL=http://127.0.0.1:18001 coachxyz-server:test
curl -sf http://127.0.0.1:18000/health
podman run -d --name engine -e PORT=18002 -p 18002:18002 \
  -e SERVICE_TOKEN=ci-token -e DATA_DIR=/app/data -e STORAGE_BACKEND=local \
  -e ENVIRONMENT=development coachxyz-engine:test
curl -sf -H 'x-service-token: ci-token' http://127.0.0.1:18002/health/deep
```

**Prereqs/notes:**

- Render runs `linux/amd64`; on another host pass `--platform linux/amd64` (emulated) to match production.
- The engine build downloads the pose model, and `pip install` of mediapipe/OpenCV dominates its build time; expect several minutes without a layer cache.
- Podman in `enforcing` short-name mode refuses `FROM oven/bun:1` without a TTY; use a permissive `registries.conf` or a fully-qualified base image when building locally.

## engine (CI job `engine`)

**CI:** Python 3.12, shared contract verification (`node contracts/verify.mjs`), `pip install -r requirements.txt` plus `pytest ruff pip-audit`, `pip-audit -r requirements.txt --progress-spinner off`, `ruff check .`, `pytest tests -q`.

**Local parity (from `engine/`):**

```bash
python3 --version   # target 3.12 to match CI/runtime image
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
pip install pytest ruff pip-audit
pip-audit -r requirements.txt --progress-spinner off
ruff check .
pytest tests -q
```

**Prereqs/notes:**

- Match CI (3.12) when chasing version-specific issues.
- `/tmp`-based throwaway venvs may be volatile across restarts (see `AGENTS.md`).

## Root aggregate commands

From repo root (Node/npm + Bun required where invoked):

```bash
DATABASE_URL= npm run check # typecheck + lint + test + format:check
npm run typecheck
npm run lint
DATABASE_URL= npm run test
npm run build      # web-next build
npm run smoke      # server live HTTP smoke (needs .env + running server + DB)
npm run contracts:check
# From server/ (see docs/runbooks/capacity.md):
bun run load-smoke
```

Treat these as convenience wrappers; when debugging CI, prefer the per-job commands above.

## Interpreting common environment-only failures

- **DB unreachable / `ERR_POSTGRES_CONNECTION_REFUSED` / Neon connection errors:** server unit/integration or smoke tests cannot reach `DATABASE_URL`; verify credentials/network, that the DB is running/allowed, and rerun. Treat as environmental unless reproducible with a healthy DB.
- **`EMAIL_NOT_CONFIGURED` / 501 from email routes:** expected when `RESEND_API_KEY` is unset; smoke/tests may assert this behavior.
- **Auth/identity proxy failures (403/mismatch) in org routes:** often missing or mismatched `SERVICE_TOKEN` between server and web-next, or missing verified identity headers in direct calls; compare with `server/.env.example`, `web-next/.env.example`, and `web-next/app/api/service/[[...path]]/route.ts`.
- **Managed Better Auth sign-in issues locally:** missing or incorrect `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET` or trusted origin; these do not indicate CI parity for unit jobs but block manual/auth flows.
- **Engine analysis/media failures:** missing `GEMINI_API_KEY`/quota, ffmpeg/MediaPipe/model assets, or storage paths are infra/runtime limits; unit/pytest parity can still be valid if those suites pass.
- **Audit/dependency tool failures:** `npm audit`, `bun audit`, or `pip-audit` reflect dependency/security state, not necessarily application logic regressions; record versions and advisories when reporting.
- **Sandbox/tooling differences:** `bunx`-based checks in a Node/npm-less environment are informative smoke signals, not a substitute for Node 22 + npm CI parity.
