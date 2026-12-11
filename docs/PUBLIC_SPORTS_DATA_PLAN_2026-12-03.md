# Public Sports Data, Heatmaps, News, and Post-Game Analysis

**Status:** news restriction implemented; frame-space heatmap Phase 1 implemented (dirty worktree, release-gated); stats-provider choice pending budget/quality review; post-game linkage not implemented  
**Date:** 2026-12-03 (revised after quality review)  
**Scope:** latest match news, public player/match data, heatmaps, and post-game analysis for CoachXYZ  
**Related:** `docs/DECISION_RECORD_2026-12-02.md`, `docs/V2_COACH.md`, `docs/RESEARCH_ALIGNMENT.md`, `docs/runbooks/release-gate-v2.md`

> This document is a product/engineering assessment, not legal advice. Provider terms,
> prices, coverage, and licences change. Every source below must be re-checked by the
> designated Product/Security Owner (and counsel where needed) before production use.

---

## 1. Executive summary

The request combines four different capabilities that have very different risk and
feasibility:

| Capability | What it needs | Current state | Recommended first step |
|---|---|---|---|
| **Latest sports news** | Licensed headlines/summaries/images or publisher permission | Newsroom now licence-gated: ESPN text-only; BBC pending; Guardian/Sky prohibited | Keep ESPN text-only until a licensed news feed or publisher permission is obtained. |
| **Public player/match data** | A provider with commercial rights, caching, attribution, and a stable schema | Existing `seasons`/`matches` are org-entered only | Choose a **quality tier** (official-league vs commercial aggregator) before building; then one sport/provider behind a flag. |
| **Heatmaps** | Per-frame athlete/ball positions + court/pitch calibration | `track.json` has per-frame pose in **image coordinates**; no ball tracking, no homography | Ship an honest **frame-space activity map** first; real shot charts need a separate CV project. |
| **Post-game analysis** | A verified match link + box score + the coach’s clip analysis | No link between analyses and external matches | **Manual match link** + read-only external context card, then AI report sections. |

Three findings drive the plan:

1. **The original newsroom was a release risk; it is now restricted.** The Guardian feed
   is personal/non-commercial, Sky limits site material to personal non-commercial use,
   and the BBC needs permission for business use. ESPN's RSS terms do allow website
   display, but only unmodified feed content with ESPN attribution, a link back, and no
   advertising. The registry now fetches ESPN headlines only, with no summaries, images,
   or truncation.
2. **Data quality varies more than price suggests.** Sportradar has official NBA/MLB/NHL
   and ICC/ECB/CPL cricket data; Genius Sports has exclusive official NFL/NCAA and
   Premier League data; Stats Perform/Opta collects its own data across 3,900
   competitions. SportsDataIO and Sportmonks are commercial providers with SLAs and
   human verification but are not the official league source. BALLDONTLIE is explicitly
   an aggregator with a best-effort accuracy disclaimer and no cricket. Cricsheet is
   high-quality historical ball-by-ball data but not an official live record.
3. **A heatmap from the current pipeline would be a camera-frame map, not a court map.**
   The engine explicitly lists “Shot chart / court location” as unavailable because the
   camera is not mapped to court coordinates. Presenting frame-space activity as a shot
   chart or court-coverage map would violate the product’s evidence-honesty rules.

**Recommendation:** approve a narrow, honest MVP:

- **News:** **implemented** — a licence registry gates every feed. ESPN is approved
  text-only with attribution/link-back; BBC is pending; Guardian and Sky are prohibited.
  A per-source kill switch (`NEWS_ENABLED_SOURCES`) can disable any feed immediately.
- **Public data:** choose a quality tier before coding:
  - **Official-league quality:** Sportradar for NBA/MLB/NHL and ICC/ECB/CPL cricket
    (enterprise quote), or Genius Sports for official NFL/NCAA/Premier League.
  - **Commercial mid-market:** SportsDataIO for five sports (no cricket) plus
    Sportmonks/Cricsheet for cricket. This is the best quality/commercial balance for
    CoachXYZ if a five-figure annual data contract is not justified.
  - **Prototype only:** BALLDONTLIE. Cheap and broad, but explicitly not official and
    accuracy is not guaranteed; never present it as authoritative.
