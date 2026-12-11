# Academy launch verification

Use a staging workspace with its own Auth0 application, Postgres database, engine data directory and email destination. Run the following checks against the exact server, engine and web revisions intended for release. Use synthetic athletes or consented footage.

## Workspace and team access

| Workflow | Passing evidence |
| --- | --- |
| Owner setup | A new owner creates a workspace, adds a team and roster, and can switch between workspaces. |
| Staff invitation | A scoped coach accepts an invitation and can view and manage only the assigned team. |
| Player invitation | A linked player sees only their own analyses, attendance and reports. A second player cannot view or download the first player's video. |
| Attendance | A batch saves all rows. A forced failure midway saves none, and the same batch can be retried. |

## Video and data lifecycle

| Workflow | Passing evidence |
| --- | --- |
| Upload and review | Use a two-athlete portrait clip. Select one athlete, close the browser during processing and reopen the completed analysis. Jump to an unbuffered timestamp in Chromium and Safari and confirm a partial media response. |
| Reanalysis | Replace the original angle in the scan session. Re-run the completed analysis and verify that it uses the original video, athlete, and angle. Repeat after scan-session expiry. |
| Cancellation | Cancel before claim and during processing. Confirm that the analysis stays cancelled and produces no completion notification or playable result. Repeat with the engine temporarily unreachable. |
| Delete and retry | Delete an analysis while the engine is unavailable. Verify that its shared link immediately loses access and that the worker removes the rendered artifacts after recovery. Check source, cache, email and backup retention separately. |
| Engine restart | Restart the engine after a completed analysis and during a queued analysis. Confirm session and result recovery, then trigger expiry and check that historical summaries remain available without video. |
| Consent and measurement | Record clip provenance and permission. Compare the selected athlete, event timing, measured coverage and unknown outcomes with independent labels on representative footage. |

The engine uses `DATA_DIR` for SQLite metadata, local media and work files. The production Compose definition mounts `engine_data` at `/app/data`. For Render, the blueprint proposes a 20 GB disk at that path. Verify capacity, container write permissions and artifact recovery after a staging redeploy before syncing it to production. Record the configured `SESSION_TTL_S`, `RESULT_TTL_S` and `RETENTION_DAYS` separately. Cache maintenance runs every ten minutes and evicts analysis intermediates older than `CACHE_TTL_S` (seven days) or beyond `CACHE_MAX_MB` (1,024 MiB). Check disk usage separately for uploads, work files and rendered outputs. A source clip stays available while its scan session or an engine analysis references it. The engine deletes retired uploads after their last reference ends.

## Release checks

- Run the CI engine, server, web and Postgres jobs. The Postgres job runs organization route checks and a synthetic upload through the real server and engine. Record the exact tested revision.
- Check the server's private `/health/deep` endpoint with service credentials. Verify the schema, queue poll, engine workspace and pose model. Confirm model-based review through a staged clip, and verify object-store access separately when using S3.
- Verify Auth0 callbacks and Resend receipt in staging using disposable accounts and an approved inbox. Exercise report generation, attendance export and error recovery.
- Verify storage recovery, deletion and backup handling against the retention terms agreed with the institution.
- Confirm pricing, access and usage limits with the institution before onboarding paying customers.
- Record all three deploy revisions before opening access. On databases upgraded from the legacy `reports` table, verify that reports appear in `coach_reports` and preserve backups before rolling back to a build that still writes the old table.
