# Sports data and newsroom

Current status (29 December 2026). See the [owner decision record](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/DECISION_RECORD_2026-12-02.md) and [release evidence](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md).

## Newsroom

`web-next/lib/news.ts` maintains the publisher registry, permission status, attribution, allowed content types, parsing and per-source kill switch. `web-next/app/dashboard/news/page.tsx` presents the headlines and links to the publisher. It displays publisher images when the source supplies an image URL and reuse permission covers it.

| Source | Current standing |
| --- | --- |
| ESPN | Headline/link display with unmodified publisher text and attribution. The registry includes six approved sport feeds. Four probed live feeds returned 77 articles and zero media entries. |
| BBC Sport | Pending permission review. |
| Sky Sports and The Guardian | Prohibited by the current registry. |

Configure `NEWS_LICENSED_IMAGE_SOURCES` only for approved feed IDs with separate image reuse permission, and `NEWS_IMAGE_ORIGINS` with exact permitted HTTPS image origins. `NEWS_ENABLED_SOURCES` controls approved feed availability. An image must come from the publisher feed and be authorized for display. The parser and CSP tests cover the opt-in and origin restrictions. Use text-only cards when an image is unavailable.

Before enabling a new source, record written commercial display rights, attribution, usage terms, allowed summaries/images, caching and retention. Keep a per-source disable control. Evaluate provider costs and licensing before expanding.

## Public match and player statistics

There is no selected external live statistics provider or automatic post-game linkage. Preserve provider provenance, attribution, observation time, freshness and event/player identity if one is added. The owner requested quality review before committing to a provider. Candidates from the December assessment include Sportradar for broad licensed coverage, SportsDataIO and Sportmonks for specific commercial coverage, Cricsheet for historical cricket, and BALLDONTLIE for prototyping. Verify scope, price and data quality with the provider before a selection.

A future match link should be manual and read-only initially, with source and timestamp shown. External match context must remain separate from analysis measurements and experimental scores.

## Movement visualization

The engine produces a camera-relative `movement_map` from sampled hip/foot occupancy in a 24×14 grid. The summary includes sample coverage, interval and camera view state. The UI withholds unavailable or panning/unsupported maps and hides the card for older results. Sport-specific focus views can use pose landmarks. These visualizations are image-plane observations. Court coordinates, equipment tracking, shot charts, calibrated speed and distance require separately validated computer vision and calibration.
