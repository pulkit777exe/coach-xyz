import { Elysia } from 'elysia'

import { badRequest, buildError } from '../lib/errors'
import { envString } from '../lib/env'
import { isEmail, authorizeOrg } from '../lib/orgRoute'
import {
  emailConfigured,
  sendEmail,
  inviteEmail,
  reportEmail,
  attendanceEmail,
  escapeHtml,
} from '../lib/mailer'
import { getUserByAuth0Id } from '../lib/users'
import { getStudent, listStudents } from '../lib/orgRoster'
import { getReport } from '../lib/orgReports'
import { listAttendance } from '../lib/orgAttendance'
import { listOrgMembers } from '../lib/orgMembers'
import { serviceGuard } from '../lib/serviceGuard'
import { auditRoute } from '../lib/audit'
import { checkEmailLimit } from '../lib/ratelimit'

const FRONTEND_URL = envString('FRONTEND_URL', 'http://localhost:3000')

/** Max recipients per invite request — bounds one POST's Resend spend. */
export const MAX_INVITE_BATCH = 25

export type InviteBatch = { ok: true; addresses: string[] } | { ok: false; message: string }

/** Pure validation for the invite batch (size cap + address shaping). */
export const validateInviteBatch = (emails: unknown): InviteBatch => {
  if (!Array.isArray(emails) || emails.length === 0) {
    return { ok: false, message: 'Provide at least one email address.' }
  }
  // One budget check per request is not enough: without a batch cap a
  // single POST with thousands of addresses burns one budget unit for
  // the whole cannon (Resend bill + spam).
  if (emails.length > MAX_INVITE_BATCH) {
    return { ok: false, message: `Invite up to ${MAX_INVITE_BATCH} addresses per request.` }
  }
  const addresses = emails
    .filter((e): e is string => typeof e === 'string')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => isEmail(e))
  if (addresses.length === 0) {
    return { ok: false, message: 'Provide at least one valid email address.' }
  }
  return { ok: true, addresses }
}

// Resend onboarding domain is forced for unverified accounts; the app domain
// is used once a domain is verified in the dashboard (see src/lib/mailer.ts).
const statusColor = (status: string): string => {
  switch (status) {
    case 'present':
      return '#046C0C'
    case 'late':
      return '#c49a2b'
    case 'absent':
      return '#CC5728'
    default:
      return '#7a6e62'
  }
}

const normalizeEmail = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return isEmail(email) ? email : null
}

/** A3: pure allowlist computation - owner, active org members, or target student email. */
export const computeAllowedExportRecipients = (
  ownerEmail: unknown,
  memberEmails: Array<{ email: unknown; status: string }>,
  targetStudentEmail?: unknown,
): Set<string> => {
  const allowed = new Set<string>()
  const owner = normalizeEmail(ownerEmail)
  if (owner) allowed.add(owner)
  for (const member of memberEmails) {
    if (member.status !== 'active') continue
    const email = normalizeEmail(member.email)
    if (email) allowed.add(email)
  }
  const target = normalizeEmail(targetStudentEmail)
  if (target) allowed.add(target)
  return allowed
}

const allowedExportRecipients = async (
  auth0Id: string,
  targetStudentEmail?: string | null,
): Promise<Set<string>> => {
  const [owner, members] = await Promise.all([getUserByAuth0Id(auth0Id), listOrgMembers(auth0Id)])
  return computeAllowedExportRecipients(
    owner?.email,
    members.map((m) => ({ email: m.member_email, status: m.status })),
    targetStudentEmail,
  )
}

const recipientForbidden = (set: { status?: number | string }) => {
  set.status = 403
  return buildError(
    'FORBIDDEN',
    'Recipient must be the org owner, an active org member, or the target student email.',
    false,
  )
}

