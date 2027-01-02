# Staging and production deploy runbook

End-to-end steps for the three-tier deploy: **web on Vercel**, **server and
engine on Render**, **Postgres** (Neon/Supabase), plus Neon Managed Better Auth, Resend, Gemini
and Sentry. Keep secrets in the platform dashboards — never in this file.

## Current staging status

On 29 December 2026 the exact staging candidate `0661c8c` passed hosted CI. GitHub staging reviewers and branch restriction are configured. The separate Vercel project is configured for `web-next` but has no deployed revision, and the Render workspace rejected creation of staging services because free usage was exhausted. Wait for the free quota reset, then create isolated services and verify the staged Managed Better Auth configuration and provide a valid Gemini key. The prior production Render services tracked `main` with automatic deployments enabled. Correct provider configuration before a production promotion. See [verification evidence](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md).

## 0. Accounts and inputs

- [ ] Domain + DNS control
- [ ] Neon Managed Better Auth branch with verified email and trusted origins (see `docs/AUTHENTICATION.md`)
- [ ] Postgres project (Neon or Supabase) with a connection string
- [ ] Render workspace + GitHub repo access
- [ ] Vercel account + the `web-next` project
- [ ] Resend account with a verified sending domain
- [ ] Google Gemini API key
- [ ] Sentry projects for web/server/engine (optional but recommended)

## 0.5 Release safety (mandatory)

Repository-owned provider config disables automatic Git deploys:

- `render.yaml` / `render.staging.yaml`: `autoDeploy: false` on every service.
- `web-next/vercel.json`: `"git": { "deploymentEnabled": false }`.

Confirm in the Render and Vercel dashboards that auto-deploy is also disabled
there (a blueprint sync / redeploy may be needed for the file change to take
effect). With both platforms auto-deploying on push, a merge could reach
production without an approval gate.

One-time GitHub setup for `.github/workflows/deploy.yml`:

1. Create environments `production` and `staging` under Settings →
   Environments.
2. Require reviewers on both. Restrict `production` to the `main` branch and
   `staging` to `codex/staging`.
3. Configure separate environment-scoped secrets with the same names in each
   environment: `VERCEL_DEPLOY_HOOK_URL`, `RENDER_ENGINE_DEPLOY_HOOK_URL`,
   `RENDER_SERVER_DEPLOY_HOOK_URL`. Each Render service has its own hook.

Releases are manual: Actions → **Deploy** → Run workflow from the target branch with the target
environment and the full 40-character SHA from the passing CI run. The
workflow refuses to run unless:

- the target branch tip equals the requested SHA,
- CI has a completed successful push run for that SHA on that branch,
- the GitHub environment has configured reviewers and approval is granted,
- the branch tip still equals the SHA immediately before hooks fire.

Render hooks pin the exact SHA; the Vercel hook follows its configured branch.
Confirm the provider deployment IDs, revisions and live status after dispatch.
The workflow fails if the branch tip moves before the web hook. Record the previous runnable web/server/engine revisions and DB
schema version before dispatching so rollback targets stay identifiable.

## 1. Local gate before deploying

Run from the repo root unless noted:

```bash
DATABASE_URL= npm run check # typecheck + lint + tests + format
cd engine && python -m pytest tests -q
docker compose -f docker-compose.prod.yml config --quiet   # compose validity
```

CI additionally runs dependency audits, a real Postgres job and container
builds. Record the exact commit being deployed.

## 2. Database

1. Create the production database and copy its `DATABASE_URL`.
2. The server creates/updates the schema on first boot
   (`coachxyz_schema_meta.version` records it).
3. **Take a backup immediately after the first successful boot** and confirm
   the provider's backup/PITR retention in its dashboard.
4. Record the region; keep it close to Render/Vercel for latency.

## 3. Engine (Render)

Deploy `render.yaml` or create a Docker web service with `rootDir: engine`.

