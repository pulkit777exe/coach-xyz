# Changelog

## Unreleased — release candidate 0661c8c (29 December 2026)

### Added

- Managed Better Auth replacement through Neon with verified-email linkage to existing account ownership, new authentication screens and isolated provider checks.

- PostgreSQL-backed durable API jobs, fenced engine execution leases, checkpoints, transactional delivery and versioned migrations (server schema 6).
- Optional shared PostgreSQL and S3-compatible engine runtime, alongside single-engine SQLite and local media storage.
- Organization and player workflows, scoped evidence findings, drill feedback, reanalysis, privacy requests and audit logs.
- Shared contracts, browser persona qualification, backup and restore rehearsals, capacity and observability checks.
- Publisher image display for separately licensed news feeds and clearer player feedback and recording-quality guidance.

### Verification

All six hosted CI jobs passed for the staging candidate. The release also passed local full-stack tests and managed Neon snapshot recovery. Actual hosted application staging, Gemini inference, Auth0 staging sign-in and independently annotated sports accuracy remain release gates. See [verification evidence](docs/runbooks/hardening-verification.md).

Earlier development and changes are recorded in the Git history and [architecture decision records](docs/adr/README.md).