export default new Elysia()
  .use(serviceGuard)
  // ── Invite players by email ────────────────────────────────────────────
  // body: { emails: string[], student_ids?: string[] }
  // Creates missing student rows (arm-band email only, no account link),
  // then emails each address an invitation with a signup link.
  .post('/api/email/:auth0Id/invite', async ({ params, body, request, set }) => {
    const auth0Id = params.auth0Id as string
    const authz = await authorizeOrg(request, auth0Id, 'org.invite')
    if (!authz.ok) {
      set.status = authz.status
      return authz.body
    }
    const { allowed: emailOk, remaining } = await checkEmailLimit(auth0Id)
    set.headers['X-RateLimit-Remaining'] = String(remaining)
    if (!emailOk) {
      set.status = 429
      return buildError(
        'RATE_LIMITED',
        'Daily email limit reached for this organization. Try again tomorrow.',
        true,
      )
    }
    const { emails, student_ids } = body as {
      emails?: unknown
      student_ids?: unknown
    }

    const batch = validateInviteBatch(emails)
    if (!batch.ok) {
      return badRequest(set, batch.message)
    }
    const addresses = batch.addresses

    const owner = await getUserByAuth0Id(auth0Id)
    const coachName = escapeHtml(owner?.name ?? 'Your coach')
    const teamName = escapeHtml(
      `${owner?.nickname || owner?.name || 'Your'} Team`.replace(/\.\s*$/, '') + "'s Team",
    )

    if (!emailConfigured()) {
      set.status = 501
      return buildError(
        'EMAIL_NOT_CONFIGURED',
        'Email sending is not configured (missing RESEND_API_KEY).',
        false,
      )
    }

    // Optional student linking: map emails → students so invites can be tracked.
    const linkMap = new Map<string, string>()
    if (Array.isArray(student_ids)) {
      const students = await listStudents(auth0Id, {})
      for (const sid of student_ids) {
        if (typeof sid !== 'string') continue
        const student = students.find((s) => s.id === sid)
        if (student?.email) linkMap.set(student.email.toLowerCase(), student.id)
      }
    }

    const inviteUrl = `${FRONTEND_URL}/signup`

    const sent: { to: string; ok: boolean }[] = []
    let budgetExhausted = false
    for (const email of addresses) {
      // Consume one budget unit per recipient: the upfront check only gates
      // an already-exhausted budget, so a batch must stop when the daily
      // budget runs out mid-loop instead of overshooting it.
      const { allowed: recipientOk } = await checkEmailLimit(auth0Id)
      if (!recipientOk) {
        budgetExhausted = true
        sent.push({ to: email, ok: false })
        continue
      }
      try {
        const { subject, html, text } = inviteEmail(coachName, teamName, inviteUrl)
        await sendEmail({ to: email, subject, html, text })
        sent.push({ to: email, ok: true })
      } catch (err) {
        sent.push({ to: email, ok: false })
        // No recipient address in logs — PII stays out of log aggregators.
        console.error(
          JSON.stringify({
            type: 'email_invite_failed',
            error: err instanceof Error ? err.message : String(err),
          }),
        )
      }
    }

    const okCount = sent.filter((s) => s.ok).length
    if (okCount === 0) {
      // Budget exhaustion is a throttle signal, not a send failure.
      if (budgetExhausted) {
        set.status = 429
        return buildError(
          'RATE_LIMITED',
          'Daily email limit reached for this organization. Try again tomorrow.',
          true,
        )
      }
      set.status = 502
      return buildError(
        'EMAIL_SEND_FAILED',
        'Invites could not be sent. Check the configured domain and key.',
        true,
      )
    }
    set.status = 200
    return { sent, total: sent.length, failed: sent.length - okCount }
  })

  // ── Email a report to a recipient ───────────────────────────────────────
  // body: { report_id: string, to?: string }  — `to` defaults to the student's email
  .post('/api/email/:auth0Id/report', async ({ params, body, request, set }) => {
    const auth0Id = params.auth0Id as string
    const authz = await authorizeOrg(request, auth0Id, 'report.export')
    if (!authz.ok) {
      set.status = authz.status
      return authz.body
    }
    const { allowed: emailOk } = await checkEmailLimit(auth0Id)
    if (!emailOk) {
      set.status = 429
      return buildError(
        'RATE_LIMITED',
        'Daily email limit reached for this organization. Try again tomorrow.',
        true,
      )
    }
    const { report_id, to } = body as { report_id?: unknown; to?: unknown }

    if (typeof report_id !== 'string') {
      return badRequest(set, 'Provide a report_id.')
    }
    if (!emailConfigured()) {
      set.status = 501
      return buildError(
        'EMAIL_NOT_CONFIGURED',
        'Email sending is not configured (missing RESEND_API_KEY).',
        false,
      )
    }

    const report = await getReport(auth0Id, report_id)
    if (!report) {
      set.status = 404
      return buildError('NOT_FOUND', 'Report not found.', false)
    }

    const targetStudent = report.student_id ? await getStudent(auth0Id, report.student_id) : null
    if (!authz.caller.studentScope.all) {
      if (
        !report.student_id ||
        !targetStudent?.team_id ||
        !authz.caller.canSeeTeam(targetStudent.team_id)
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Report not found.', false)
      }
    }

    let recipient = typeof to === 'string' ? to.trim().toLowerCase() : ''
    let studentName = 'Athlete'
    const targetStudentEmail = normalizeEmail(targetStudent?.email)
    if (targetStudent) {
      studentName = escapeHtml(targetStudent.full_name)
      if (!recipient && targetStudentEmail) recipient = targetStudentEmail
    }
    if (!recipient || !isEmail(recipient)) {
      return badRequest(
        set,
        'No valid recipient for this report (student has no email and no `to` given).',
      )
    }
    const allowedRecipients = await allowedExportRecipients(auth0Id, targetStudentEmail)
    if (!allowedRecipients.has(recipient)) {
      return recipientForbidden(set)
    }

    const content = (report.content_json ?? {}) as { summary?: string | null }
    const summary = content.summary
      ? escapeHtml(content.summary).slice(0, 600)
      : 'Open the report to view the full breakdown.'

    const reportUrl = `${FRONTEND_URL}/dashboard/reports/${report_id}`
    try {
      const { subject, html, text } = reportEmail(
        studentName,
        escapeHtml(report.title),
        summary,
        reportUrl,
      )
      const sent = await sendEmail({ to: recipient, subject, html, text })
      auditRoute(request, auth0Id, 'report.exported', 'report', report_id, { to: recipient })
      set.status = 200
      return { sent }
    } catch (err) {
      console.error(
        JSON.stringify({
          type: 'email_report_failed',
          report_id,
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      set.status = 502
      return buildError('EMAIL_SEND_FAILED', 'Report could not be emailed.', true)
    }
  })

  // ── Email an attendance sheet ───────────────────────────────────────────
  // body: { student_id?: string, from?: string, to?: string, to?: string }
  .post('/api/email/:auth0Id/attendance', async ({ params, body, request, set }) => {
    const auth0Id = params.auth0Id as string
    // Exporting an attendance ledger is PII-heavy; require report.export.
    const authz = await authorizeOrg(request, auth0Id, 'report.export')
    if (!authz.ok) {
      set.status = authz.status
      return authz.body
    }
    const { allowed: emailOk } = await checkEmailLimit(auth0Id)
    if (!emailOk) {
      set.status = 429
      return buildError(
        'RATE_LIMITED',
        'Daily email limit reached for this organization. Try again tomorrow.',
        true,
      )
    }
    const { student_id, from, to, recipient } = body as {
      student_id?: unknown
      from?: unknown
      to?: unknown
      recipient?: unknown
    }
    if (!emailConfigured()) {
      set.status = 501
      return buildError(
        'EMAIL_NOT_CONFIGURED',
        'Email sending is not configured (missing RESEND_API_KEY).',
        false,
      )
    }

    if (student_id !== undefined && student_id !== null && typeof student_id !== 'string') {
      return badRequest(set, 'student_id must be a string.')
    }

    const targetStudent =
      typeof student_id === 'string' ? await getStudent(auth0Id, student_id) : null
    if (!authz.caller.studentScope.all) {
      if (typeof student_id !== 'string') {
        set.status = 403
        return buildError(
          'FORBIDDEN',
          'Team-scoped coaches must specify a student_id within their team scope.',
          false,
        )
      }
      if (!targetStudent?.team_id || !authz.caller.canSeeTeam(targetStudent.team_id)) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
    }

    const records = await listAttendance(auth0Id, {
      from: typeof from === 'string' ? from : undefined,
      to: typeof to === 'string' ? to : undefined,
      studentId: typeof student_id === 'string' ? student_id : undefined,
    })
    if (records.length === 0) {
      set.status = 200
      return { sent: null, records: 0, error: 'no_records' }
    }

    const owner = await getUserByAuth0Id(auth0Id)
    const teamName = escapeHtml(
      `${owner?.nickname || owner?.name || 'Your'} Team`.replace(/\.\s*$/, '') + "'s Team",
    )
    const periodLabel = escapeHtml(
      [from ? `from ${from}` : '', to ? `to ${to}` : ''].filter(Boolean).join(' ') || 'all time',
    )

    const rowsHtml = records
      .map(
        (r) => `
        <tr>
          <td style="padding:7px 10px;border-bottom:1px solid #e8e0d5;">${escapeHtml(r.full_name ?? 'Unknown')}</td>
          <td style="padding:7px 10px;border-bottom:1px solid #e8e0d5;color:${statusColor(r.status)};font-weight:600;text-transform:capitalize;">${escapeHtml(r.status)}</td>
          <td style="padding:7px 10px;border-bottom:1px solid #e8e0d5;">${escapeHtml(r.session_date)}</td>
        </tr>`,
      )
      .join('')

    const present = records.filter((r) => r.status === 'present').length

    // Resolve recipient: explicit, or student email, else coach. Recipient must be
    // org owner, an active org member, or the target student (when applicable).
    let address = normalizeEmail(recipient) ?? ''
    if (!address) {
      address = normalizeEmail(targetStudent?.email) ?? normalizeEmail(owner?.email) ?? ''
    }
    if (!address || !isEmail(address)) {
      return badRequest(set, 'No valid recipient for this attendance sheet.')
    }
    const allowedRecipients = await allowedExportRecipients(auth0Id, targetStudent?.email)
    if (!allowedRecipients.has(address)) {
      return recipientForbidden(set)
    }

    try {
      const { subject, html, text } = attendanceEmail(
        teamName,
        periodLabel,
        rowsHtml,
        present,
        records.length,
      )
      const sent = await sendEmail({ to: address, subject, html, text })
      auditRoute(request, auth0Id, 'attendance.exported', 'attendance', null, {
        to: address,
        records: records.length,
        from: from ?? null,
        to_date: to ?? null,
        student_id: typeof student_id === 'string' ? student_id : null,
      })
      set.status = 200
      return { sent, records: records.length }
    } catch (err) {
      console.error(
        JSON.stringify({
          type: 'email_attendance_failed',
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      set.status = 502
      return buildError('EMAIL_SEND_FAILED', 'Attendance sheet could not be emailed.', true)
    }
  })