- **Heatmap:** Phase 1 = “Frame-space activity” from the existing track artifact, with a
  static-camera check and explicit “not court position” labelling. Phase 2 = calibrated
  court/pitch maps only after ball tracking + homography work.
- **Post-game:** coach manually links an analysis to a match; show a read-only
  “External match context” card with source, timestamp, and attribution; never merge
  external stats into measured form scores.

---

## 2. What already exists

### 2.1 Newsroom

`web-next/lib/news.ts` and `web-next/app/dashboard/news/page.tsx` still aggregate public
RSS feeds, but every feed now has an explicit licence record and only approved feeds are
fetched. The parser is dependency-free, deduplicates stories, sorts by date, and generates
a deterministic “Coach’s angle” from the headline only. The UI labels that angle as
headline-derived, links out to the publisher, and shows the required attribution.

Implemented restrictions (2026-12-03):

- `NEWS_SOURCES` records all reviewed feeds with `licenseStatus`, terms URL, licence note,
  attribution, and whether summaries/images are allowed.
- `NEWS_FEEDS` contains only approved feeds. ESPN is approved text-only; BBC is pending;
  Guardian and Sky are prohibited.
- `parseFeed` drops summaries and images unless the licence explicitly allows them. ESPN
  headlines are displayed unmodified with “Provided by ESPN” and a link back; no
  advertising is placed inside feed content.
- `NEWS_ENABLED_SOURCES` is a per-source kill switch. It can disable an approved feed but
  can never enable a pending/prohibited one.
- The page shows an honest paused/review state when no cleared source exists for a tab
  (cricket and tennis currently have none).
- Tests cover the registry, kill switch, attribution, and the summary/image restrictions.

### 2.2 Org matches and seasons

`server/src/routes/org/compete.ts` already exposes org-scoped seasons and matches:
`team_id`, `season_id`, `opponent`, `match_on`, `location`, `result`. These are manually
entered, have no external provider ID, no scoreline fields, no source attribution, and no
link to an analysis.

This is the right anchor for post-game context, but it needs additive columns/tables rather
than a parallel match model.

### 2.3 Analysis result and tracking

The engine produces:

- `summary_json` (schema v5) consumed by `web-next/lib/analysisSummary.ts`;
- `result.json` with measured/counted/observed stats, events, quality, failures, and
  provenance;
- `track.json` (published as the `overlay` artifact) with per-frame normalized landmark
  coordinates and image dimensions.

`engine/core/performance.py` explicitly marks these as unavailable:

- basketball: “Shot chart / court location — the camera view is not mapped to court
  coordinates”;
- football: xG/xA need shot location, keeper position, and a trained shot model;
- cricket: runs/strike rate/economy need ball-by-ball scoring;
- tennis: court coverage distance needs court calibration;
- baseball/hockey: ball/puck tracking and calibration.

The engine’s evidence model (`docs/RESEARCH_ALIGNMENT.md`) separates measured, counted,
and observed data. Any external match data must be a fourth, clearly labelled category —
not silently folded into measured stats.

---

## 3. Source evaluation

### 3.1 Stats and scores — quality first

Quality here means **provenance**, not just a clean JSON schema. The tiers below separate
official league data, independently collected data, commercial aggregators, and open data.

