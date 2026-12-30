# Privacy policy draft (for review)

> **Status: draft, not published, not legal advice.** Written to match the
> behaviour implemented in this repository as of 2026-12-26. Bracketed text is
> an open decision. The current page (`web-next/app/privacy/page.tsx`) should
> not be changed until this draft is approved and reviewed.

## Product review notes

The local application now provides a Privacy section in settings, a bounded
JSON export of basic personal records, a tracked request for further access,
correction, deletion or review of processing permissions, and an operator
review queue. The export deliberately excludes organization-wide records,
capability tokens, raw media, and private coaching or medical notes. Broader
requests require human review. The draft and the public policy still need
product and counsel approval before publication.

## Draft text

**Effective date:** [DATE]

CoachXYZ ("we", "us") provides video analysis and coaching tools for sports
academies. This policy covers the CoachXYZ web app and API.

### 1. What we collect

- **Account data:** your email address, name, profile picture and sign-in
  identifier from our authentication provider (Neon Managed Better Auth).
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
| Neon Managed Better Auth | Sign-in and account identity |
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
  default eligibility window (configurable per deployment, minimum 30).
  The database sweeps run in preview by default. Operators can enable deletion
  after validating the retention configuration.
- Upload scan sessions on the engine: **6 hours** after the last use. Rendered
  videos and engine job records: **30 days** by default (configurable; stored on
  local disk by default, optional S3/R2-compatible storage). A written analysis
  summary can outlive its video.
- Share links: **72 hours**, or until revoked. Invitations: **7 days**.
- Finished queue rows: **30 days**. Terminal AI report job rows: **30 days**.
- Scan/upload metadata rows (file name, IP, user agent, scan payload): **90
  days** by default, eligible for deletion when sweeps are enabled. IP/user-agent/idempotency
  metadata on analysis rows is scrubbed after the same window by default.
- Video upload registry rows and notification feed rows: **90 / 180 days** by
  default (configurable).
- Audit records: kept until deleted on request or by an operator; audit-log
  pruning is off by default (configurable).
- Privacy requests: kept for human review. [Approve the retention schedule for closed requests.]
- Backups: retained according to the database provider's plan. We do not
  promise a fixed backup-purge window today.

### 5. Your choices and rights

- You can view and correct your profile in Account settings.
- Coaches can view and edit the academy records they own in the dashboard.
- In Privacy settings you can download basic personal account, membership,
  linked roster, attendance, performance, analysis metadata, notification and
  request records. The export identifies its scope and row and text limits.
  It excludes raw media, private notes and records requiring review.
- You can submit a request for a full copy, correction, account deletion or
  review of processing permissions through Privacy settings, or email
  **help@coachxyz.app**. A person reviews each request and confirms scope
  and timing. Submitting an account deletion request does not immediately
  remove data.
- Deleting an analysis in the dashboard removes it from the workspace
  immediately and queues removal of its rendered files. Copies may remain in
  backups until those expire.
- You can ask to review or withdraw a processing permission in Privacy
  settings or by contacting us. [Confirm the purposes, lawful basis and
  enforcement workflow for each permission before publication.]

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
2. Approve the scope of the bounded personal export, operator review process,
   response timelines and deletion/consent enforcement workflow.
3. Parental consent for minors: who collects it (academy or us)?
4. Confirm Gemini API data-use terms and whether review footage leaves the
   region.
5. Confirm Vercel Analytics cookie behaviour and the database provider's
   backup retention.
6. Do we publish a subprocessor list with regions?
7. Confirm the default retention windows (90/180/365 days) are acceptable and
   documented for operators.
