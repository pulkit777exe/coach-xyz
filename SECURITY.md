# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| main | :white_check_mark: |

## Reporting a Vulnerability

Please report security vulnerabilities through GitHub's private security advisory flow for this repository. If private advisories are unavailable, contact the repository maintainers directly before opening a public issue.

We aim to acknowledge reports within 5 business days and provide a remediation timeline after triage.

## Troubleshooting

### Common Issues

**Database Connection Failed**
- Ensure PostgreSQL is running: `docker compose up -d database`
- Check connection string in `.env` file
- Verify `DATABASE_URL` is set correctly

The application is Redis-free; there is no Redis service or `UPSTASH_*`
variable to configure. Job state, share tokens, report jobs and org data live in
Postgres, and rate limiting is a bounded in-memory limiter per instance (see
`docs/DURABLE_STATE.md`).

**Node.js Version Mismatch**
- Ensure Node.js 20+ is installed
- Use `nvm use 20` or `fnm use 20`

**Python Version Mismatch**
- Ensure Python 3.11+ is installed
- Use `pyenv install 3.11.0` and `pyenv global 3.11.0`

**Pre-commit Hooks Failing**
- Run `pre-commit autoupdate` to update hooks
- Run `pre-commit run --all-files` to run all hooks manually