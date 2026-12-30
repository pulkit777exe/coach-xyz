# Sports Performance Intelligence Platform — Current Codebase Map

Current domain modules for the schema 6 release candidate. See [architecture](../ARCHITECTURE.md) for service boundaries.

## Server (`server/src/`)

| Domain                    | Routes                                                                                                                                | Data layer                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Identity boundary         | `lib/serviceGuard.ts`, `lib/attribution.ts`, `lib/jobAccess.ts`, `lib/httpErrors.ts` (shared error handler: app + smoke)              | —                                                                                       |
| Caller + permissions      | `lib/caller.ts` (`resolveCaller`), `lib/permissions.ts`                                                                               | `lib/orgMembers.ts` (roles), `lib/teams.ts`                                             |
| History/analyses          | `routes/status.ts`, `routes/analyze.ts` (thin, via admission), `routes/download.ts`, `routes/auth.ts` (cancel/delete), `routes/me.ts` (analyze via admission roster scope) | `lib/admission.ts` (rate→validate→quota→tier→persist→enqueue→usage), `lib/analyses.ts` (history/stages/stats persistence), `lib/analysisPolicy.ts` (org quota/tier/usage + retention), `lib/jobs.ts`, `lib/serverJobsStore.ts`, `lib/workerLifecycle.ts`, `lib/engine.ts`, `lib/jobGuard.ts` (ownership + failed-mark) |
| Findings                  | `routes/auth/findings.ts`                                                                                   | `lib/findings.ts` (scoped CRUD) + `lib/findingsPolicy.ts` (gate, CSV, trend parser)     |
| Clips                     | `routes/auth/clips.ts`                                                                                                 | `lib/clips.ts` (scoped CRUD, single-tx create) + `lib/clipsPolicy.ts` (caps, validator) |
| Registry                  | `routes/scan.ts`, `routes/auth.ts` (sync)                                                                                             | `lib/registry.ts` (organizations, videos, player_events)                                |
| Users                     | `routes/auth.ts` (sync), `routes/me.ts`                                                                                               | `lib/users.ts`                                                                          |
| Chat                      | `routes/chat.ts`, `routes/auth/chat.ts` (history + chat-turn)                                                                                          | `lib/chatMessages.ts` (single home, both surfaces), `lib/chatTurn.ts` (one-turn interactor)   |
| Org subdomains            | `routes/org/` (students, attendance, schedule, reports, objectives, billing, compete, plans, wellness, performance, overview, shared) | `lib/orgRoster.ts`, `lib/orgAttendance.ts`, `lib/orgReports.ts`, `lib/orgObjectives.ts` (`lib/orgData.ts` is a compat barrel) + `lib/historyStore.ts` (shared store helper) |
| Members/invites/audit     | `routes/members.ts`, `routes/teams.ts`                                                                                                | `lib/orgMembers.ts`, `lib/invites.ts`, `lib/audit.ts` (`AUDIT_ACTIONS`), `lib/teams.ts` |
| Player hub                | `routes/me.ts`                                                                                                                        | `lib/orgData.ts` (scoped reads)                                                         |
| Sport vocab               | `routes/sports.ts` (guard-exempt, cached, degrades to [])                                                                             | engine sport packs via `GET /sports/{sport}/positions`                                  |
| Email/share/notifications | `routes/email.ts`, `routes/share.ts`, `routes/notifications.ts`, `routes/aiReports.ts`                                                | `lib/mailer.ts`, `lib/shareTokens.ts`, `lib/notificationsStore.ts` + `lib/notificationsEvents.ts` (via `lib/notifications.ts` shim), `lib/aiReportData.ts`    |
| Schema + connection       | —                                                                                                                                     | `lib/historyStore.ts`, `lib/migrations.ts`, `server/migrations/` (schema 6)                                      |

## Engine (`engine/`)

