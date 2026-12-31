// ── Outbound email via Resend ─────────────────────────────────────────────
// Uses the Resend REST API directly (no SDK dependency). Every send degrades
// gracefully: if RESEND_API_KEY is missing, the caller gets a 501-style error
// and no external request is made.

import { envInt, envString } from './env'

const RESEND_API_URL = 'https://api.resend.com/emails'
const DEFAULT_FROM_ADDRESS = 'onboarding@resend.dev'
const DEFAULT_FROM_NAME = 'CoachXYZ'

/**
 * Resolves the Resend `from` address from the environment at send time (not
 * module load, so config changes apply after a restart without stale values).
 * Accepts a full address (`alerts@yourdomain.com`) or a bare domain verified in
 * Resend (`yourdomain.com` → `noreply@yourdomain.com`). Empty/whitespace values
 * fall back to the Resend sandbox sender instead of producing `< >`.
 */
export const resolveFromAddress = (env: NodeJS.ProcessEnv = process.env): string => {
  const raw = (env.RESEND_FROM_DOMAIN ?? '').trim()
  if (!raw) return DEFAULT_FROM_ADDRESS
  if (raw.includes('@')) return raw
  return `noreply@${raw}`
}

export const resolveFromName = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.RESEND_FROM_NAME ?? '').trim() || DEFAULT_FROM_NAME

export const emailConfigured = (): boolean => !!envString('RESEND_API_KEY')

type SendEmailArgs = {
  to: string
  subject: string
  html: string
  text: string
  idempotencyKey?: string
  timeoutMs?: number
}

export type MailResult = {
  id: string | null
  to: string
  subject: string
}

export async function sendEmail(args: SendEmailArgs): Promise<MailResult> {
  const apiKey = envString('RESEND_API_KEY')
  if (!apiKey) {
    throw Object.assign(new Error('Email sending is not configured (RESEND_API_KEY missing).'), {
      code: 'EMAIL_NOT_CONFIGURED',
    })
  }

  const res = await fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(args.idempotencyKey ? { 'Idempotency-Key': args.idempotencyKey } : {}),
    },
    // A hung provider must not pin the request (or the worker) forever.
    signal: AbortSignal.timeout(
      args.timeoutMs ?? envInt('RESEND_TIMEOUT_MS', 10_000, 1_000, 60_000),
    ),
    body: JSON.stringify({
      from: `${resolveFromName()} <${resolveFromAddress()}>`,
      to: [args.to],
      subject: args.subject,
      html: args.html,
      text: args.text,
    }),
  })

  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw Object.assign(new Error(`Resend request failed (${res.status})`), {
      code: 'EMAIL_SEND_FAILED',
      status: res.status,
    })
  }

  const data = (await res.json()) as { id?: string }
  return { id: data.id ?? null, to: args.to, subject: args.subject }
}

// ── Transactional templates ────────────────────────────────────────────────

const wrap = (title: string, preheader: string, inner: string) => `
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f8f8f8;color:#202020;font-family:Inter,Arial,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8f8f8;">
<tr><td align="center" style="padding:36px 16px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;">
<tr><td style="padding:0 0 20px;font-size:20px;font-weight:700;letter-spacing:-0.7px;">
Coach<span style="color:#1967c2;">XYZ</span></td></tr>
<tr><td style="padding:28px 24px;background:#ffffff;border:1px solid #dedede;border-radius:16px;">
<h1 style="font-size:26px;line-height:1.25;letter-spacing:-0.6px;margin:0 0 20px;">${escapeHtml(title)}</h1>
${inner}
</td></tr>
<tr><td style="padding:22px 4px;color:#65676b;font-size:12px;line-height:1.6;">
CoachXYZ &middot; Your coaching workspace<br>
This is an automated message. If you weren't expecting it, you can ignore it.
</td></tr>
</table></td></tr></table>
</body></html>`

const paragraph = (content: string) =>
  `<p style="font-size:15px;line-height:1.65;margin:0 0 16px;">${content}</p>`

const action = (label: string, url: string) => {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Email action requires an HTTP(S) URL.')
  }
  const safeUrl = escapeHtml(url)
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;">
<tr><td bgcolor="#1967c2" style="border-radius:8px;">
<a href="${safeUrl}" style="display:inline-block;padding:13px 22px;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">${escapeHtml(label)}</a>
</td></tr></table>
<p style="font-size:12px;line-height:1.6;color:#65676b;overflow-wrap:anywhere;word-break:break-all;">Link: <a style="color:#1967c2;" href="${safeUrl}">${safeUrl}</a></p>`
}

export const inviteEmail = (
  coachName: string,
  teamName: string,
  inviteUrl: string,
  audience: 'player' | 'member' = 'player',
) => {
  const subject = `${coachName} invited you to ${teamName} on CoachXYZ`
  const inner =
    paragraph(
      `<strong>${escapeHtml(coachName)}</strong> invited you to join <strong>${escapeHtml(teamName)}</strong>.`,
    ) +
    paragraph(
      audience === 'member'
        ? 'Sign in or create an account to access your team and coaching workspace.'
        : 'Create your account to view your profile, video analyses, attendance and reports.',
    ) +
    action('Join your team', inviteUrl)
  return {
    subject,
    html: wrap('You’re invited', subject, inner),
    text: `${subject}.\n\nJoin your team: ${inviteUrl}`,
  }
}

export const reportEmail = (
  studentName: string,
  reportTitle: string,
  summary: string,
  reportUrl: string,
) => {
  const subject = `Your report: ${reportTitle}`
  const inner =
    paragraph(`Hi ${escapeHtml(studentName)}, your coaching report is ready.`) +
    `<div style="background:#f8f8f8;border:1px solid #e4e4e4;border-radius:10px;padding:16px;margin:16px 0;">
