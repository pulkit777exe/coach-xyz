# Academy launch verification

Use a staging workspace with its own Managed Better Auth branch, Postgres database, engine data directory and email destination. Run the following checks against the exact server, engine and web revisions intended for release. Use synthetic athletes or consented footage.

## Workspace and team access

| Workflow | Passing evidence |
| --- | --- |
| Owner setup | A new owner creates a workspace, adds a team and roster, and can switch between workspaces. |
| Staff invitation | A scoped coach accepts an invitation and can view and manage only the assigned team. |
| Player invitation | A linked player sees only their own analyses, attendance and reports. A second player cannot view or download the first player's video. |
| Attendance | A batch saves all rows. A forced failure midway saves none, and the same batch can be retried. |

## Role workflow and training follow-up checks

Use an owner, a head coach and a junior coach assigned to Team A, a coach assigned to
Team B, and two linked players. Use separate browser sessions so account and workspace
selection cannot leak between test identities.

| Role / workflow | Passing evidence |
| --- | --- |
| Owner | Create a team, add roster athletes, invite both coach roles and players, switch workspaces, and view academy-wide results. |
| Head coach | Queue a roster-linked clip, review a finding, save a correction, assign a drill with instructions, target and due date, and review a submitted follow-up. |
| Junior coach | Queue a roster-linked analysis, mark attendance and create a report. Attempts to manage invitations, delete reports, edit schedules or approve findings are denied. |
| Player | Reopen a personal clip from Player Hub, seek to a finding, read the coach correction, review an objective, submit a completed newer practice clip, and revisit its detail. |
| Coach follow-up | Weekly coaching shows a submitted clip, athlete and objective. Open the linked source/follow-up comparison, verify evidence compatibility, and mark the objective complete. |
| Scope isolation | Team B staff and the second player cannot access Team A's private video, corrections, assignments, or follow-up submissions. |
| Football Match Center | Owner/head coach can link and unlink the synthetic demonstration to an authorized football match; junior coach can view linked data. Verify the two scale modes, reception sample size and calculated findings. Players cannot access the staff Match Center. |
| Appearance and navigation | Repeat owner, coach and player routes at desktop and mobile widths in light, dark and system appearance. Confirm persistence across reload, keyboard access, and clear loading/empty/error states. Test Managed Better Auth sign-in and invitations separately in the staging tenant. |

Use the public `/match-demo` for the invented event sample. External event integration requires
an authorized dataset and a documented provider contract. The camera-frame activity map has
its own evidence and camera-motion gates.

## Video and data lifecycle

| Workflow | Passing evidence |
| --- | --- |
| Upload and review | Use a two-athlete portrait clip. Select one athlete, close the browser during processing and reopen the completed analysis. Jump to an unbuffered timestamp in Chromium and Safari and confirm a partial media response. |
| Reanalysis | Replace the original angle in the scan session. Re-run the completed analysis and verify that it uses the original video, athlete, and angle. Repeat after scan-session expiry. |
| Cancellation | Cancel before claim and during processing. Confirm that the analysis stays cancelled and produces no completion notification or playable result. Repeat with the engine temporarily unreachable. |
| Delete and retry | Delete an analysis while the engine is unavailable. Verify that its shared link immediately loses access and that the worker removes the rendered artifacts after recovery. Check source, cache, email and backup retention separately. |
| Engine restart | Restart the engine after a completed analysis and during a queued analysis. Confirm session and result recovery, then trigger expiry and check that historical summaries remain available without video. |
| Consent and measurement | Record clip provenance and permission. Compare the selected athlete, event timing, measured coverage and unknown outcomes with independent labels on representative footage. |

The engine uses `DATA_DIR` for SQLite metadata, local media and work files. The production Compose definition mounts `engine_data` at `/app/data`, and the production Render blueprint (`render.yaml`) attaches a 20 GB disk there. The staging blueprint (`render.staging.yaml`) intentionally uses a free instance with no disk, so staging artifacts are ephemeral; restart/redeploy recovery can only be verified after upgrading the staging engine to a paid instance with a persistent disk mounted at `/app/data`. Verify capacity, container write permissions and artifact recovery after a staging redeploy before syncing it to production. Record the configured `SESSION_TTL_S`, `RESULT_TTL_S` and `RETENTION_DAYS` separately. Cache maintenance runs every ten minutes and evicts analysis intermediates older than `CACHE_TTL_S` (seven days) or beyond `CACHE_MAX_MB` (1,024 MiB). Check disk usage separately for uploads, work files and rendered outputs. A source clip stays available while its scan session or an engine analysis references it. The engine deletes retired uploads after their last reference ends.

## First academy measurement pilot — stationary-ball instep kick

Use the bounded football research protocol in [Research alignment](../RESEARCH_ALIGNMENT.md)
and the [football pack](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/engine/sports/football.json). The proposed pilot is a feasibility
check. Its three available criteria are partial, uncalibrated image-plane estimates: FB05 hip
angle, FB06 kicking-knee angle and FB07 trunk lean. Each requires a declared side view. These
estimates do not establish 3D joint angles, trajectories, ball contact, support-foot placement,
physical speed, or coaching effectiveness.

### Staging fixture and capture checklist

- [ ] Collect 30–50 consented clips from several distinct athletes and sessions. Include both
  kicking legs, variable clothing/lighting, and 10 challenging or negative clips (front view,
  undeclared view, cropped or occluded joints, moving camera, multiple athletes, and non-kick
  actions). Assign pseudonymous IDs and freeze a held-out split by athlete/session before testing.
