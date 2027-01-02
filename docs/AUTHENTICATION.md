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
- A separate `managed-auth-synthetic-qa` branch with mail delivery disabled passed actual signup, wrong-password rejection, sign-in, session lookup and logout using a synthetic account. The later live provider qualification below covers verification and password reset with Resend's delivery simulator.
- The production Next.js build passed, and Chromium verified all six existing application personas through the actual SDK and a loopback identity fixture against a fresh PostgreSQL database. Existing team scopes, invite/audit authorization, objectives, guest upload/cancellation and mobile upload chooser passed. The database account bootstrap test passed the verified legacy-to-managed link and unverified collision checks (2 tests, 20 assertions). This fixture is not shipped as a runtime authentication bypass. Hosted CI additionally checks real S3-compatible media journeys.
- The separate Vercel staging project has its staging Neon auth URL and independent cookie secret configured. After free-tier quota reset, the API and engine were deployed from `codex/staging` with automatic deployments disabled, and the owner explicitly approved the separate staging project’s first Vercel deployment. The live CoachXYZ production project remains gated.

References: [Neon Next.js quickstart](https://neon.com/docs/auth/quick-start/nextjs-api-only), [production checklist](https://neon.com/docs/auth/production-checklist), [OAuth setup](https://neon.com/docs/auth/guides/setup-oauth).

## Branded authentication emails

CoachXYZ has a signed OTP delivery endpoint at `POST /api/webhooks/neon-auth`. It renders verification, sign-in and password-reset codes using the same neutral email design as invitation, report and attendance messages. The receiver checks the raw Ed25519 signature, short timestamp window and exact Neon endpoint ID. Resend receives an idempotency key derived from the event UUID, so provider retries do not send duplicate codes.

The default managed email delivery remains active. Before enabling custom delivery on a staging branch:

1. Configure the API with the exact branch `NEON_AUTH_BASE_URL`, the expected signed event context `NEON_AUTH_ENDPOINT_ID` and verified Resend sender/key. A cloned branch can emit its parent's endpoint ID in the signed context. Confirm the actual signed context during isolated qualification and keep the JWKS pinned to the intended branch URL.
2. Prewarm the branch JWKS at `<NEON_AUTH_BASE_URL>/.well-known/jwks.json`.
3. Confirm the staging HTTPS API responds reliably within Neon’s delivery budget, including cold starts. Free Render instances may sleep, so keep managed SMTP active until the receiver meets that requirement. Subscribe only to `send.otp` with a 10-second per-attempt timeout. Test verification and password reset with an approved test inbox.
4. Disable the webhook to restore managed SMTP delivery if staging delivery fails. Keep production on managed SMTP until this gate passes.

See [Neon authentication webhooks](https://neon.com/docs/auth/guides/webhooks) and [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).

### Live provider qualification (31 December 2026)

Neon Managed Better Auth sent signed verification and password-reset OTP events from the isolated six-role qualification branch to a temporary HTTPS receiver running the actual CoachXYZ handler. The receiver accepted both webhook requests (HTTP 204, approximately 1.54s and 0.41s) and Resend accepted both branded messages (HTTP 200), using `CoachXYZ <noreply@wtfpulkit.dev>` and an isolated `delivered+…@resend.dev` simulator address. Real verification, authenticated session lookup, password reset, old-session revocation, invalid-password rejection, new-password sign-in and sign-out passed.

The signed events used the parent endpoint ID in their context, even though the JWT signature verified against the QA branch's distinct JWKS. The parent and QA JWKS had no shared keys. The receiver was configured with the actual signed context and the QA branch JWKS throughout the successful test.

The sending-only Resend key could not retrieve individual message delivery status (HTTP 403). This qualification proves provider acceptance and the end-to-end synthetic OTP flow. Personal mailbox receipt and permanent staging HTTPS availability remain open. After the test, the temporary receiver was stopped, the isolated branch's original authentication settings were restored, and the test account had no active sessions. The production branch was unchanged and continues to use managed SMTP.

See [Resend delivery simulator](https://resend.com/docs/dashboard/emails/send-test-emails).

### Hosted staging delivery (2 January 2027)

The isolated staging API is configured with the verified Resend sender and the staging branch-specific signing configuration. Its unsigned webhook probe returned HTTP 401. With the staging `send.otp` webhook enabled, real synthetic verification signup and password-reset OTP requests through `coachxyz-staging.vercel.app` both returned HTTP 200. The receiver now emits a non-sensitive `auth_email_accepted` event after Resend accepts a message, with the OTP type and elapsed time only. The free-tier cold-start delivery budget and personal mailbox receipt remain distinct release checks. The production authentication branch remains unchanged.

During hosted synthetic password-reset testing, the provider's session table showed zero active sessions for the reset account, but the SDK's default five-minute signed session-data cookie continued returning the old user. The application now requests a fresh provider session at its identity boundary and forces fresh browser session introspection. Middleware retains a short 15-second cache for navigation; RSC session lookups are memoized within each request. This preserves immediate account/API revocation while bounding navigation caching. See [Managed Better Auth Next.js setup](https://neon.com/docs/auth/quick-start/nextjs-api-only).
