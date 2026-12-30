# Contributing to CoachXYZ

## Development

1. Read [setup](setup.md), [architecture](ARCHITECTURE.md) and [repository conventions](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/AGENTS.md).
2. Create a feature branch and keep changes scoped to the issue.
3. Use `npm ci` in `web-next/`, `bun install --frozen-lockfile` in `server/`, and install Python dependencies from `engine/requirements.txt` in a virtual environment.
4. Use isolated database, media and provider test fixtures. Keep environment files and credentials out of Git.

## Verification

From the root, run `DATABASE_URL= npm run check` and `npm run build`. For database-independent server tests use `cd server && DATABASE_URL= bun test`. Run the engine tests from `engine/` with `python -m pytest tests -q` and `python -m ruff check .` when the development tooling is installed. Consult [CI parity](docs/runbooks/ci-parity.md) for database, browser and container integration checks.

Update shared contracts and their consumers together. Follow [schema integrity](docs/runbooks/schema-integrity.md) for migration changes and refresh generated documentation when a checked-in snapshot changes.

## Pull requests

Describe the change, verification, known limitations and any migration or rollback implications. Attach relevant screenshots for UI changes. The [release workflow](docs/runbooks/deploy.md) governs staged and production deployments.

Report security issues privately using [SECURITY.md](SECURITY.md). Follow the [code of conduct](CODE_OF_CONDUCT.md).
