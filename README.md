# CoachXYZ

CoachXYZ is an evidence-aware sports video analysis and coaching workspace for individual athletes and academies. It supports baseball, basketball, cricket, football, hockey and tennis.

[![CI](https://github.com/pulkit777exe/coach-xyz/actions/workflows/ci.yml/badge.svg?branch=codex%2Fstaging)](https://github.com/pulkit777exe/coach-xyz/actions/workflows/ci.yml) [MIT license](LICENSE)

## What the application does

- Upload a clip, identify the athlete, run analysis and review timestamped findings and annotated video.
- Review measured and uncertain evidence, ask follow-up questions, and turn actionable feedback into practice objectives.
- Manage academy teams, students, staff, schedules, attendance, reports and player progress with scoped access for coaches and athletes.
- Follow licensed sports headlines and publisher-supplied images where available.

## Get started

Follow [local setup](setup.md) to configure PostgreSQL, Neon Managed Better Auth, the engine and the web app. The engine can use Vercel Private Blob for hosted media, local disk for development, or an existing S3-compatible bucket. Gemini and Resend credentials enable model review and email respectively.

| Component | Stack | Directory |
| --- | --- | --- |
| Web | Next.js 16, React 19, TypeScript, Tailwind 4 | `web-next/` |
| API and worker | Bun, Elysia, PostgreSQL | `server/` |
| Analysis | Python, FastAPI, MediaPipe, Gemini | `engine/` |
| Shared contracts | Versioned JSON definitions | `contracts/` |

From the repository root, `npm run dev` starts the web and API. Start the engine separately or use Docker as explained in [setup](setup.md). Use `DATABASE_URL= npm run check` for TypeScript checks, lint, tests, contracts, architecture and formatting.

## Documentation

- [Documentation index](docs/README.md) — product, engineering and operations guides.
- [Architecture](ARCHITECTURE.md) — service boundaries, data model and request flows.
- [Deployment](docs/runbooks/deploy.md) — staging and production configuration.
- [Release verification](docs/runbooks/hardening-verification.md) — latest verified evidence and remaining gates.
- [Contributing](CONTRIBUTING.md), [security](SECURITY.md), [code of conduct](CODE_OF_CONDUCT.md), [changelog](CHANGELOG.md).

The staging candidate passed all six hosted CI jobs on 29 December 2026. Live staging deployment remains blocked by Render free-tier capacity, and actual Gemini inference and hosted managed-auth verification remain release gates. See the release verification runbook before promoting any revision.