| Tier | Source | Provenance / quality evidence | Coverage | Commercial terms / cost | Main risk |
|---|---|---|---|---|---|
| **Official** | **Sportradar** | Official NBA, MLB, and NHL data provider; Cricket v2 is official for ICC, ECB and CPL; venue statisticians plus in-house QA; 80+ sports, 500+ leagues; 24/7 support; player tracking and shot zones | All six CoachXYZ sports incl. cricket | B2B enterprise quote; 30-day trial; display/caching rights must be contracted | Cost and sales cycle; confirm cricket competition depth and coaching-SaaS display rights |
| **Official** | **Genius Sports** | Exclusive official NFL and NCAA data; official Premier League and 400+ leagues; venue collection, not scraped; low-latency Next Gen Stats | NFL, NCAA, Premier League, 400+ leagues; not a six-sport generalist | Enterprise/betting-oriented quote | Built for betting/trading; overkill and likely too expensive for post-game context |
| **Official / own collection** | **Stats Perform (Opta)** | 3,900 competitions, 20+ sports, 7.2 PB proprietary data, 30 years, expert analysts + computer vision; 100+ global partnerships | Football, cricket, basketball, tennis and more | Enterprise quote | Cost; consumer-facing API access may be limited; confirm rights for CoachXYZ use |
| **Commercial** | **SportsDataIO** | 13 league APIs + 40-sport Global API; 10+ years historical; SLAs and 24/7 support; used by FanDuel, Fanatics, Microsoft; not the official league feed | NFL, NBA, MLB, NHL, soccer, tennis, golf, MMA, NASCAR; **no cricket** | Quote-based; public review median ~$16.5k/yr; news/images add-on | Cost; licence must explicitly cover display, caching, and derived analytics; confirm cricket gap |
| **Commercial** | **Sportmonks** | Own scout network plus specialist partners; human reconciliation; 99.99% uptime; 2,000 calls/hour; 10 years; not official | Football 2,200+ leagues; cricket 140+ leagues; F1 | €29/€75/€125+ per month, no contract; 14-day trial | Not official; images/logos need separate rights; football/cricket only |
| **Aggregator** | **BALLDONTLIE** | Aggregates third-party sources; NBA 1946–present; real-time box scores; **explicitly not official** and accuracy is “best effort,” not guaranteed | 42 APIs / 20+ leagues incl. NBA, MLB, NHL, NFL, EPL, ATP/WTA; **no cricket** | Free–$299.99/mo; commercial use allowed; no attribution required | Accuracy, completeness, and corrections are not guaranteed; third-party rights not cleared; unsuitable as the authoritative source |
| **Open data** | **Cricsheet** | 23,193 matches of ball-by-ball data; automated score/balls-faced validation; ODC-By 1.0 (JSON/YAML/CSV) or CC BY 4.0 (XML); commercial use with attribution | Tests, ODIs, T20Is, IPL/BBL/PSL and more; Afghanistan matches withheld | Free | Historical/post-match only; not the official record; no live feed; no shot directions or pitch maps |
| **Aggregator** | **API-Sports / API-Football** | Per-sport APIs; broad football coverage; commercial paid plans | Football plus basketball, baseball, hockey, rugby, volleyball | $0–$36/mo | Football-first; competition/broadcast rights may need separate clearance |
| **Community** | **TheSportsDB** | Crowd-sourced database; free non-commercial, paid commercial | Broad incl. cricket | $9–$20/mo | Accuracy and coverage vary; not suitable for accuracy-critical claims |

**Quality verdict:**

- **If the product must claim official-league provenance:** Sportradar is the strongest
  single fit because it has official NBA/MLB/NHL and official ICC/ECB/CPL cricket, plus
  broad football/tennis coverage. Genius Sports is stronger for NFL/NCAA/Premier League
  but is betting-oriented and not a six-sport generalist. Both are enterprise contracts.
- **Best quality/commercial balance for CoachXYZ:** **SportsDataIO** for basketball,
  baseball, hockey, football/soccer and tennis, plus **Sportmonks Cricket** (live) or
  **Cricsheet** (free historical) for cricket. SportsDataIO is not the official league
  feed, but it has SLA-backed operations, long history, and a commercial licence that can
  cover display/caching/derived analytics. This avoids a five-figure enterprise contract
  while staying well above aggregator quality.
- **Prototype/pilot only:** BALLDONTLIE. Its price and breadth are attractive, but its own
  terms say it is not official, may be erroneous or stale, and does not guarantee
  accuracy. Use it to validate UX, never as the authoritative post-game record.
- **Do not use TheSportsDB** for stats that appear next to measured coaching claims.

**Quality validation before signing (mandatory):**

- Sample at least 50 finished matches per sport, including finals/OT and at least one
  correction or postponement. Compare final score, status, and the player stat line the UI
  will show against the official league box score.
- Track for two weeks: score errors, stat-line discrepancies, missing fixtures, duplicate
  IDs, stale `source_updated_at`, and post-final corrections.
- Acceptance target: zero unresolved wrong winners/scores; <1% stat-line discrepancies
  that change a displayed value; every correction received within the provider’s stated
  SLA. Reject or downgrade the provider if it misses.
