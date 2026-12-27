# Production hardening verification and rollout

Status as of 2026-12-27: the original hardening revision passed hosted CI.
The subsequent schema 5 release includes versioned migrations, durable job
leases, transactional outbox delivery, shared contracts, and artifact integrity
verification. Isolated managed-database rehearsal has passed. Hosted staging
application deployment, provider integrations and approval remain release gates.

## Local results

| Area | Verification | Result |
|---|---|---|
| Database and retention | PostgreSQL 16 fresh schema, all DB-backed server tests, separate retention preview/apply test, schema v3 backup and restore | 627 tests passed; retention test passed; restore preserved analysis history and a privacy request |
| Auth and academy | Verified account bootstrap, aliases, invitations, team permissions, four roles and scoped HTTP smoke | Passed |
| Media and jobs | Synthetic actual server–engine smoke, metadata-first multipart upload, queued analysis, video range read, reanalysis, deletion | Passed |
| Object storage | Real local S3-compatible presigned upload size enforcement, scan and expiry cleanup | 1 integration test passed |
| Analysis engine | Local Python 3.14 and production-image Python 3.12 | 234 tests passed in each; S3 exercised separately |
| Model fallback and sport roles | Unconfigured/invalid provider handling, temporal player selection, role-specific metrics, real 360p CPU run | Passed local behavior checks; annotated accuracy validation remains open |
| Code quality | Production source indexed-access checks, tests/scripts TypeScript checks, both linters, formatter, Ruff | Passed |
| Web | Node 22.24.0 lockfile install, type-check, lint, Vitest, Next.js production build | 1,006 tests passed; build passed |
| Browser | Chromium on local production build with synthetic sessions for four roles, 390px mobile width, private export and request review, authenticated video range reads and seek | Passed; no page errors in the exercised flows |
| Container runtime | Built and booted server and engine Docker-format images on non-default ports | Liveness and engine deep health passed |
| Dependency audit | npm audit, bun audit, Python dependency audit | Web and Bun reported zero advisories. Pillow CVE-2026-137940 remains with no fix listed by pip-audit. Engine overlay code uses Image, ImageDraw and ImageFont; no ImageMath calls were found. |

These checks used isolated local fixtures. They establish application behavior
and build compatibility on the exercised environments.

The Node 22 Turbopack build passed before the final privacy history race fix.
The final source passed the full check and a Node 22 Webpack production build
with upstream Auth0 dynamic dependency warnings. Repeating the Turbopack build
was blocked by the execution environment's internal port-binding restriction.
Hosted CI should confirm the default production build on the final revision.

## Schema 5 release rehearsal

- Local Node 22 full checks passed with 629 server unit tests and 1,009 web
  tests. Python 3.14 passed 251 engine tests and Ruff; S3 integration is
  exercised in the hosted CI database/media job.
- Fresh disposable PostgreSQL 17: 32 academy, authorization, queue, privacy,
  lease, outbox and rate-limit integration tests passed. The original
  retention test and additional execution-history retention regression passed
  separately.
- The dedicated Neon `coachxyz-staging` project supplied a copied staging-only
  release branch. On synthetic records, schema 3 initialized before the
  upgrade. A recovery branch was created before applying schema 5. The
  upgrade and a second initialization passed; both branches retained nine
  analysis rows, 12 accounts, 13 membership rows and 12 queue rows. The
  recovery branch retained schema 3 while the release branch reached schema 5.
- A separate fresh database on the release branch passed the 32-test
  managed-database suite plus the final execution-history retention regression, including the four-role HTTP journey. The longer
  timeout accommodates remote database round trips. No production connection
  string, user records or storage objects were used.
- GitHub's deployment environments currently lack reviewer protection and
  the three scoped deploy hooks have not been configured. The manual release
  workflow now checks for configured reviewers before dispatching a protected
  job. Provider dashboards must also have automatic production deployment
  disabled before merging.

## Approval gates

Before starting hosted staging, obtain explicit approval for the target
environment and verify it is isolated from production data and credentials.
After the branch is committed and CI runs, require all relevant jobs to pass
on that exact revision. Keep the privacy policy draft private until counsel
and product review completes.

Staging should then verify:

- Managed Postgres backup recovery to a separate branch, schema upgrade to
  version 5 and repeat initialization, existing account links, data counts,
  job queue recovery, and tenant isolation (synthetic staging branch passed).
- Auth0 sign-in and invitation acceptance with owner, head coach, junior
  coach and athlete test accounts, including real callback and email
  verification behavior.
- Synthetic uploads through the hosted browser, both configured storage modes,
  cancellation, range playback, provider-unavailable analysis fallback and
  cleanup delivery. Confirm the service-token identity boundary and all
  public limits.
- Real transactional email with approved test recipients, and privacy request
  handling through the operator workflow.
- Retention preview counts, cancellation backlog, disk/storage capacity and
  protected deep health endpoints. Confirm the configured provider's media
  recovery procedures independently.
- An authorized annotated video evaluation across supported sports, roles,
  resolutions and camera cuts. See [analysis quality validation](analysis-quality-validation.md).

## Rollout and rollback

1. Record the exact tested revision, previous runnable revision, database
   schema version, deployment configuration, and backup identifiers. Verify
   an isolated restore before any production schema change.
2. Obtain approval for the staging release. Deploy the compatible engine and
   server, then the web tier. Keep server retention in preview. Confirm
   the engine retention mode separately because its storage lifecycle is
   independent.
3. Record staging checks and obtain production approval. Arrange a maintenance
   window or controlled write-drain for a schema change, including the durable
   queue and SQLite state. Take an authorized database and media backup with
   known recovery boundaries, then apply the tested revision.
4. Check deep health, queue claims, Auth0, permission gates and media playback.
   Keep retention deletion disabled or in preview until the operator approves
   the observed candidate counts. Monitor failures and cancellation backlog.
5. For a failed rollout, stop new writes and drain or preserve queued work.
   Prefer a schema-compatible corrective revision. Schema version 5's
   downgrade guard intentionally rejects an older server against a newer DB.
   Returning to the old schema requires a separately approved restoration or
   forward migration with reconciliation of all intervening writes. A database
   restore cannot recover missing media; use the matching engine/storage backup.
6. Rehearse the procedure on staging and record evidence before enabling
   destructive retention or claiming recovery guarantees.

No production deployment, merge or production migration was performed during
these checks.
