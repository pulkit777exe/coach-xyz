# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| main | :white_check_mark: |

## Reporting a Vulnerability

Please report security vulnerabilities through GitHub's private security advisory flow for this repository. If private advisories are unavailable, contact the repository maintainers directly before opening a public issue.

We aim to acknowledge reports within 5 business days and provide a remediation timeline after triage.

## Security controls and release verification

- Neon Managed Better Auth verified sessions establish identity. The API verifies service credentials, signed attribution and scoped capabilities for private data and media.
- PostgreSQL holds durable job state and organization data. Server authorization, tenant scoping and audit redaction are covered by tests.
- Keep `SERVICE_TOKEN`, database credentials, Managed Better Auth cookie secrets, Gemini and Resend credentials in protected environment settings. See [secret rotation](docs/runbooks/secrets-rotation.md).
- Run dependency audits and the full CI workflow on the exact intended revision. Staging and production approval are recorded in the [release runbook](docs/runbooks/deploy.md).
- Use [privacy requests](docs/runbooks/privacy-requests.md) for export and deletion workflows, and [disaster recovery](docs/runbooks/disaster-recovery.md) for recovery drills.

The 29 December staging candidate passed hosted CI. This does not establish production provider configuration, privacy compliance or vulnerability-free operation. See [release verification](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md) for outstanding checks.