- Store `provider`, `external_id`, `fetched_at`, `source_updated_at`, and a payload hash so
  a corrected result is detectable and auditable. Show “corrected” rather than silently
  replacing a displayed stat.

**Cricket options:**

1. **Cricsheet only** — free, high-quality historical scorecards; best for “last match”
   context and player form; no live data or news.
2. **Sportmonks Cricket** — live ball-by-ball and scorecards from €29–€125/mo; 140+
   leagues; not official but operationally credible and cheap.
3. **Sportradar Cricket** — official ICC/ECB/CPL data, ball tracking, fielding data; best
   quality, enterprise price.
4. **CricketData.org** — cheap live scores, but weaker contract/coverage signals; use only
   after direct terms review.

### 3.2 News

**Implemented:** the Newsroom is now restricted under option A. The original feed set was
not a lawful commercial news strategy as shipped. Specific findings and outcomes:

- **The Guardian:** its RSS help page says feeds are for “personal, non-commercial
  purposes.” **Prohibited** — removed from the fetched set.
- **BBC:** BBC Sport encourages RSS embedding, but the BBC’s digital terms say business
  use of RSS/metadata needs permission. **Pending** — no BBC feed is fetched until
  permission is recorded.
- **ESPN:** its RSS terms permit displaying only what the feed provides, require an
  unmodified headline/summary/URL, require ESPN attribution and a link back, and prohibit
  incorporating advertising into ESPN RSS content. **Approved text-only** — headlines and
  links only; summaries and images are dropped; attribution is “Provided by ESPN”; no
  advertising is placed in feed content.
- **Sky Sports:** Sky’s site terms limit material to personal, non-commercial home use and
  prohibit automated extraction. **Prohibited** — removed from the fetched set.
- **Images:** feed images are often third-party (Getty/AP/club) and are not licensed by
  the feed itself. **No images are rendered** unless a future feed has explicit image
  rights (`canShowImages`).
- **Summaries:** **No summaries are shown** for ESPN because truncating or stripping the
  feed summary would modify it. The parser only keeps summaries when a licence explicitly
  allows text display (`canShowSummary`).
- **“Coach’s angle”:** original text derived from the headline only; the UI labels it as
  such and does not imply the model read the article.

**Options:**

| Option | Description | Assessment |
|---|---|---|
| **A. Restrict current newsroom** | Text-only headlines/links from sources with explicit permission; remove rejected sources; no images; no summary edits; feature-flag per source | **Implemented** — ESPN text-only; BBC pending; Guardian/Sky prohibited |
| **B. Obtain publisher permissions** | Contact BBC/ESPN/Sky/Guardian syndication; document terms per source | Correct long-term; could restore cricket/tennis coverage |
| **C. Licensed news API** | SportsDataIO News & Images, Sportmonks news, or a news API with commercial rights | Cleanest if the licence covers display and images; adds cost/vendor dependency |
| **D. Keep as-is** | Original RSS mix | **Rejected** — non-commercial and content-modification conflicts |

**Next step:** pursue B or C to restore cricket/tennis and richer summaries. Every new
source must add a registry entry with reviewed terms, attribution, and summary/image
permissions. `NEWS_ENABLED_SOURCES` disables a source immediately if a publisher objects.

### 3.3 Heatmap / tracking data

There is no public database that provides a heatmap of the athlete in the user’s uploaded
clip. Public providers supply professional match box scores and, in some products, shot
charts for their own tracked competitions — not for a coach’s phone video.

The engine’s current `track.json` gives normalized image-space landmarks per frame. That
supports:

- a **frame-space occupancy map** (“where the athlete appeared in the camera frame”);
- event-time distribution (“when actions occurred”);
- pose/technique trends over time.

It does **not** support:

- court/pitch coordinates;
- shot charts;
- distance covered;
- sprint speed;
- court coverage;
- “heat map” in the broadcast-analytics sense.

Those require, at minimum:

1. camera calibration / homography (manual court corners or a court-keypoint model);
2. ball or puck tracking;
3. a static or compensated camera;
4. validation against a known coordinate system.

That is a separate computer-vision workstream, not a UI addition.

