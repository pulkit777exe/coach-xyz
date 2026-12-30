# Frontend modernization and accessibility audit

Status: consolidated 2026-12-28 (Architecture V2 Phase 10). This records what
is enforced by automated tests versus what remains manual browser/AT QA.

## Framework and data flow

- Next.js 16 App Router (RSC by default), React 19, Tailwind v4 semantic tokens,
  9UI primitives under `components/9ui/ui/*` (no legacy `components/ui`).
- Authenticated RSC pages use `lib/serverData.ts` (`React.cache`) and
  `lib/session.ts`; direct entity/`lib/org` fetchers stay in client components
  and route handlers.
- Heavy client visuals (charts) load through `next/dynamic` with `ssr: false`;
  client data fetching is plain `fetch` with race guards (no SWR/React Query).
- `usePipeline` covers scan/analyze/job progress states; shared reconnect
  helper responds to `online`/`visibilitychange`; cancel/refresh actions and a
  UI cancel control exist with DOM tests.
- `/dashboard/compare` fetches `GET /api/me/features` server-side and renders
  an additive provenance-diff table only when `analysis.compare_beta` is on;
  a failed flag read fails closed to the existing default compare view.

## Route loading, empty, error and pagination states

| Surface                    | Loading                     | Empty                                       | Error / unavailable                                                                       | Pagination                                                                      |
| -------------------------- | --------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `/dashboard` root          | `app/dashboard/loading.tsx` | per-widget empty copy                       | `app/dashboard/error.tsx` + partial-read banner (`OwnerHome`/`CoachHome` receive `error`) | recent analyses slice (20) + history link                                       |
| `/dashboard/history`       | segment `loading.tsx`       | distinct filtered vs first-run `EmptyState` | segment `error.tsx`; list read failure replaces list (no contradictory empty CTA)         | server-side `page`/`q`/`status`, 20/page with next-page probe                   |
| `/dashboard/reports`       | dashboard root boundary     | `ReportsClient` empty/initial failed state  | `initialLoadFailed` passed from RSC when reports fetch fails                              | full list (reports are bounded per org); AI job polling via shared `jobPolling` |
| `/dashboard/analysis/[id]` | segment `loading.tsx`       | detail empty/expired states                 | segment `error.tsx`; failed-read/expired tests                                            | analysis-specific                                                               |
| Other dashboard routes     | dashboard root boundary     | route-specific `EmptyState`/client states   | dashboard root `error.tsx`                                                                | n/a                                                                             |

## Automated a11y and design-system guards

- `lib/__tests__/a11yControls.test.ts` and `a11ySource.test.ts`: rendered/source
  checks for dialog/drawer names, focusable panels, inert closed drawers, unique
  hold-to-confirm `aria-describedby` ids, labelled inputs/select triggers, and
  marketing email field labels.
- `lib/__tests__/a11yOverlay.test.ts`: overlay focus/keyboard helpers.
- `components/a11y-name-sweep.test.tsx`: registry sweep of component accessible
  names.
- `lib/__tests__/colourTokens.test.ts`, `darkVariantTokens.test.ts`,
  `tailwindDefaultSizes.test.ts`, `typeScale.test.ts`, `bespokeTypeSizes.test.ts`,
  `disabledOpacity.test.ts`, `tokenUsage.test.ts`: semantic token, type-scale,
  default-size and disabled-contrast conventions.
- `lib/__tests__/noBarrels.test.ts`, `heavyClientDeps.test.ts`: import/bundle
  hygiene rules from repo conventions.
- `lib/__tests__/reachabilityStamp.test.ts`: keeps `AGENTS.md` and this repo's
  coverage figures pinned to a live `scripts/webReachability.mjs` run.

Current reachability (2026-12-28): 276 source files / 115 test files → 213
statically imported (77.2%), 3 loaded only by the generic render sweep, 60
touched by nothing (11.2% of lines). The untouched set is mostly `app/` route
modules; it is a testing-reachability signal, not proof of dead code.

`dashboardRouteStates.test.tsx` invokes three real async page functions with mocked identity/data dependencies and checks their returned client-boundary props for empty, failed and denied requests. It complements the real browser role matrix.

## Deliberately manual / not claimed by automation

`docs/runbooks/manual-qa.md` remains the release checklist for screen-reader
speech/order, real focus cursor behavior, touch ergonomics, 200% zoom/reflow,
multi-browser rendering, and media/network/storage behavior with live services.
Visual-regression baselines and real assistive-technology checks are not yet in
CI; the CI browser job instead proves the seeded persona/role journey in real
Chromium. Local qualification now covers actual S3 uploads and decoded video
playback/seek at mobile width for all six personas plus an anonymous guest,
including permission denials and guest cancellation.
