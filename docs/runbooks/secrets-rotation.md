# Secret rotation runbook

Status: dual-secret rotation support added 2026-12-28 (Architecture V2 Phase
13). Applies to `SERVICE_TOKEN` (web↔server identity boundary, server↔engine
boundary, attribution token signing, engine webhook signing, and `/metrics`
auth). Other secrets (`AUTH0_CLIENT_SECRET`, `AUTH0_SECRET`, `DATABASE_URL`
password, `RESEND_API_KEY`, `GEMINI_API_KEY`, S3 keys, Sentry DSN) follow the
same generate → update all consumers → verify → revoke-old discipline through
their provider dashboards.

## Rotation support in code

- Server accepts `SERVICE_TOKEN` and optional `SERVICE_TOKEN_PREVIOUS` for
  inbound `x-service-token` checks (`serviceGuard.ts`) and for verifying
  `x-attribution` tokens (`attribution.ts`). New tokens are always minted and
  outbound calls always use the current `SERVICE_TOKEN`.
- Engine accepts `SERVICE_TOKEN` and optional `SERVICE_TOKEN_PREVIOUS` for
  inbound `x-service-token` (`engine/main.py`). Webhook signatures are made
  with the current `SERVICE_TOKEN`.
- Web has one `SERVICE_TOKEN`; it sends it in the identity proxy and data
  transport, and mints attribution tokens server-side with it.

## Zero-downtime `SERVICE_TOKEN` rotation

1. Generate the new secret (`openssl rand -hex 32`). Keep both values out of
   logs, tickets and commits.
2. **Prepare server and engine:** set `SERVICE_TOKEN=<new>` and
   `SERVICE_TOKEN_PREVIOUS=<old>` on server and engine, then deploy/restart
   both. They now accept old and new inbound tokens. Server's outbound engine
   calls and engine webhook signatures switch to `<new>`; both sides accept
   both secrets.
3. **Verify** before touching web:
   - `/health` and `/health/deep` still 200 (use whichever token is deployed).
   - A sampled org route through the still-old web works (web sends `<old>`,
     server accepts it via previous).
   - Attribution-token flows (scan/analyze/chat) still work; old tokens valid
     for up to 10 minutes are accepted.
4. **Rotate web:** set `SERVICE_TOKEN=<new>` on web and redeploy. Verify quick
   smoke: sign-in/session read, one org read, one analysis status poll.
5. **Retire the old secret:** after at least the attribution-token TTL
   (10 minutes) plus a safe deploy/rollback grace period (recommended ≥ 1
   hour and until no in-flight deploys use the old value), remove
   `SERVICE_TOKEN_PREVIOUS` from server and engine and deploy/restart.
6. Verify old tokens are rejected:
   `curl -H 'x-service-token: <old>' https://<server>/health/deep` must be
   403, and a fresh request with `<new>` returns 200. Record completion in the
   deploy/ops log (no secret values).

### Emergency rotation (secret exposed)

Do not wait for the grace period:

1. Generate new secret.
2. Set `SERVICE_TOKEN=<new>` on server and engine and deploy immediately
   (leave `SERVICE_TOKEN_PREVIOUS` unset or equal to nothing; exposure means
   old tokens must stop working now).
3. Set `SERVICE_TOKEN=<new>` on web and redeploy immediately. Expect brief
   403s for in-flight proxy/attribution calls; users retry.
4. Revoke/rotate any other credentials exposed alongside it (Auth0, DB,
   provider keys) and review audit logs for use of the old secret.

### Other secret classes

| Secret                                 | Rotation steps                                                                                                                                              | Notes                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `AUTH0_CLIENT_SECRET` / `AUTH0_SECRET` | Rotate in Auth0 (or generate new cookie secret), update Vercel env for web, redeploy. `AUTH0_SECRET` rotation invalidates existing web sessions (expected). | `AUTH0_CLIENT_SECRET` can be rotated in Auth0 with overlap where offered.             |
| `DATABASE_URL` password                | Create/rotate DB role password in Neon/Supabase, update server Render env, redeploy; verify `/health/deep`.                                                 | If using a pooled/proxy URL, rotate both direct and pooled credentials as applicable. |
| `RESEND_API_KEY`                       | Create new key in Resend, update server env, redeploy, revoke old key; send one test email.                                                                 | Missing key yields 501 `EMAIL_NOT_CONFIGURED` by design.                              |
| `GEMINI_API_KEY`                       | Create new restricted key in Google AI Studio, update engine env, redeploy, revoke old; run one analysis.                                                   | Engine falls back to measured coaching if key/quota unavailable.                      |
| S3/R2 keys                             | Create new access key, update engine env (`STORAGE_BACKEND=s3`), redeploy, revoke old; verify `GET /jobs/{id}/artifacts?verify=true` and one download.      | Keep bucket policy scoped to the bucket/prefix.                                       |
| `SENTRY_DSN`                           | Rotate/replace project DSN in Vercel/Render env; redeploy.                                                                                                  | Telemetry-only degradation.                                                           |
| Deploy hook URLs                       | Regenerate hooks in Vercel/Render, update GitHub environment secrets, delete old hooks.                                                                     | Manual `Deploy` workflow must be updated first/last in lockstep.                      |

## Verification checklist per rotation

- [ ] New secret set on every consumer tier before old is revoked.
- [ ] `/health/deep` 200 with new secret; 403 with old after retirement.
- [ ] One authenticated org/me request succeeds.
- [ ] One attribution flow (scan/analyze or chat) succeeds.
- [ ] Old secret removed from all platform envs and rotated in provider
      dashboards where applicable.
- [ ] Ops log records date, secret class, actor, verification (never values).