**Recommended Phase 1:** add an honest “Frame-space activity” card computed from
`track.json`:

- 16×9 or 24×14 occupancy grid of the athlete’s hip/foot midpoint;
- coverage/sample count and time range;
- a camera-motion indicator (static / panning / unknown). Phase 1 estimates
  whole-frame translation only; zoom is reported as unknown rather than guessed;
- label: “Where the athlete appeared in the camera frame — not court position. Best used
  on a static wide-angle clip.”;
- if camera motion is high, show “Not available for this clip” rather than a misleading
  map.

**Phase 2 (separate project):** calibrated shot/court maps with user-assisted court
corners, ball tracking, and a validation set. Do not promise this in the current release.

---

## 4. Recommended product design

### 4.1 Data model (additive, org-scoped)

Do **not** replace the existing `matches` table. Add external linkage and snapshots.

```sql
-- One org match can link to one external fixture per provider.
alter table matches add column provider text;              -- e.g. 'balldontlie'
alter table matches add column external_id text;           -- provider fixture/game id
alter table matches add column external_url text;
alter table matches add column external_status text;       -- scheduled/live/final/postponed
alter table matches add column home_team text;
alter table matches add column away_team text;
alter table matches add column home_score integer;
alter table matches add column away_score integer;
alter table matches add column external_updated_at timestamptz;
alter table matches add column attribution text;

create unique index matches_external_unique
  on matches (auth0_id, provider, external_id)
  where provider is not null and external_id is not null;

-- Normalized player stat line for a linked match.
create table match_player_stats (
  id uuid primary key default gen_random_uuid(),
  auth0_id text not null,
  match_id uuid not null references matches(id) on delete cascade,
  provider text not null,
  external_player_id text not null,
  player_name text not null,
  team_external_id text,
  stats jsonb not null,              -- provider-normalized whitelist, not raw payload
  source_updated_at timestamptz,
  fetched_at timestamptz not null default now(),
  unique (match_id, provider, external_player_id)
);

-- Source registry / kill switch / licence metadata.
create table sports_data_sources (
  id text primary key,               -- 'balldontlie', 'cricsheet', ...
  display_name text not null,
  homepage text not null,
  terms_url text not null,
  license_summary text not null,
  attribution_text text not null,
  commercial_use_approved boolean not null default false,
  approved_by text,
  approved_at timestamptz,
  enabled boolean not null default false
);
```

Notes:

- Keep raw provider payloads out of Postgres unless the licence requires/permits it. Store
  only the normalized fields the UI needs, plus a `payload_hash` for change detection.
- Every row must carry `provider`, `fetched_at`, and attribution; the UI must never show
  external data without them.
- Do not import youth/minor athlete data without an org-level opt-in and a privacy review.
- Add audit events for link/unlink/refresh, not for every read.

### 4.2 Provider adapter

Server-only module, e.g. `server/src/lib/sportsData/`:

```ts
export type ExternalMatch = {
  provider: string
  externalId: string
  sport: Sport
  startsAt: string | null
  status: 'scheduled' | 'live' | 'final' | 'postponed' | 'unknown'
  homeTeam: string
  awayTeam: string
  homeScore: number | null
  awayScore: number | null
  venue: string | null
  attribution: string
  sourceUpdatedAt: string | null
}

export interface SportsDataProvider {
  id: string
  supports(sport: Sport): boolean
  searchMatches(query: { sport: Sport; date: string; team?: string }): Promise<ExternalMatch[]>
  getMatch(externalId: string): Promise<ExternalMatch | null>
  getPlayerStats?(externalId: string): Promise<NormalizedPlayerStat[]>
}
```

Rules:

- Credentials only in server env; never expose provider keys to the browser.
- Cache in Postgres with a per-provider TTL (fixtures: 15 min; final box scores: 24 h;
  live: 30–60 s only if the licence allows).
- On provider failure, return the last snapshot with `stale: true` and `fetched_at`; do not
  fail the analysis page.
- Normalize only a whitelist of fields. Do not pass through provider JSON to the client.
- Feature flag per provider and per sport; kill switch must hide the UI, not just stop
  fetching.
- Attribution text comes from the source registry, not hard-coded strings.