- [ ] For the positive side-view capture, place a stationary camera approximately 90° to the
  kicking direction and on the kicking-leg side, with the full athlete and ball in frame from
  approach to recovery. Use good light, sufficient distance and stable focus. Prefer 60 fps
  (record actual resolution, frame rate, camera side and any movement). Avoid zooming and
  steep perspective. Declare the side view; record the kicking leg and the selected athlete.
- [ ] Enable fail-closed research camera mode with `ENGINE_RESEARCH_MODE=1` on the isolated
  engine, or `research: true` on direct engine research requests. Record the source video hash,
  declared angle, source timestamps/frames, application revisions, sport-pack version,
  pose/model versions, and prompt hash for every run. Confirm the manifest records research mode.
- [ ] Have two independent coaches or trained raters annotate the same clips before seeing
  engine outputs: athlete identity, stationary-ball action windows, independently observable
  contact interval, source-frame hip/knee/trunk landmarks and 2D angles, visibility, and
  unable-to-assess states. Use the same image-plane angle conventions and frames for the
  manual and engine values; record disagreements, adjudication and missing evidence.
  A contact frame is a reference annotation only. The runtime does not localize contact.
- [ ] Test pose-only degraded output and model-assisted review on the held-out set.
  Report them separately. Count candidate, confirmed, uncertain, and rejected events;
  keep estimated measurements and qualitative model observations identified by source.
  Repeat one identical input and record its observed variation.

### Proposed pilot acceptance gates

Agree the following working targets with the pilot coaches before collecting the held-out
labels. They are proposed product pilot criteria, not already validated thresholds.

| Check | Proposed pilot target |
| --- | --- |
| Athlete identity | No confirmed wrong-athlete result in the held-out set; ambiguous or lost tracks require review. |
| Timestamp retrieval | For confirmed action windows, at least 90% of matched events within 0.5 s of the independently annotated window. Report precision, recall, unmatched detections and timing error separately; aim for at least 80% precision and recall on eligible clips. |
| Measured angle error | For each of FB05–FB07, at least 10 eligible measurements, median absolute error ≤10° and 90th-percentile absolute error ≤20° against adjudicated image-plane measurements. Record rater disagreement and sample count alongside errors. |
| Measurement coverage | Report eligible and measured counts for each criterion separately; aim for at least 70% measurement coverage on eligible side-view clips. Report error alongside coverage to avoid rewarding excessive abstention. |
| Abstention | All deliberately invalid/undeclared-view or unobservable criteria must withhold the numeric measurement and expose an unavailable/invalid-view/occluded/low-confidence or equivalent review state. Candidate motion peaks must remain candidates when review is unavailable. |
| Provenance and honesty | All pilot reports show evidence source, available source frames/timestamps, review status and experimental scope. Missing data must remain missing in reports, exports, chat and comparisons. |

Record pass/fail, confidence intervals or the raw denominator for small samples, and examples of
both supported and unsupported results. The proposed ideal angle ranges and composite score are
experimental product heuristics; neither constitutes a research ground truth. If a gate fails,
retain the limitation in the coach-facing report, use **Not enough evidence** where applicable,
and defer claims about reliability to a subsequent pilot. Do not extend findings from this
bounded action to the other sports or unrelated football actions.

## Release checks

- Run the CI engine, server, web and Postgres jobs. The Postgres job runs organization route checks and a synthetic upload through the real server and engine. Record the exact tested revision.
- Check the server's private `/health/deep` endpoint with service credentials. Verify the schema, queue poll, engine workspace and pose model. Confirm model-based review through a staged clip, and verify object-store access separately when using S3.
- Verify managed-auth callbacks and Resend receipt in staging using disposable accounts and an approved inbox. Exercise report generation, attendance export and error recovery.
- Verify storage recovery, deletion and backup handling against the retention terms agreed with the institution.
- Confirm pricing, access and usage limits with the institution before onboarding paying customers.
- Record all three deploy revisions before opening access. On databases upgraded from the legacy `reports` table, verify that reports appear in `coach_reports` and preserve backups before rolling back to a build that still writes the old table.

## Current qualification (29 December 2026)

The exact staging commit passed all six hosted CI jobs, with PostgreSQL, synthetic engine providers, S3-compatible media and Chromium for six authenticated personas plus guest. Role journeys, linked student scope, cross-scope media denial, cancellation, playback and range requests passed. Managed Neon staging snapshot recovery also passed. See [verification evidence](https://github.com/pulkit777exe/coach-xyz/blob/codex/staging/docs/runbooks/hardening-verification.md) for counts and tested revision.

Run the hosted journeys above once the isolated Render services exist and valid staging Gemini and managed-auth configuration are configured. The approved free-tier staging plan remains blocked by Render quota. Confirm email delivery only with an approved test inbox. The consented-footage pilot and real provider review still require evidence.

| Provider | Required staging setup |
| --- | --- |
| PostgreSQL | Isolated staging clone and verified schema 6 migration ledger. |
| Render engine | Isolated free service with shared service token, valid Gemini key and temporary local media. Configure persistent/shared storage independently for durability tests. |
| Render API | Staging database connection, engine HTTPS URL, web origin and shared service token. |
| Vercel | `web-next` root, staging server origin before build, independent managed-auth branch URL and cookie secret, staging service token. |
| Managed Better Auth | Separate staging auth branch, verified email and trusted origin. Synthetic owner, both coach roles and linked players. |
| Resend | Verified sender and approved test recipient. |

Follow [deploy](deploy.md) and [release gates](release-gate-v2.md) for exact revision and approval requirements.
