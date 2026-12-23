# Privacy policy draft (for review)

> **Status: draft, not published, not legal advice.** Written to match the
> behaviour implemented in this repository as of 2026-12-23. Bracketed text is
> an open decision. The current page (`web-next/app/privacy/page.tsx`) should
> not be changed until this draft is approved and reviewed.

## Why this draft is narrower than the published one

The published policy says that consent choices, a JSON data export and an
account-deletion request are available in Settings. No such route, component
or endpoint exists in the codebase today. This draft promises only what the
product can actually do (manual requests by email), and marks the missing
self-service controls as future work.

## Draft text

**Effective date:** [DATE]

CoachXYZ ("we", "us") provides video analysis and coaching tools for sports
academies. This policy covers the CoachXYZ web app and API.

### 1. What we collect

- **Account data:** your email address, name, profile picture and sign-in
  identifier from our authentication provider (Auth0).
- **Academy data entered by coaches:** roster details (name, email, phone,
  sport, position, jersey number, date of birth, gender, guardian name and
  phone, notes), team and membership records, attendance, schedules, training
  objectives and plans, reports, and wellness check-ins.
- **Content you upload:** training videos, the scans and analyses derived from
  them, findings, clips, rendered videos and chat messages.
- **Operational data:** IP address and browser user-agent on API requests,
  audit records of sensitive actions, usage counters, share links and
  notification records.
- **Error and usage telemetry:** aggregate page/feature usage and error
  reports if a deployment enables them.

### 2. Why we use it

To provide the service (scan, analyse, store results, show reports, track
attendance and rosters), to keep it secure and reliable (rate limits,
audit trails, abuse prevention), and to send transactional email such as
invitations and report notifications. We do not sell personal data, and we do
not use customer content to train our own models.

### 3. Who processes it

| Provider | Purpose |
|---|---|
| Auth0 | Sign-in and account identity |
| Vercel | Web hosting and aggregate analytics |
| Render | Server and analysis engine hosting |
| [Neon / Supabase] | Postgres database |
| Resend | Transactional email |
| Google Gemini | AI review of selected video frames when model review is enabled |
| Sentry (optional) | Error tracking |
| [S3-compatible storage] (optional) | Video and result storage |

We share data with these providers only to run the service, or where the law
requires it. Public share links you create expose the chosen analysis summary
to anyone with the link until it expires or is revoked.

### 4. How long we keep it

- Analysis history, findings, clips, player events and chat: **365 days** by
  default (configurable per deployment, minimum 30), then deleted by a daily
  sweep.
- Upload sessions: **6 hours** after the last use. Rendered videos and engine
  job records: **7 days**. A written analysis summary can outlive its video.
- Share links: **72 hours**, or until revoked. Invitations: **7 days**.
- Finished queue rows: **30 days**.
- Upload metadata (file name, size, IP, user agent) and audit records: kept
  until deleted on request or by an operator; audit pruning is not enabled by
  default.
- Backups: retained according to the database provider's plan. We do not
  promise a fixed backup-purge window today.

### 5. Your choices and rights

- You can view and correct your profile in Account settings.
- Coaches can view and edit the academy records they own in the dashboard.
- To request a copy of your data, correct it, or delete your account, email
  **help@coachxyz.app**. We handle these requests manually and will confirm
  scope and timing by email. There is no self-service export or instant
  deletion today.
- Deleting an analysis in the dashboard removes it from the workspace
  immediately and queues removal of its rendered files. Copies may remain in
  backups until those expire.
- You can withdraw consent by contacting us; the change applies to future
  processing. [Describe any consent records once implemented.]

### 6. Security

We use TLS in transit, scoped access checks, per-organization permissions,
hashed share and invite tokens, and short-lived signed links. No system is
perfect; report a vulnerability to the address in `SECURITY.md`.

### 7. Children and athlete consent

Many athletes are minors. Academies and coaches are responsible for obtaining
guardian consent before uploading footage or entering athlete details. We do
not currently verify age or collect parental consent ourselves. [Parental
consent flow: open decision.]

### 8. Cookies

We use a strictly necessary session cookie for sign-in and aggregate product
analytics. We do not run third-party advertising trackers.

### 9. Changes

We will post changes here and update the effective date; material changes
will also be emailed to the primary address on file.

### 10. Contact

**help@coachxyz.app** · [Postal address / legal entity]

## Open questions before this can be published

1. Legal entity name, address and governing law; is a DPO required?
2. Do we fix the unbounded retention of `video_conversations` (upload IP/UA)
   first, or state it honestly as above?
3. Should self-service export and account deletion be built, or is manual
   handling acceptable for the first 6 months?
4. Parental consent for minors: who collects it (academy or us)?
5. Confirm Gemini API data-use terms and whether review footage leaves the
   region.
6. Confirm Vercel Analytics cookie behaviour and the database provider's
   backup retention.
7. Do we publish a subprocessor list with regions?
