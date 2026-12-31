# Managed Better Auth on Neon

CoachXYZ uses Neon Managed Better Auth for new sign-in sessions. The web authenticates through `@neon/auth`; the Bun API maintains its own organization, team, role and media authorization. No Auth0 SDK or hosted callback is needed by the new application.

## Configure an environment

1. Select an isolated Neon database branch in a supported AWS region and enable Managed Better Auth. Keep production and staging data and credentials separate.
2. Add the exact web origin to trusted domains. Allow localhost only for development and staging testing.
3. Enable email/password and require verified email. Select verification codes and automatic sign-in after verification. Enable revocation of sessions after a password reset. Configure production SMTP and test delivery before launch.
4. Configure your own Google OAuth application for production and register the callback URL shown by Neon. Optionally configure GitHub OAuth and set `NEXT_PUBLIC_NEON_AUTH_GITHUB_ENABLED=true` in the web environment.
5. Set these environment variables in the web app:

| Variable                  | Purpose                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `NEON_AUTH_BASE_URL`      | Full branch-specific Managed Better Auth API URL from Neon.                                   |
| `NEON_AUTH_COOKIE_SECRET` | Independent random secret at least 32 characters long, generated with `openssl rand -hex 32`. |
| `APP_BASE_URL`            | Exact web origin for the current environment.                                                 |
| `SERVICE_TOKEN`           | Shared server/web/engine service authentication boundary.                                     |

The Next.js `/api/auth/[...path]` handler proxies the Managed Better Auth API on the same origin. `lib/neonAuth.ts` reads verified sessions and `proxy.ts` handles session middleware and CSP. User-facing sign-in, signup, verification, reset and logout are under `/auth/`. The web has no direct application database access.

## Hard migration and identity continuity

Existing `coach_users.auth0_id`, `linked_auth0_ids`, organization identifiers, and service identity-header names are legacy application ownership keys. The schema and existing identifiers remain stable so analyses, invites, users, reports and team memberships are preserved. The new verified identity uses the distinct `neon|<user-id>` namespace. `upsertUser` links a new provider identity to exactly one existing account with the same verified email, serializes concurrent linking, and resolves the canonical legacy key. A previously unverified or ambiguous email is not eligible for automatic linking. Support should handle those cases individually after identity proof. Existing passwords and provider sessions are not imported; users sign in through the new provider or create their account and verify their previous email. No destructive database rewrites are required.

A production cutover must first rehearse the account mapping on an isolated branch, including linked and foreign players, invitations, owner identity, media access and role boundaries. Keep legacy provider credentials protected until rollback and account recovery are approved. Production configuration and deployment remain separate approvals.

## Qualification evidence

- Managed Better Auth provisioned on the isolated Neon staging verification branch (`br-withered-dream-bgn3etrc`), with verified-email policy and staging origin configured.
- A separate `managed-auth-synthetic-qa` branch with mail delivery disabled passed actual signup, wrong-password rejection, sign-in, session lookup and logout using a synthetic account. Email verification and password reset delivery still need an approved inbox.
- The production Next.js build passed, and Chromium verified all six existing application personas through the actual SDK and a loopback identity fixture against a fresh PostgreSQL database. Existing team scopes, invite/audit authorization, objectives, guest upload/cancellation and mobile upload chooser passed. The database account bootstrap test passed the verified legacy-to-managed link and unverified collision checks (2 tests, 20 assertions). This fixture is not shipped as a runtime authentication bypass. Hosted CI additionally checks real S3-compatible media journeys.
- The separate Vercel staging project now has its Neon auth URL and independent cookie secret configured for Preview only, with explicit owner approval after an earlier ambiguous environment write was rejected. Render staging remains blocked by the free-tier quota.

References: [Neon Next.js quickstart](https://neon.com/docs/auth/quick-start/nextjs-api-only), [production checklist](https://neon.com/docs/auth/production-checklist), [OAuth setup](https://neon.com/docs/auth/guides/setup-oauth).

## Branded authentication emails

CoachXYZ has a signed OTP delivery endpoint at `POST /api/webhooks/neon-auth`. It renders verification, sign-in and password-reset codes using the same neutral email design as invitation, report and attendance messages. The receiver checks the raw Ed25519 signature, short timestamp window and exact Neon endpoint ID. Resend receives an idempotency key derived from the event UUID, so provider retries do not send duplicate codes.

The default managed email delivery remains active. Before enabling custom delivery on a staging branch:

1. Configure the API with the exact branch `NEON_AUTH_BASE_URL`, `NEON_AUTH_ENDPOINT_ID` and verified Resend sender/key.
2. Prewarm the branch JWKS at `<NEON_AUTH_BASE_URL>/.well-known/jwks.json`.
3. Confirm the staging HTTPS API responds reliably within Neon’s delivery budget, including cold starts. Free Render instances may sleep, so keep managed SMTP active until the receiver meets that requirement. Subscribe only to `send.otp` with a 10-second per-attempt timeout. Test verification and password reset with an approved test inbox.
4. Disable the webhook to restore managed SMTP delivery if staging delivery fails. Keep production on managed SMTP until this gate passes.

See [Neon authentication webhooks](https://neon.com/docs/auth/guides/webhooks) and [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).