### 4.3 Post-game analysis UX

On an analysis detail page, add a **Match context** card:

- “Link this analysis to a match” (coach action; `team.manage` or an explicit
  `analysis.manage` decision).
- Search by date/team/opponent; show provider, competition, status, and source timestamp.
- Once linked: final score, team stats, selected player stat line, and a link to the
  provider/publisher.
- Label: **“External match data · BALLDONTLIE · updated 12 min ago. Not measured from this
  video and not included in the form score.”**
- If the provider has no data: “No external match data available for this fixture.”

Post-game report:

- Add a separate “Match context” section to the generated report, sourced only from the
  external snapshot.
- The AI prompt receives external facts in a distinct block with provider and timestamp;
  the system prompt must forbid mixing them into measured technique claims.
- If the snapshot is stale or missing, omit the section rather than guess.

Do **not** auto-link analyses by date/team heuristics. False links are worse than no link.

### 4.4 Heatmap UX

Phase 1 card:

- Title: “Frame-space activity”.
- Subtitle: “Where the athlete appeared in the camera frame — not court position.”
- Render a simple grid/heat overlay with a legend and sample count.
- Show camera-motion status. If moving camera: “Not available for this clip. Use a static
  wide-angle clip for a frame-space map.”
- No shot chart, no distance, no speed, no court labels.
- Additive summary field, e.g. `movement_map: { grid: number[][], cols, rows, coverage,
  samples, camera_motion, scope: 'image_frame' }`, with contract tests and a web read-model
  fallback.

Phase 2 (not in this release):

- Manual court-corner calibration UI.
- Homography to court coordinates.
- Ball/puck tracking.
- Validated shot charts and coverage distance.

---

## 5. Licensing, privacy, and operations checklist

Before enabling any provider:

- [ ] Signed contract or terms record with commercial display/caching/derivative rights.
- [ ] Attribution wording and placement approved.
- [ ] Trademark/logo use approved (or no logos).
- [ ] News/image rights separately cleared; do not assume stats licence covers news.
- [ ] Retention: how long snapshots and derived stats may be stored.
- [ ] Deletion/kill-switch procedure for provider or publisher request.
- [ ] Privacy review for athlete data, especially minors; org opt-in and purpose limitation.
- [ ] Security review of credentials, egress, rate limits, and error logging (no keys in
  logs).
- [ ] Staging smoke: provider unavailable, stale snapshot, malformed payload, rate limit,
  and no-data cases.
- [ ] User-facing copy: source, timestamp, “external data,” and “not measured from this
  video.”

Operational alerts:

- provider error rate / 401 / 429;
- stale snapshot age above threshold;
- licence expiry / kill switch triggered;
- news source failure or publisher takedown request.

---

## 6. Phased plan

### Phase 0 — stop the bleeding (news)

- [x] Remove The Guardian feed.
- [x] Disable feed images by default; keep an explicit `canShowImages` path for future
  licensed feeds.
- [x] Stop truncating/modifying publisher summaries; drop summaries unless the licence
  explicitly allows them.
- [x] Add per-source `licenseStatus`, terms URL, attribution, summary/image permissions,
  and `NEWS_ENABLED_SOURCES` kill switch; document each source.
- [x] Add a “Newsroom” section to the privacy/terms pages.
- [x] Decide: restrict to permitted sources (option A).

**Tests:** registry contract; no Guardian/Sky/BBC URL in the enabled set; summaries/images
absent unless licensed; attribution present; kill switch disables a source and cannot
enable a rejected one. (`web-next/lib/__tests__/news.test.ts`, 17 passing.)
**Audit/docs:** update `docs/runbooks/release-gate-v2.md` with the licensing gate.

### Phase 1 — provider foundation + one sport

- [ ] Choose the quality tier: Sportradar (official, enterprise) vs SportsDataIO +
  cricket source (commercial mid-market) vs BALLDONTLIE (prototype only).
- [ ] Contract/terms review for the chosen provider, including display, caching,
  derivative analytics, attribution, and retention.
