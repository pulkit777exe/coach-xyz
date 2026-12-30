# Rollback runbook

Use when a release is bad and rolling forward is slower than going back.
Record the deployed revisions (web, server, engine) and the database schema
version before you start. Repository configuration disables automatic Git deploys. Confirm provider settings before any rollback; releases are
dispatched from `.github/workflows/deploy.yml` with an explicit SHA and
environment approval. Platform rollback actions stay available in the Vercel
and Render dashboards.

## What can be rolled back independently

| Tier | Platform | How |
|---|---|---|
| Web | Vercel | Deployments → the last good deployment → **Promote to Production** (instant alias move), or redeploy the previous commit. |
| Server | Render | Service → Deploys → the last good deploy → **Rollback**, or deploy the previous commit. |
| Engine | Render | Same as the server. Confirm the engine state schema and storage compatibility first, especially when using shared PostgreSQL execution. |
| Database | Postgres | **Not** rolled back automatically. See below. |

## Database compatibility (the part that bites)

`coachxyz_schema_meta.version` is the schema version this build expects
(`SCHEMA_VERSION` in `server/src/lib/dbSchema.ts`). At boot:

- DB version **equal or older** → apply-mode startup runs pending ordered migrations; verify-mode startup requires an exact, complete migration ledger.
- DB version **newer** than the build → the server logs
  `SchemaTooNewError` and exits. This is deliberate: an old build must not
  write against a newer schema.

So a code rollback after a schema change has two safe options:

1. **Roll forward** with a fixed build (preferred).
2. **Restore the pre-deploy database backup** (see `docs/BACKUP_RESTORE.md`),
   then roll the code back. This loses writes made after the backup.

Never drop columns or tables by hand to make an old build boot.

## Procedure

1. Announce the incident and stop deploys.
2. Capture evidence: failing revision, `/health/deep`, server/engine logs.
3. Roll back web and/or server/engine to the last known-good revisions.
4. If the server refuses to boot on `SchemaTooNewError`, choose option 1 or 2
   above before retrying.
5. Verify: `/health` and `/health/deep` (with the service token), sign in,
   open one analysis, enqueue one job, confirm the queue drains.
6. Record the rollback (revisions, reason, DB action) in the ops log.

## Drill log

| Date | Drill | Result |
|---|---|---|
| 2026-12-23 | Set `coachxyz_schema_meta.version=2` on a throwaway Postgres 17 database and booted the current build (`SCHEMA_VERSION=1`) | **Passed**: the build refused to start with `SchemaTooNewError`; after resetting the version to 1 it initialized and booted normally |

The Vercel/Render platform rollback actions are dashboard operations and were
not exercised here; they are part of the first hosted staging drill.
