# AGENTS.md

Guidance for agents working in this repo. Read `ARCHITECTURE.md` for the data model and request flows; `setup.md` for local setup.

## Project

CoachXYZ — multi-sport AI video analyzer. Three deployable tiers plus shared config:

- `web-next/` — Next.js 16 (App Router) + React 19 + TS + Tailwind v4. Coach dashboard, marketing site, player hub.
- `server/` — Bun 1.x + Elysia. Auth sync, org data layer, Postgres-backed durable job queue, PostgreSQL persistence, email (Resend).
- `engine/` — Python (3.11+ locally, 3.12-slim in Docker) + FastAPI. Video analysis pipeline (Gemini + MediaPipe).
- `engine/sports/` — per-sport scoring config JSON (the runtime packs). `docs/` — feature docs.

`web-next/proxy.ts` is the Next 16 Managed Better Auth middleware (passthrough, not a reverse
proxy). The identity proxy is `web-next/app/api/service/[[...path]]/route.ts`
(allowlisted `/api/org|auth|email|me/*` → server with service headers); video
downloads use the session-aware `web-next/app/api/download/[jobId]/route.ts` stream handler.

## Commands

Run from repo root (orchestrated via root `package.json`):

```bash
npm run dev          # parallel: bun dev (server:8000) + next dev (web:3000)
npm run check        # typecheck + lint + tests (both TS apps)
npm run typecheck    # server tsc + web tsc
npm run lint         # server eslint + web eslint
npm run test         # server bun test + web vitest
npm run build        # web next build
npm run smoke        # server live HTTP smoke (needs .env + running server + Neon DB)
```

Per-app: server uses `bun`, engine uses `pip`/`python`, web-next uses `npm` (CI also uses npm).

Tooling hygiene (learned 2026-10-13): always run app commands from the app dir (`cd server && bun run type-check`, never bare `bunx tsc`/`npx <bin>` from root — root has no local binaries, so the runner fetches wrong packages). Verify file writes landed (do not trust heredoc output alone). `/tmp/opencode` is volatile across restarts — rebuild the engine test venv there when missing.

