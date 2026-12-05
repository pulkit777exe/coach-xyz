# B4 hunk-level port list — my session (2026-12-03→04), critical review

Status: **not ported; no clean-worktree gate claimed.**
Companion to `docs/RELEASE_SPLIT_PLAN_2026-12-02.md` (slice order) and the
"Blocked" list in my last message. Goal: make my changes separable without
touching pre-existing dirty work.

## Critical findings (why auto-porting is unsafe)

1. **My changes are interleaved with pre-existing dirty edits in the same files.**
   `git diff` cannot tell my hunks from the user's. There is no saved snapshot of
   the tree *before* my session (my `/tmp` snapshots were wiped by a server restart;
   AGENTS warns `/tmp/opencode` is volatile).
2. **Some files I edit are untracked in HEAD.** These do not exist at the clean
   baseline (`/home/fedora/personal/coach-xyz-release-baseline`, HEAD `0aebd13`);
   porting my hunks requires first porting the pre-existing untracked file:
   - `engine/core/movement.py`, `engine/core/summary_contract.py` (untracked base;
     my sport-specific additions are on top of pre-existing Phase-1 heatmap work)
   - `web-next/components/analysis/MovementMap.tsx`, `web-next/lib/analysisSummary.ts`,
     `web-next/lib/news.ts`, `docs/runbooks/release-gate-v2.md`,
     `docs/PUBLIC_SPORTS_DATA_PLAN_2026-12-03.md`, `docs/DECISION_RECORD_2026-12-02.md`
3. **Dependency chain.** My sport-specific focus (`movement.focus`) depends on
   pre-existing Phase-1 `movement_map`, which depends on pre-existing
   `summary_contract` v5, `Track.camera_motion`, `pack.name/action_id`, etc.
   My `espn-cricket`/`espn-tennis` hunks depend on the pre-existing
   `NEWS_SOURCES` licence registry. Sport tabs depend on pre-existing sports.
4. **Prettier side effect.** `npm run format` reformatted 56 pre-existing dirty
   files + my edits (formatting-only, no semantic change), inflating diffs.
   Review `git diff` before committing; `git checkout` cannot restore
   uncommitted pre-existing formatting.

## My session changes (exact; additive unless noted)

### Engine
- `engine/core/movement.py` (untracked, incl. pre-existing Phase-1): `_FOCUS` map;
  `_dominant_landmark`; `_add_to_grid`; `_focus_map`; `build(..., sport, action_id)`;
  adds `movement_map.focus` + `sport` + `action_id`.
- `engine/core/result.py`: pass `sport=pack.name`, `action_id=pack.action_id`.
- `engine/core/summary_contract.py` (untracked incl. pre-existing): `focus` validation.
- tests `engine/tests/test_movement.py`, `test_summary_contract.py`, `test_pipeline.py`.
- docs `docs/PUBLIC_SPORTS_DATA_PLAN_2026-12-03.md`, `docs/runbooks/release-gate-v2.md`.

### Web
- `web-next/lib/analysisSummary.ts` (untracked incl. pre-existing): `AnalysisSummaryMovementFocus`;
  `readMovementGrid`; `focus`/`sport`/`actionId` parse.
- `web-next/components/analysis/MovementMap.tsx` (untracked incl. pre-existing):
  `HeatGrid`; `FocusMap`; two-panel layout; sport/action label.
- tests `MovementMap.test.tsx`, `analysisSummary.test.ts`, `a11y-name-sweep.test.tsx`.
- `web-next/lib/news.ts`: `+espn-cricket`, `+espn-tennis` (approved, headline+attrib+link only).
- `web-next/components/ChatPanel.tsx`: render-phase `prevJobId` reset (lint; pre-existing
  user feature `confirmClear`; no behaviour change).
- `web-next/components/ChatMessage.tsx`: `text-[11px]`→`text-label`.
- `web-next/components/player/PlayerSidebarNav.tsx`: registered in a11y sweep (test only).
- generated `docs/web-reachability.txt`, `docs/colour-census.txt`,
  `web-next/docs/colour-census.txt`, `.prettierignore`, `AGENTS.md` stamps,
  `docs/runbooks/coverage.md`, `docs/runbooks/release-gate-v2.md`.

### Scope boundary
No DB writes/backfills, no migration, no secrets, no audit-policy changes here.
A2/A5/news-licence pre-existing work is NOT mine but my slices sit atop it.

## Recommended clean split (human curation)

1. **Recreate baseline** (done): `/home/fedora/personal/coach-xyz-release-baseline`.
2. **Committed clean-HEAD slice first:** verify `npm run check`, `npm run build`,
   server `bun test`, engine `pytest`, prettier on a pristine clone (already green
   at `0aebd13`). This is the only release evidence available now.
3. **Port in order**, one branch per slice, run targeted checks per slice:
   a. my sport-specific movement slice (needs pre-existing Phase-1 movement slice first);
   b. my sport-specific news slice (needs pre-existing news-licence slice first);
   c. my drift reconciliation (PlayerSidebarNav reg, text-label, ChatPanel lint,
      reachability/census regen, AGENTS stamps) — re-run scripts on the clean tree
      rather than copying generated files;
   d. regenerate `docs/web-reachability.txt`, `docs/colour-census.txt`,
      `web-next/docs/colour-census.txt` **on the clean tree**; re-stamp AGENTS +
      `docs/runbooks/coverage.md`; never copy generated stamps.
4. **Then** run full clean gates on the ported branch + CI parity + staging DB + live smoke.

## Remaining blockers (nothing in my control resolves these)

- **B4:** pre-existing untracked source + interleaved dirty edits; no pre-session
  snapshot; generated stamps must be re-derived; human curation/commit required.
  Prettier reformatted user-owned dirty files — review before commit.
- **B1:** staging/Neon `DATABASE_URL` for DB smoke; documented+verified staging
  migration; no DB writes performed; cannot run here.
- **B3:** live smoke needs DB + Auth0 + Resend + engine/server services + secrets;
  not available. Node/npm CI parity needs the target CI environment.
- **A5 (org):** named Product/Security Owner; central security alerts; operations
  email; audit prune rollout decision; retention/backup/rollback approval;
  `AUDIT_PRUNE_ENABLED` stays default-off; redaction not backfilled.
- **Stats provider (org):** choice pending; obtain contracts/trial keys; run the
  50-finished-matches-per-sport pilot vs official box scores incl. cricket
  (Sportradar/Opta vs Sportmonks vs SportsDataIO + cricket add-on vs
  BALLDONTLIE prototype vs defer); licensing/attribution/freshness unresolved.
- **C2/C3 (product):** drill-card edit/assignment; reanalysis cost/tier controls +
  instrumentation; saved/ trend comparisons; legacy `video_key` backfill plan.
- **Heatmap Phase 2:** court homography / ball tracking — separate CV R&D.
- **No release-readiness claim**; current green is dirty-tree + clean-HEAD only.