- [ ] Add `sports_data_sources`, external match columns, `match_player_stats`.
- [ ] Implement the adapter + cache + feature flag for **basketball** only.
- [ ] Add manual match linking on the analysis detail page.
- [ ] Add the external context card with source/timestamp/attribution.
- [ ] Add tests for stale/missing/error/rate-limit paths.

**Why basketball first:** the product already has basketball packs, NBA box scores are
deep in every candidate provider, and the post-game story (“player scored X, team
won/lost”) is easy to verify.

### Phase 2 — cricket + football + other sports

- [ ] Cricsheet importer for cricket scorecards (ODC-By attribution).
- [ ] Chosen-provider adapters for baseball, hockey, football/soccer, tennis.
- [ ] Sport comparison / form trends from external snapshots (clearly labelled).
- [ ] Post-game report section and AI grounding with source isolation.

### Phase 3 — heatmap Phase 1

- [x] Engine computes `movement_map` from the tracked pose (24×14 hip/foot-midpoint occupancy).
- [x] Camera-motion indicator; withhold the map when the camera is classified as panning.
  Translation-only (static / panning / unknown); zoom is not detected in Phase 1.
- [x] Additive summary contract (`movement_map`, schema v5) + web read model + UI card.
- [x] Tests: synthetic track grid, coverage, camera-motion gate, empty/legacy payload,
  malformed contract, web parser and card states.
- [x] Docs: “what this map is and is not” in this memo and the card copy.

Implementation note: the map is occupancy of the tracked athlete’s hip/foot midpoint in
normalized image coordinates. It is **camera-relative** and is not court position,
distance covered, speed, or a shot chart. Old summaries without the field render no card.

Sport-specific focus view (additive, same camera-frame limits): basketball/baseball/
cricket/hockey/tennis use the more visible wrist landmark (“Wrist path (release/swing/
bat swing/shot/stroke)”); football uses the more visible ankle (“Ankle path (kick)”).
These are pose landmarks, not racket/bat/club/ball tracking, and the card says so.

### Phase 4 — heatmap Phase 2 (separate R&D)

- [ ] Court/pitch corner calibration UI.
- [ ] Homography + validation set.
- [ ] Ball/puck tracking.
- [ ] Shot charts / coverage distance only after validation.

---

## 7. Decisions

| ID | Decision | Status / recommendation | Alternatives |
|---|---|---|---|
| **D1** | News handling before release | **Implemented:** restrict to permitted, text-only sources; ESPN only; BBC pending; Guardian/Sky prohibited; no images or summary edits | Keep as-is; obtain publisher permissions; disable Newsroom |
| **D2** | Primary stats provider | **Pending budget decision:** Sportradar for official six-sport provenance; SportsDataIO + Sportmonks/Cricsheet for best quality/commercial balance; BALLDONTLIE only as a prototype | API-Sports; one-sport pilot; defer |
| **D3** | Cricket source | **Cricsheet** for free historical scorecards; **Sportmonks** for paid live; **Sportradar** if official ICC/ECB/CPL provenance is required | CricketData.org; no cricket in MVP |
| **D4** | Heatmap scope | **Approved:** frame-space activity map first; no shot chart or court-distance claims | Wait for calibrated court maps; omit heatmap |
| **D5** | Post-game linkage | **Approved:** manual coach link + read-only external context card | Auto-match; no external data |
| **D6** | First sport | **Basketball** | Football; cricket; all sports at once |
| **D7** | Data retention | **Normalized snapshots only; no raw payloads; provider-specific TTL; document deletion** | Store raw payloads; no caching |

---

## 8. Source notes (checked 2026-12-03)

- BALLDONTLIE terms: https://www.balldontlie.io/terms (updated 2026-10-20; commercial use,
  caching, derivatives; third-party rights disclaimer in §11).
- BALLDONTLIE product/coverage: https://www.balldontlie.io/ (20+ leagues; NBA/MLB/NHL/EPL/
  ATP/WTA etc.; no cricket).
- Sportradar coverage: https://developer.sportradar.com/getting-started/docs/coverage-information
  (80+ sports, 500+ leagues; B2B only; NBA/MLB/NHL official; tracking and shot zones).
- Sportradar NBA: https://developer.sportradar.com/basketball/reference/nba-overview
  (official data provider; on-venue statisticians and in-house verification).