Test baselines (keep green): server unit suite `bun test` with `DATABASE_URL=` = 661 pass / 59 database-dependent skips / 0 fail across 78 files. Web `vitest run --no-file-parallelism` = 1,045 pass across 117 files. Reachability 281 source files / 117 test files → 216 statically imported (76.9%), 3 loaded only by the generic render sweep, 62 touched by nothing (10.8% of lines). Engine suite = 283 passed, zero skips, including PostgreSQL shared-runtime and MinIO integration on local Python 3.14. Both TS apps typecheck and lint with zero warnings. Fresh PostgreSQL 17.12 server suite = 710 pass / 4 separately gated retention/import skips; both separate gates passed (26 and 11 assertions). Organization HTTP smoke = 52/52. Schema 6 backup/restore, shared engine-state and S3 restore (13 artifact checksums), two-engine HTTP media smoke, Node 24 Webpack production build, and real S3 media journeys for all six Chromium personas and the anonymous guest passed locally. Two API/two engine capacity ladder completed 25 jobs once each; actual engine process termination recovered on natural lease expiry. Prior production-image Python 3.12 and Bun container healthchecks passed. Prior hosted CI passed all six jobs on commit `d9be278` ([run 52499510190](https://github.com/pulkit777exe/coach-xyz/actions/runs/52499510190)); managed Neon staging snapshot restore matched source row counts. Hosted staging (Render free quota), live Gemini inference, Managed Better Auth hosted staging browser sign-in, real schema migration on the staging clone, hosted media recovery and annotated analysis accuracy remain release gates. (Verified 2026-12-29; see `docs/runbooks/hardening-verification.md`.)

Per-request dedup: RSC pages import data fetchers from `lib/serverData.ts` (React.cache-wrapped) and the session via `lib/session.ts` (`getSession`, React.cache) — never call entity-facade/`lib/org` fetchers or `readSession()` directly from pages. Facades/`lib/org` stay for client components, middleware (`proxy.ts`), and route handlers. Heavy client visuals (recharts) load via `next/dynamic` with `ssr: false`.

## Skills

Consulted skill guidance (installed locally, not vendored in the repo):

- `vercel-react-best-practices` — 70 perf rules, priority 1→8 (waterfalls, bundle size, server perf, client fetching, re-render, rendering, JS perf, advanced). Consult `SKILL.md` for the priority table and per-rule files under `rules/` when writing/refactoring React code.
- `nextjs-react-typescript` — TS/Next conventions (RSC bias, mobile-first, Suspense, images).

## Frontend conventions (from the skills, reconciled with repo state)

- **Data fetching**: parallelize independent fetches with `Promise.all` (async-parallel). Use `unstable_noStore()` on authenticated dashboard pages serving fresh data; nothing to cache, fetches hit the live API. Prefer server components; add `"use client"` only where Web APIs/interactivity are needed.
- **No barrel imports.** Import directly (`@/components/org/ScheduleClient`, not `@/components`). Statically analyzable paths only.
- **Primitives**: use `@/components/9ui/ui/*` (button, badge, card, dialog, input, select, tooltip, chart, etc.). Legacy `components/ui/*` is deleted — do not resurrect. shadcn-style 9ui where available.
- **Re-render hygiene**: no components defined inside components; no synchronous `setState` in effect bodies (defer via `requestAnimationFrame`, move to event handlers, or derive during render); use functional `setState` and lazy `useState(() => ...)` for expensive init; keep non-trivial derived data in `useMemo` (e.g., `byDay` map in ScheduleClient); use `Map`/`Set` for repeated lookups (not `find` in loops).
- **Conditional rendering**: prefer ternaries over `{x && ...}` when the left side could render a falsy number. Watch `.length`-based conditionals.
- **Styling**: Tailwind classes via the token system in `app/globals.css` (`bg-card`, `text-muted-foreground`, `border-border`). Marketing and authenticated pages follow the light, dark, or system preference through semantic tokens. Mobile-first.
- **Client data arch**: the app does not use SWR/React Query — plain `fetch` with in-flight race guards. Don't add a data-fetching lib without asking.
- **Voice/structure**: functional components, descriptive boolean names (`isLoading`, `hasError`), lowercase-with-dashes dirs, TS. Keep new shared components in the repo's existing `export default function` style.

## Server/API conventions

- Identity boundary: Elysia `onBeforeHandle` `as: "global"` in `src/lib/serviceGuard.ts`. Headers `x-service-token` + `x-verified-auth0-id`; missing/wrong/account mismatch → 403. Keep new org/email/auth/me routes under this guard.
- Browser-direct capability routes (`scan.ts`, `analyze.ts`, `chat.ts`, `download.ts`, `status.ts`) never trust a raw `x-auth0-id`. For attribution, the web mints a signed token via `/api/me/attribution/mint` (`src/lib/attribution.ts`, HMAC-SHA256 over `sub.exp`, SERVICE_TOKEN keyed) and sends it as `x-attribution`; the server `verifyAttributionToken()`s it. Add endpoints for minting only under serviceGuard.
- Row uniqueness for org tables is org-scoped: `attendance UNIQUE (auth0_id, student_id, session_date)` and `performance_metrics UNIQUE (auth0_id, student_id, metric_key, measured_at)`. Keep `ON CONFLICT (…)` targets in `orgData.ts` in sync with these constraint column lists (idempotent migration lives in `ensureInitialized` in `historyStore.ts`).
- PostgreSQL helpers live in `src/lib/` (`orgData.ts`, `historyStore.ts`). Data-layer functions take optional filter opts (e.g., `getUserAnalyses(…, { unlinked })`) rather than adding query params at the route layer.
- Email: `src/lib/mailer.ts`. `RESEND_API_KEY` unset → routes return 501 `EMAIL_NOT_CONFIGURED` by design; smoke asserts it.
- Env: documented in `server/.env.example` and `web-next/.env.example`; keep them in sync with `process.env` reads.

## Environment / secrets

- `SERVICE_TOKEN` shared secret set on both server and web for the identity boundary.
- `RESEND_API_KEY` needed for live invite/report/attendance email.
- Live Neon DB through `DATABASE_URL` (server); web access is through the service proxy. Users auto-link to org members by email.

`SettingsClient.tsx` (173)
