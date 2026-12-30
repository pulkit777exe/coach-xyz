# CoachXYZ documentation

Use this index to find the current source of guidance for each task. Release evidence is dated and tied to the tested revision.

## Start here

| Task | Guide |
| --- | --- |
| Run locally or configure dependencies | [Setup](../setup.md) |
| Understand data, service boundaries and request flows | [Architecture](../ARCHITECTURE.md) |
| Find implementation modules | [Codebase map](CODEBASE_MAP.md), [glossary](../GLOSSARY.md) |
| Contribute changes | [Contributing](../CONTRIBUTING.md), [agent conventions](../AGENTS.md) |
| Understand technical decisions | [ADRs](adr/README.md), [owner decisions](DECISION_RECORD_2026-12-02.md) |

## Product and analysis

- [Design foundations](DESIGN_FOUNDATIONS.md) and [frontend audit](runbooks/frontend-audit.md) — interface conventions and accessibility coverage.
- [Sports data and newsroom](SPORTS_DATA.md) — publisher rights, optional images, movement maps and external context.
- [Research alignment](RESEARCH_ALIGNMENT.md) and [analysis quality validation](runbooks/analysis-quality-validation.md) — evidence boundaries and evaluation.
- [Academy workflow verification](runbooks/academy-launch.md) and [manual QA](runbooks/manual-qa.md) — user journeys.
- [Privacy policy draft](PRIVACY_POLICY_DRAFT.md), [privacy requests](runbooks/privacy-requests.md) and [security policy](../SECURITY.md).

## Deployment and operations

| Task | Runbook |
| --- | --- |
| Current release status and evidence | [Hardening verification](runbooks/hardening-verification.md) |
| Staging and production deployment | [Deploy](runbooks/deploy.md), [release gates](runbooks/release-gate-v2.md) |
| Reproduce CI locally | [CI parity](runbooks/ci-parity.md), [coverage](runbooks/coverage.md) |
| Manage identity and credentials | [Managed Better Auth setup and migration](AUTHENTICATION.md), [secret rotation](runbooks/secrets-rotation.md) |
| Database changes and state | [Schema integrity](runbooks/schema-integrity.md), [durable state](DURABLE_STATE.md), [shared engine state](runbooks/engine-shared-state.md) |
| Recovery | [Backup and restore](BACKUP_RESTORE.md), [disaster recovery](runbooks/disaster-recovery.md), [rollback](runbooks/rollback.md) |
| Capacity and rollout | [Scaling](../SCALING.md), [capacity](runbooks/capacity.md), [staged rollout](runbooks/staged-rollout.md), [Render free tier](runbooks/render-free-tier.md) |
| Monitoring | [Observability](runbooks/observability.md) |

The checked-in research paper and results archive are retained as research artifacts. Generated reachability and color reports are retained where enforced by tests. Historical planning and audit drafts are available in Git history, with current decisions and operational evidence maintained in the documents above.