| Env | Value |
|---|---|
| `PORT` | `8001` |
| `DATA_DIR` | `/app/data` (disk mount) |
| `ENVIRONMENT` | `production` |
| `SERVICE_TOKEN` | shared secret (same everywhere) |
| `GEMINI_API_KEY` | from Google AI Studio |
| `SERVER_URL` | the production web origin (CORS) |
| `SENTRY_DSN` | optional |

For single-instance local storage, attach a persistent disk at `/app/data` when media must survive restarts. Free staging uses a dedicated Private Blob namespace for durable media and ephemeral scratch. Provision the engine execution schema before enabling shared state. For hosted execution select Blob and a dedicated PostgreSQL state schema following [shared engine state](engine-shared-state.md). Verify:

```bash
curl -s https://<engine>/health
curl -s -H "x-service-token: $SERVICE_TOKEN" https://<engine>/health/deep
```

`/health/deep` must report `pose_model`, `workspace_ready` and disk space.

## 4. Server (Render)

| Env | Value |
|---|---|
| `ENGINE_URL` | engine origin (Render private/public URL) |
| `FRONTEND_URL` | the production web origin (CORS) |
| `DATABASE_URL` | Postgres connection string |
| `SERVICE_TOKEN` | shared secret |
| `REQUIRE_SERVICE_TOKEN` | `1` |
| `NODE_ENV` | `production` |
| `RESEND_API_KEY` / `RESEND_FROM_DOMAIN` / `RESEND_FROM_NAME` | email |
| `SENTRY_DSN` | optional |
| `SCAN_UPLOAD_MAX_MB` / `ANON_SCAN_UPLOAD_MAX_MB` | optional (default 150 / 20) |

The free plan is allowed to sleep (no keepalive by design). On wake the service
boots, recovers interrupted queue claims and drains queued jobs. Closing the
browser does not cancel an analysis once it has been admitted. Verify:

```bash
curl -s https://<server>/health
curl -s -H "x-service-token: $SERVICE_TOKEN" https://<server>/health/deep
```

## 5. Web (Vercel)

Import the repo, set the project root to `web-next`, framework Next.js.

| Env | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | server origin, **no trailing slash, set before build** |
| `SERVICE_TOKEN` | same shared secret |
| `APP_BASE_URL` | `https://<your-domain>` |
| `NEON_AUTH_BASE_URL` / `NEON_AUTH_COOKIE_SECRET` | Branch auth URL and independent cookie secret |
| `NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_AUTH_TOKEN` | optional |

Deploy, then attach the production domain and confirm TLS.

## 6. Provider configuration

- **Managed Better Auth:** configure the production branch, trusted origins, verified email, custom SMTP, and production OAuth credentials. Follow
  `docs/AUTHENTICATION.md`.
- **Resend:** verify SPF/DKIM for the sending domain; send one test email to an
  approved inbox.
- **Gemini:** restrict the API key to the intended API; check quota/billing.
- **Sentry:** confirm events arrive from all three tiers with PII settings you
  intend.

## 7. Post-deploy verification

- [ ] `/health/deep` green on server and engine
- [ ] Owner signs in, creates a workspace, invites a coach
- [ ] Small clip uploads, scans, analyses, and the result is downloadable
- [ ] Chat responds; a share link opens signed out
- [ ] Player account sees only its own data
- [ ] One invite/report email arrives in an approved inbox
- [ ] Queue drains and no 5xx in logs
- [ ] Record web/server/engine revisions and the database schema version

## 8. Rollback

See `docs/runbooks/rollback.md`. A database newer than the deployed build is
refused at boot by design.

## Staging

Use the isolated staging credentials and `render.staging.yaml` on the
`codex/staging` branch, a separate managed-auth branch, a separate Postgres
database and a staging Vercel project. The staging engine is intentionally
ephemeral (no disk), so restart-recovery checks need a paid instance with a
disk first. Record the staging revisions independently from production.
Staging releases use the same manual `Deploy` workflow with target `staging`
and require approval through the `staging` GitHub environment.

## Deploy record

| Date | Web rev | Server rev | Engine rev | DB schema | Verified by |
|---|---|---|---|---|---|
| | | | | | |
