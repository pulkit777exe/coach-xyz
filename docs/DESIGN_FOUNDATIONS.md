# Design foundations — typography, UI libraries, role-based IA

Contract for everything visual in `web-next/`. Companion to
`docs/CODEBASE_MAP.md` (role matrix, server gaps) and `AGENTS.md` (frontend
conventions). Tokens live in `app/globals.css`; the two approved UI libraries
are **9ui** (structural primitives) and **interior.dev**
(micro-interactions). Rules below derive from the `better-typography` skill
(see "Verification" for what was and wasn't machine-checked).

## Tokens — color SSOT

`app/globals.css` is the only place raw color values may live: light on
`:root`, dark on `.dark`, surfaced to Tailwind via `@theme inline`. Groups:

| Group      | Tokens                                                                          | Notes                                                                                                   |
| ---------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Surfaces   | `background`, `card`, `popover`, `muted`, `sidebar`, `topbar`                   | one token per structural surface                                                                        |
| Ink        | `foreground`, `foreground-strong`, `muted-foreground`                           | strong = emphasis ink (`#ececec` in dark) — marketing headings/bold run one step hotter than body ink   |
| Brand      | `primary` (+ `-hover`), `link`, `score`                                         | `link` is the text-blue (`#1967c2` light / `#4da3ec` dark); fills and dots use `primary` in both themes |
| Borders    | `border`, `input`, `border-hover`, `sidebar-border`, `topbar-border`            | hairline ladder; topbar/sidebar carry their own exact hairlines                                         |
| Hover fill | `accent`, `surface-hover`, `fill-quiet`, `fill-quiet-hover`                     | `surface-hover` = card hover fill (`#fafafa` / `#1e1e1e`); quiet fills are the ⌘K search affordance     |
| States     | `danger` / `warning` / `info` / `success` (+ `-foreground`, `-border`), `check` | badges, banners, denied/empty states; `check` = static tick green (identical both themes)               |
| Charts     | `chart-1…5`                                                                     | data-viz only                                                                                           |

Call-site rules:

- **No hex/rgba colors in `.tsx`.** Allowed literals: shadow specifications
  and media/canvas drawing (e.g. `VideoPlayer` score fills — media-space, not
  theme-space).
- **Never hand-write a `dark:` pair.** If a value differs by theme it is a
  token; if the pair has no token yet, add one value-exact (that is how
  `link`, `foreground-strong`, `surface-hover` and `border-hover` landed).
- **Use semantic hover tokens.** Public entry and marketing actions use inverse canvas/ink contrast; workspace status and interactive accents use blue. The blue interactive accent uses #1967c2 in light mode
  and #286bb8 in dark mode, with hover tokens #1456a4 and #3377c3 respectively.
  The canvas is #f8f8f8 in light mode and #161616 in dark mode.
- Tinted blue surfaces (pills, icon chips) use `primary` at opacity, so the
  accent follows the selected theme.
- The legacy `--marketing-*` alias layer was deleted (zero call sites);
  semantic tokens are the safety net.
- Color migration status (round 10, 2026-09-25): **zero** raw hex/rgba
  classes remain in first-party `web-next/**.tsx` — marketing was the last
  holdout (~360 substitutions this round, on top of the earlier app/dashboard
  sweep). Remaining literal colors are exactly the allowed cases above,
  plus token opacity halves like `dark:bg-white/8` (`white` is a theme
  color, not a leftover).

## Typography

CoachXYZ neutral light and charcoal dark appearance, with a system-following option. Faces via `next/font` (self-hosted woff2):
Inter 400/500/600/700 **plus the real italic style** (the marketing blockquote
renders italic — never let the browser synthesize it), Geist Mono 400/500 for measurements, timestamps and dense numeric data. Geist Pixel Circle is reserved for the C mark and sparse identity accents; navigation, forms and readable copy use Inter.

### Type scale — deviate as little as possible

| Size           | Use                                 | Canonical site                  |
| -------------- | ----------------------------------- | ------------------------------- |
| 40px bold      | display numerals (404, pricing)     | `app/not-found.tsx`             |
| 30–32px bold   | page `h1`                           | `components/org/PageHeader.tsx` |
| 28px semibold  | dashboard metric value              | `StatTiles` (OwnerHome)         |
| 18px semibold  | stat / callout value                | history summary                 |
| 15px medium    | empty-state title                   | `components/org/EmptyState.tsx` |
| 14px           | body + UI default (tables, buttons) | everywhere                      |
| 13px           | breadcrumb, section heading, meta   | `PageHeader` / `SectionHeading` |
| 12px           | captions, stat meta                 | `StatTiles`                     |
| 11px uppercase | metric labels, `tracking-[0.08em]`  | `metricLabelClass`              |

### Semantic size utilities

Six **font-size-only** utilities in `globals.css` (`@utility`, driven by the
`--text-*` vars): `text-label` (11px), `text-caption` (12px), `text-meta`
(13px), `text-body` (14px), `text-title` (15px), `text-lead` (16px). They
emit font-size alone — line-height, weight and tracking stay per the rules
below at the call site, so `text-meta` is pixel-identical to `text-[13px]`
while the scale itself moves from one place. Prefer them over `text-[Npx]`
whenever the size is one of the six; pinned by
`lib/__tests__/typeScale.test.ts`.

**Everything above 16px is bespoke**, and bespoke is permitted in the
component that owns it — 18px sub-headings, 26–68px marketing display,
28–40px page headings, 44px stat figures (`PageHeader`, `StatTiles`, hero
sections). The one rule is "outside the six and above the floor", rather
than an enumerated list of sizes: this paragraph previously named
_28–40px and 56/68px_ while the journey table below named _26–68px_, so
the 11 first-party sites at 26px and 44px were simultaneously violations
and permitted depending on which sentence a reader stopped at, and the 8
sites at 18px were named by neither. `lib/__tests__/bespokeTypeSizes.test.ts`
now parses the range below and fails if a first-party literal size falls
outside it, so the prose is load-bearing rather than decorative.

**Below 11px is NOT bespoke** — it is a named exception, because there is
no seventh rung below the floor and adding one is a design decision rather
than a refactor. The five current sites (a 9px count badge, a 10px
`<kbd>`, three 10px marketing dividers) are counted and rot-checked by
`lib/__tests__/typeScaleComponents.test.ts`, and the floor is pinned from
both sides so a `>= 17` style escape hatch cannot quietly admit 10px.

Vendored files (`components/9ui/**`, `components/interior/**`) stay
registry-faithful and keep their own sizes. Round 10 adopted the utilities
first-party-wide — **538 swaps** (430 core + 108 marketing/settings tail);
the only literal `text-[Npx]` left in the repo are vendored
`components/interior/**` (16) and comment references.

### Rules

- **Line-height**: headings `1.1–1.2`, body `1.5–1.6`, always unitless.
  `leading-none` only on one-line numerals/labels — never on text that can
  wrap to 3+ lines (that needs ≥ 1.4).
- **Letter-spacing**: negative on ≥ 28px headings (`tracking-[-0.015em]`);
  positive on uppercase ≥ 11px; none at reading sizes.
- **Weights**: ≥ 400 below 18px; weights under 300 are display-only ≥ 28px.
  Load the real face for every weight/style in use — no `font-synthesis`.
- **Tabular numerals**: `tabular-nums` on every changing value — dates,
  scores, counts, durations, prices.
- **Wrap**: `text-wrap: balance` on `h1–h6`, `pretty` on body/descriptions
  (both set in the `globals.css` base layer); `overflow-wrap: break-word`
  where a URL/id could escape; `nowrap` only on labels/badges.
- **Truncation**: `truncate`/`line-clamp` only when the full value stays
  reachable (tooltip, detail page, expanded view).
- **Measure**: long-form prose ≤ 75ch; page descriptions `max-w-[640px]`.
- **Inputs**: 16px on mobile — the 9ui Input ships `text-base md:text-sm`;
  never override with a raw `text-sm` (iOS zooms otherwise).
- **Font smoothing**: once on the root (`globals.css`), never per component.
- **Punctuation**: en dash for ranges (`2010–2020`), a real `…`, curly quotes
  in prose / straight in code; store copy in natural case and style with
  `text-transform`.

**Verified (round 11)**: a programmatic resize pass over 8 surfaces × {375,
768} × {light, dark} — 32/32 with zero page-level horizontal overflow, zero
console/page errors, and no unintended text clipping (the only hits are
`.sr-only` content and deliberate `truncate`). Real-content widows/wrapping
still deserve a human eye on long org names and long athlete names.

## UI libraries

### 9ui — structural primitives (`components/9ui/ui/`)

Base UI + Tailwind, copy-paste, themed entirely by our semantic tokens.

- **Vendored (15)**: avatar, badge, button, card, chart, checkbox, dialog,
  dropdown-menu, input, label, select, skeleton, sonner, switch, textarea.
  Usage leaders: `button` (×48), `input` (×19), `label`/`dialog` (×17),
  `select` (×11).
- **Offered, not yet vendored**: accordion, alert, alert-dialog, aspect-ratio,
  autocomplete, breadcrumbs, calendar, carousel, collapsible, combobox,
  command, context-menu, date-picker, drawer, emoji-picker, form, input-otp,
  kbd, menubar, meter, navigation-menu, number-field, pagination, phone-input,
  popover, preview-card, progress, radio-group, resizable, scroll-area, sheet,
  slider, table, tabs, toast, toggle, toggle-group, toolbar,
  tooltip.
- **Rule**: never hand-roll a primitive 9ui offers. Vendor it
  (`npx shadcn@latest add @9ui/<name>`, output into `components/9ui/ui/` —
  never legacy `components/ui/`) and theme through tokens only.
- **Next to vendor**: `tooltip` (generic hints). Loading states use the
  vendored `skeleton` (`org/StudentProfile` chart fallback); spinners and
  em-dash placeholders are deliberate choices in `SettingsClient` and stay.
  Bespoke overlays in `PerformanceChart` / `VideoPlayer` are
  chart/player-specific and stay hand-rolled.

### interior.dev — micro-interactions (`components/interior/`)

One file per moment (MIT, needs `motion`), organized by what the user is in
the middle of: Action Feedback, Input, Async, Notification, Overlay,
Navigation, Scroll, Data, Gesture, Content.

- **Vendored (15)**: copy-button, drawer, hold-to-confirm, lightbox,
  loading-button, modal, poll-results, popover, progress-bar, reading-progress,
  reorder-list, scroll-spy, segmented-control, show-more, tree-view.
- **Consumers**: `AnalysisDetailClient` (13 components), `AnalysisProgress` /
  `AppClient` / `PlayerHub` (`progress-bar`).
- **Rule**: the small finished behaviors come from here — async progress,
  hold-to-confirm for destructive actions, loading buttons that don't resize,
  exit-fade overlays. Don't rebuild them inline; don't use them where a plain
  9ui primitive is the right shape.

### Arbitration

| Need                                         | Use                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| Button, badge, form field, menu, table cell  | 9ui                                                                           |
| Dialog containing a form                     | 9ui `dialog`                                                                  |
| Imperative overlay flow (exit-fade contract) | interior `modal` / `drawer`                                                   |
| Menus (account, org switcher)                | 9ui `dropdown-menu` (the shared pattern)                                      |
| Loading button, progress, hold-to-confirm,   | interior                                                                      |
| copy, segmented control                      |                                                                               |
| Content placeholder while data loads         | 9ui `skeleton` (never a hand-rolled pulsing div)                              |
| Theming                                      | semantic tokens only (`bg-card`, `border-border`, `text-muted-foreground`, …) |

## Motion

Tokens in `globals.css`: `--dur-fast/base/slow` = 120/180/240ms (all < 300ms);
`--ease-out` in, `--ease-in` out; press = `scale(0.98)`; overlays dim rather
than shadow-float; entrance animations are capped at `--dur-slow` regardless
of call-site shorthand. Reduced motion (OS setting or `.reduce-motion`)
collapses movement to a 120ms opacity fade — information always arrives.

## Role-based IA (feature-clarity contract)

Every persona lands on a surface that shows **their** primary actions, and no
tile/button may dead-end into a page that renders read-only or denied for
them. Gating layers, outermost first:

1. **Nav** — route lists in `lib/nav` filter sidebar/drawer/search items.
2. **Page gate** — `AccessDenied` (title, allowed roles, way back) renders
   _before_ any data fetch on members/audit/history.
3. **Capability props** — `lib/permissions` booleans computed in RSC pages and
   threaded down; hide or omit what the server would reject.

`dashboardQuickActions(role)` derives the landing tiles (New analysis /
Add student / Schedule event / Invite member) from the same permission
source; pinned in `lib/__tests__/permissions.test.ts`.

| Persona      | Landing                | Quick actions                               | Key affordances                                                                               |
| ------------ | ---------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Owner        | `/dashboard` OwnerHome | New analysis, add student, schedule, invite | Academy-wide management, reports, findings, drills and Match Center                           |
| Head coach   | CoachHome              | New analysis, add student, schedule, invite | Assigned teams, review and assignment, attendance, report creation/export and match linking   |
| Junior coach | CoachHome              | New analysis                                | Assigned teams, attendance, report creation and read-only Match Center                        |
| Player       | Player Hub             | Analyze my video                            | Personal analysis details, objectives, follow-up submission, reports, schedule and attendance |

Navigation and actions use the active organization role. A person with staff membership
and a player identity can switch to the relevant workspace. Player self-service currently
resolves a single linked roster enrollment; multiple simultaneous athlete enrollments remain
an open product and access-scoping requirement.

### Settings center

One role-aware panel. The core sections appear in the same order for coaches and players: My account, Security, Privacy, and Preferences. Dashboard members see additional organization and usage records according to their capabilities. Notifications are available in the authenticated header.

| Section      | Who sees it | What it owns                                    |
| ------------ | ----------- | ----------------------------------------------- |
| My account   | everyone    | name, nickname, picture                         |
| Security     | everyone    | verified email, password reset link, log out    |
| Privacy      | everyone    | consent, data download, deletion request        |
| Preferences  | everyone    | theme, reduce motion, week start, in-app alerts |
| Members      | dashboard   | staff list, invites, roles, player roster       |
| Plan & usage | owner       | tier and today's usage                          |
| Records      | dashboard   | metric tiles                                    |

Appearance, calendar and in-app notification preferences are stored on the device. Disabling in-app notifications hides the bell and closes its live subscription; re-enabling fetches a fresh notification snapshot. Transactional invitations, reports and attendance emails use explicit user actions.

### States contract (every data surface)

1. **Loading** — skeleton or progress (9ui `skeleton` for content
   placeholders; interior `progress-bar` for async jobs).
2. **Empty** — `EmptyState` describing the page's purpose + a role-gated CTA
   (`action` prop) when the role may act (students/teams/reports do this).
3. **Error** — inline banner or error text; never a blank card.
4. **Denied** — `AccessDenied`, in the page gate, before fetching.

## Surfaces & flows (what the foundation serves)

| Flow               | Surfaces                                                                 | Foundation in play                                                                                          |
| ------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Discover → sign up | `/`, `/pricing`, `/features`, `/blog`, `/login`, `/signup` (topbar only) | theme-aware token pairs, neutral public CTA `foreground → foreground/85`, bespoke display type (above 16px) |
| Coach work session | `/dashboard/*` — sidebar shell, tables, dialogs, forms                   | 9ui primitives, `tabular-nums` metrics, states contract, `dashboardQuickActions(role)` gating               |
| Player session     | `/player` — topbar-only shell (no org pill, no Dashboard CTA)            | `PlayerHub` + interior `progress-bar`, analyze CTA                                                          |
| Analysis run       | upload → `AnalysisProgress` → `ResultsSummary` → `VideoPlayer` → chat    | interior `progress-bar`/`loading-button`, `--dur-*` motion, media-space colors (player overlay only)        |
| Report & share     | org reports → email → `/share/[token]` (read-only, shell-less)           | same tokens without sidebar/topbar; `background` surface reads light in print-like contexts                 |

Every flow lands on a themed, tokenized surface; no flow has its own color
vocabulary.

## Verification

- `npm run typecheck && npm run lint && npm run test && npm run build` green;
  files new to the repo prettier-clean.
- Contract tests pin the role matrix, route floors, and quick-action tiles
  (`web-next/lib/__tests__/permissions.test.ts`).
- Historical per-persona browser assertion matrix (curl harness) in light + dark, with
  screenshots for gated surfaces — 33 rows across 5 personas (owner, analyst,
  medical, player, realowner), 0 failed / 0 blocked; the page cache is
  cleared per run so rows verify the current render.
- **Resize pass (round 11)**: 8 surfaces × {375, 768} × {light, dark} —
  0 page overflow, 0 console errors; see Typography.
- **Interaction states (round 11)**: header/CTA hover sampled from rendered
  pixels — `rgb(26,115,201)` light and `rgb(74,148,224)` dark (both
  `--primary-hover`), sidebar hover and keyboard focus ring captured.
- **Still open**: real-persona Auth0 records for the coach and player test
  accounts (synthetic subs cover every matrix row until then).

The public site uses an editorial content measure, a generated illustrative football frame in a clearly labeled report preview, and neutral action buttons. Workspace navigation and settings use restrained, bordered surfaces. Settings occupies its own route within the workspace.

The role-aware workspace sidebar uses a radial CoachXYZ motion mark, a neutral primary analysis action, grouped navigation, a compact account footer, persistent collapse and an off-canvas mobile drawer. Reduced-motion preferences apply to brand and navigation transitions.

## Transactional email

Invitation, report, attendance and authentication code messages follow the same neutral CoachXYZ surfaces and spacing. Email markup uses inline styling, semantic tables where appropriate, a clear action, and a plain-text alternative. The email palette uses the app's blue interactive accent and neutral foreground and card colors. Verification and password-reset codes appear in a high-contrast monospace block. Recipient details are escaped at the HTML template boundary.