- Sportradar MLB marketplace: https://marketplace.sportradar.com/products/64076f13822569c8fbf1fd7c
  (exclusive MLB data partner; Statcast package).
- Sportradar NHL marketplace: https://marketplace.sportradar.com/products/64ef56469b750f4d54d28503
  (official in-venue data; shot zones and tracking).
- Sportradar cricket: https://developer.sportradar.com/cricket/reference/cricket-overview
  (official for ICC, ECB and CPL; ball-by-ball, ball tracking, fielding data).
- Genius Sports official data: https://www.geniussports.com/engage/official-sports-data-api/
  (official NFL and NCAA; 400+ leagues; venue collection, not scraped).
- Genius Sports NFL partnership:
  https://www.geniussports.com/newsroom/the-national-football-league-expands-and-extends-strategic-partnership-with-genius-sports-in-multi-year-deal/
  (exclusive official NFL data distributor through the 2029 season).
- Stats Perform/Opta: https://www.statsperform.com/products/opta-data (3,900 competitions,
  20+ sports, 7.2 PB, expert analysts + computer vision; enterprise licensing).
- SportsDataIO coverage: https://sportsdata.io/league-api (13 league APIs, 10+ years
  historical; no cricket) and https://sportsdata.io/files/SDio_Coverage.pdf (2026 matrix).
- SportsDataIO data rights: https://sportsdata.io/help/data-rights-and-licensing-questions
  (commercial licences cover display, caching, derived analytics; attribution required).
- SportsDataIO pricing: https://sportsdata.io/pricing (quote-based; free trial data is
  scrambled).
- Cricsheet licensing: https://cricsheet.org/licensing (ODC-By 1.0 for JSON/YAML/CSV;
  CC BY 4.0 for XML; commercial use with attribution).
- Cricsheet coverage/limits: https://cricsheet.org/matches (post-match, no shot directions).
- Cricsheet accuracy/validation: https://cricsheet.org/article/how-accurate-is-the-data
  (automated score and balls-faced checks; not the official record).
- Cricsheet licensing announcement:
  https://cricsheet.org/article/licensing-and-venues-registry (ODC-By from 2026-10-07).
- API-Football pricing: https://www.api-football.com/pricing/ (free 100 req/day; paid
  $16–$36/mo at time of check).
- API-Football terms: https://www.api-football.com/terms (no resale; competition rights may
  need separate clearance).
- Sportmonks cricket pricing: https://www.sportmonks.com/cricket-api/plans-pricing/
  (€29/€75/€129+ per month; 14-day trial; 2,000 calls/hour).
- Sportmonks integrity/provenance: https://www.sportmonks.com/integrity-support
  (own scouts + partners; human reconciliation; 99.99% uptime; not official league rights;
  image rights are the customer's responsibility).
- TheSportsDB terms: https://thesportsdb.com/docs_terms_of_use.php (free non-commercial;
  paid commercial; attribution; no resale).
- BBC RSS/business terms: https://www.bbc.co.uk/usingthebbc/terms-of-use (business use of
  RSS/metadata needs permission).
- BBC Sport RSS page: https://www.bbc.co.uk/sport/15890345 (attribution, no BBC logo).
- Guardian RSS help: https://www.theguardian.com/help/feeds (personal, non-commercial).
- ESPN RSS terms: https://www.espn.co.uk/espn/news/story/_/page/rssinfo (display only
  feed-provided content; unmodified headlines/summaries/URLs; link back; ESPN attribution;
  no advertising in feed content).
- Sky site terms: https://www.skysports.com/news/11316662/streaming-contributors-terms-and-conditions
  (personal, non-commercial home use; no automated extraction for third-party sites/apps).
- Guardian syndication: https://syndication.theguardian.com/ (licence request route).

---

## 9. Non-goals for this phase

- No invented shot charts, court heatmaps, distance covered, sprint speed, or “league
  percentile” claims from a single clip.
- No scraping of ESPN/NBA/league websites or undocumented endpoints.
- No auto-linking of analyses to matches by date/name heuristics.
- No public-data numbers mixed into measured form scores.
- No news images or article bodies without a content licence.
- No live betting/odds surface.
- No DB writes/backfills until the migration plan and staging checks are verified.