<strong style="font-size:15px;">${escapeHtml(reportTitle)}</strong>
${summary ? `<p style="font-size:14px;line-height:1.65;margin:10px 0 0;white-space:pre-wrap;">${escapeHtml(summary)}</p>` : ''}
</div>` +
    action('View report', reportUrl)
  return {
    subject,
    html: wrap('Your report is ready', subject, inner),
    text: `Hi ${studentName},\n\n${subject}\n\n${summary}\n\nView report: ${reportUrl}`,
  }
}

export type AuthOtpType = 'email-verification' | 'forget-password' | 'sign-in'

export const authOtpEmail = (type: AuthOtpType, code: string, expiresAt: string) => {
  const titles: Record<AuthOtpType, string> = {
    'email-verification': 'Verify your email',
    'forget-password': 'Reset your password',
    'sign-in': 'Sign in to CoachXYZ',
  }
  const title = titles[type]
  const expiry = new Date(expiresAt).toUTCString()
  const instructions = 'Enter this code in CoachXYZ to continue.'
  const security = 'Keep this code private. If you did not request it, ignore this message.'
  const inner =
    paragraph(instructions) +
    `<div style="background:#f8f8f8;border:1px solid #e4e4e4;border-radius:10px;padding:22px;text-align:center;margin:22px 0;">
<span style="font-size:32px;font-family:Geist Mono,Consolas,monospace;letter-spacing:8px;font-weight:600;color:#1967c2;">${escapeHtml(code)}</span>
<p style="font-size:12px;color:#65676b;margin:12px 0 0;">Expires ${escapeHtml(expiry)}</p></div>` +
    paragraph(security)
  return {
    subject: title,
    html: wrap(title, instructions, inner),
    text: `${title}\n\n${instructions}\n\n${code}\nExpires ${expiry}\n\n${security}`,
  }
}

type AttendanceEmailRow = { name: string; status: string; date: unknown }

const attendanceDate = (date: unknown) =>
  date instanceof Date && Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 10)
    : String(date ?? '').replace(/^(\d{4}-\d{2}-\d{2})T.*$/, '$1')

const statusColor = (status: string) =>
  ({ present: '#166534', late: '#854d0e', absent: '#b91c1c' })[
    status as 'present' | 'late' | 'absent'
  ] ?? '#65676b'

export const attendanceEmail = (
  teamName: string,
  periodLabel: string,
  rows: AttendanceEmailRow[],
  present: number,
  total: number,
) => {
  const subject = `Attendance sheet — ${teamName} (${periodLabel})`
  const cell = 'padding:10px 8px;border-bottom:1px solid #e4e4e4;text-align:left;'
  const rowsHtml = rows
    .map(
      (row) => `<tr>
<td style="${cell}">${escapeHtml(row.name)}</td>
<td style="${cell}color:${statusColor(row.status)};font-weight:600;text-transform:capitalize;">${escapeHtml(row.status)}</td>
<td style="${cell}">${escapeHtml(attendanceDate(row.date))}</td></tr>`,
    )
    .join('')
  const inner =
    paragraph(`<strong>${escapeHtml(teamName)}</strong> &middot; ${escapeHtml(periodLabel)}`) +
    `<div style="background:#f8f8f8;padding:16px;border:1px solid #e4e4e4;border-radius:10px;margin-bottom:20px;">
<strong style="font-size:28px;color:#1967c2;">${present} / ${total}</strong><br>
<span style="font-size:13px;color:#65676b;">Recorded sessions attended</span></div>
<table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-size:13px;line-height:1.5;">
<thead><tr style="background:#f8f8f8;">
<th scope="col" style="${cell}">Student</th><th scope="col" style="${cell}">Status</th><th scope="col" style="${cell}">Date</th>
</tr></thead><tbody>${rowsHtml}</tbody></table>`
  return {
    subject,
    html: wrap('Attendance summary', subject, inner),
    text: `${subject}\n${present}/${total} sessions attended.\n\n${rows.map((row) => `${row.name} | ${row.status} | ${attendanceDate(row.date)}`).join('\n')}`,
  }
}

/** HTML-escape for email templates. Coerces Dates/numbers (Bun returns
 *  date columns as Date objects) so template interpolation never throws. */
export const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