| Stage                                    | Module                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes/SSE/sessions/multicam/sport-vocab | `main.py` + `routes/{scan,jobs,legacy,chat}.py` (incl. `GET /sports/{sport}/positions`, `POST /upload-intent`, `POST /scan-from-key`, job status/SSE/download) |
| Orchestrator + explicit stages           | `core/pipeline.py` (prepare → track → candidates → judge → measure/result → render → publish), `core/scan_service.py`, `core/job_params.py` |
| Detection/tracking/pose                  | `core/people.py`, `core/track.py`, `core/pose.py`, `core/motion.py`, `core/matchup.py` |
| Gemini + prompts + guards                | `core/llm.py` (model fallback + schema validation), `core/prompts.py` (untrusted-content fencing) |
| Evidence/scoring/quality                 | `core/measure.py` (criteria → evidence + camera gates), `core/evidence.py`, `core/result.py` (composite, failures, registry), `core/performance.py` (honest stat layer), `core/failures.py`, `core/provenance.py`, `core/exports.py`, `evaluation/protocol.py` |
| Media/storage/sports                     | `core/video.py` (ffmpeg/ffprobe), `core/render.py`, `core/storage.py` (Local/S3 seam), `core/sports.py` (pack loader + position vocab), `engine/sports/*.json` |
| Jobs/events/sessions                     | `core/jobs.py`, `core/events.py`, `core/sessions.py`, `core/db.py`, `core/postgres_state.py` (SQLite or shared Postgres) |

## Web (`web-next/`)

| Area              | Entry                                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pipeline (coach)  | `lib/usePipeline.ts` (single event machine over `lib/useScanFlow.ts` scan seam + `lib/jobPolling.ts`)                                                                                                                                                                                                                                          |
| Pipeline (player) | `components/player/PlayerHub.tsx` renders from `usePipeline` (injected `meStartAnalysis` + toast, no navigation)                                                                                                                                                                                                                        |
| Management pages  | `app/dashboard/{students,teams,members,audit,reports,schedule,attendance,history,settings}` over `app/dashboard/_shell.ts` (page shell: session + gate + org + fetchers + fallback) + `components/org/*` (9ui; `PreferencesSection`, position vocab Select, Monday-first calendar; home is role-differentiated: full / staff / personal player view; objectives have a List/Board kanban toggle) |
| Analysis views    | `components/{AppClient,AnalysisDetailClient,ResultsSummary,VideoPlayer,FindingsTimeline,ChatLayout,ClipsSection,...}`                                                                                                                                                                                    |
| Clients           | `lib/data/*` (deep core: transport, errors, attribution, query/mutate/stream/upload) + thin per-entity facades `lib/scan.ts`, `lib/chat.ts`, `lib/library.ts`, `lib/user.ts`, `lib/org/*` subdomains (via `lib/org.ts` shim), `lib/teams.ts`, `lib/members.ts`, `lib/meApi.ts`, `lib/sports.ts` (positions), `lib/serviceProxy.ts` (proxy allowlist), `lib/preferences.tsx` (theme/week-start/motion) |
| Notifications     | `components/notifications/NotificationBell.tsx` (dashboard sidebar + marketing header)                                                                                                                                                                                                                   |
| Discovery         | `components/SidebarSearch.tsx` (⌘K palette: role-gated pages + player search)                                                                                                                                                                                                                            |
| Nav gating        | `lib/nav.ts` (`MEMBERS_NAV_ROLES`, `AUDIT_NAV_ROLES`, `visibleNavGroups`)                                                                                                                                                                                                                                |
| RSC data          | `lib/serverData.ts` (React.cache)                                                                                                                                                                                                                                                                        |

## Conventions (must keep)

- No barrel imports; direct paths only. No components defined in components.
- Identity: browser-direct capability routes use `x-attribution`; everything
  else transits the `/api/service` proxy with service headers.
- `resolveCaller()` is the only way to derive role/teams/scope in a route.
- Admission (`lib/admission.ts`) owns the analyze enqueue path — routes map outcomes, never re-implement quota/priority.
- Worker lifecycle (`lib/workerLifecycle.ts`) owns retry/sweeps/shutdown with `lib/serverJobsStore.ts` for claims.
- Page shell (`app/dashboard/_shell.ts`) owns the dashboard preamble — pages declare data needs.
- Static vocab routes stay guard-exempt end to end (engine → `routes/sports.ts` → `isStaticVocabPath`); extend all three when adding one.
- `auditRoute()` is the only way to write audit entries from a route.
- Every page carries a `PageHeader` trail rooted at Home (detail pages use the record name); the analysis room keeps its interactive title with plain-text crumbs.
- Engine streaming: no gzip; SSE deadlines + heartbeats; timeouts on Gemini.

## Organization roles

| Membership | Scope |
| --- | --- |
| Owner | Organization-wide management and access. |
| Head coach | Assigned teams and authorized coaching/management actions. |
| Junior coach | Assigned teams and limited coaching actions. |
| Player | Self-scoped linked-student workflow. |

The permission matrix in `server/src/lib/permissions.ts` is authoritative. The six browser personas exercise both coach and athlete cross-scope denials.
