import {
  attendanceSummary,
  deleteAttendance,
  listAttendance,
  setAttendanceBatch,
  upsertAttendance,
} from '../../lib/orgAttendance'
import type { AttendanceStatus } from '../../lib/orgEnums'
import { getStudent } from '../../lib/orgRoster'
import { isCalendarDate } from '../../lib/orgValidate'
import { ATTENDANCE_STATUS_SET } from './shared'
import { badRequest, buildError } from '../../lib/errors'
import { serviceGuard, serviceGuardEnabled } from '../../lib/serviceGuard'
import { auditOrg, authorizeOrg, isUuid } from '../../lib/orgRoute'
import { resolveCaller } from '../../lib/caller'
import { Elysia } from 'elysia'

export default new Elysia()
  .use(serviceGuard)
  // ── Attendance ─────────────────────────────────────────────────────────────
  .get('/api/org/:auth0Id/attendance', async ({ params, request, set }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'team.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const studentId = url.searchParams.get('studentId') ?? undefined
    if (studentId) {
      const student = await getStudent(auth0Id, studentId)
      if (!student) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
      if (
        !auth.caller.studentScope.all &&
        !(student.team_id && auth.caller.studentScope.teamIds.includes(student.team_id))
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
    }
    const records = await listAttendance(auth0Id, {
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
      studentId,
      scope: auth.caller.studentScope,
    })
    set.status = 200
    return { records }
  })
  .get('/api/org/:auth0Id/attendance/summary', async ({ params, request, set }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'team.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const studentId = url.searchParams.get('studentId') ?? undefined
    if (studentId) {
      const student = await getStudent(auth0Id, studentId)
      if (!student) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
      if (
        !auth.caller.studentScope.all &&
        !(student.team_id && auth.caller.studentScope.teamIds.includes(student.team_id))
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found', false)
      }
    }
    const summary = await attendanceSummary(auth0Id, {
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
      studentId,
      scope: auth.caller.studentScope,
    })
    set.status = 200
    return { summary }
  })
  .put('/api/org/:auth0Id/attendance', async ({ params, body, request, set }) => {
    const { auth0Id } = params
    const { student_id, session_date, status, note } = (body ?? {}) as Record<string, unknown>
    if (
      !isUuid(student_id) ||
      !session_date ||
      !isCalendarDate(session_date) ||
      !ATTENDANCE_STATUS_SET.has(status as string)
    ) {
      return badRequest(set, 'Missing or invalid attendance fields')
    }
    const student = await getStudent(auth0Id, student_id as string)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found in this organization', false)
    }
    if (serviceGuardEnabled()) {
      const caller = await resolveCaller(auth0Id, request)
      if (
        !caller.studentScope.all &&
        !(student.team_id && caller.studentScope.teamIds.includes(student.team_id))
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found in this organization', false)
      }
      const decision = caller.decide('attendance.mark', { teamId: student.team_id })
      if (!decision.allow) {
        set.status = 403
        return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
      }
    }
    const record = await upsertAttendance(
      auth0Id,
      student_id as string,
      session_date as string,
      status as AttendanceStatus,
      typeof note === 'string' ? note : null,
    )
    if (!record) {
      set.status = 500
      return buildError('INTERNAL_ERROR', 'Failed to save attendance', true)
    }
    auditOrg(request, auth0Id)('attendance.marked', 'attendance', record.id ?? null, {
      student_id,
      session_date,
      status,
    })
    set.status = 200
    return { record }
  })
  .post('/api/org/:auth0Id/attendance/batch', async ({ params, body, request, set }) => {
    const { auth0Id } = params
    const caller = await resolveCaller(auth0Id, request)
    if (!caller.can('attendance.mark')) {
      set.status = 403
      return buildError('FORBIDDEN', 'Not allowed', false)
    }
    const { entries } = (body ?? {}) as { entries?: unknown[] }
    if (!Array.isArray(entries) || entries.length === 0) {
      return badRequest(set, 'entries must be a non-empty array')
    }
    if (entries.length > 200) {
      return badRequest(set, 'entries must not exceed 200')
    }
    const invalid = entries.some((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return true
      const e = entry as Record<string, unknown>
      const sessionDate = typeof e.session_date === 'string' ? e.session_date : ''
      return (
        !isUuid(e.student_id) ||
        !isCalendarDate(sessionDate) ||
        !ATTENDANCE_STATUS_SET.has(e.status as string)
      )
    })
    if (invalid) {
      return badRequest(
        set,
        'Entry requires a valid student_id, session_date (YYYY-MM-DD) and status',
      )
    }

    // Verify every student belongs to this org and caller scope before any write.
    for (const entry of entries) {
      const studentId = (entry as Record<string, unknown>).student_id as string
      const student = await getStudent(auth0Id, studentId)
      if (!student) {
        set.status = 404
        return buildError('NOT_FOUND', `Student ${studentId} not found in this organization`, false)
      }
      const decision = caller.decide('attendance.mark', { teamId: student.team_id })
      if (!decision.allow) {
        set.status = 404
        return buildError('NOT_FOUND', `Student ${studentId} not found in this organization`, false)
      }
    }

    const parsed = entries.map((entry) => {
      const e = entry as Record<string, unknown>
      return {
        studentId: e.student_id as string,
        sessionDate: e.session_date as string,
        status: e.status as AttendanceStatus,
        note: typeof e.note === 'string' ? e.note : null,
      }
    })
    const records = await setAttendanceBatch(auth0Id, parsed)
    auditOrg(request, auth0Id)('attendance.marked', 'attendance', null, {
      batch: true,
      count: records.length,
    })
    set.status = 200
    return { records, count: records.length }
  })
  .delete('/api/org/:auth0Id/attendance', async ({ params, request, set }) => {
    const { auth0Id } = params
    const url = new URL(request.url)
    const studentId = url.searchParams.get('studentId')
    const sessionDate = url.searchParams.get('date')
    if (!isUuid(studentId) || !sessionDate || !isCalendarDate(sessionDate)) {
      return badRequest(set, 'Missing or invalid studentId or date')
    }
    const student = await getStudent(auth0Id, studentId)
    if (!student) {
      set.status = 404
      return buildError('NOT_FOUND', 'Student not found in this organization', false)
    }
    if (serviceGuardEnabled()) {
      const caller = await resolveCaller(auth0Id, request)
      if (
        !caller.studentScope.all &&
        !(student.team_id && caller.studentScope.teamIds.includes(student.team_id))
      ) {
        set.status = 404
        return buildError('NOT_FOUND', 'Student not found in this organization', false)
      }
      const decision = caller.decide('attendance.mark', { teamId: student.team_id })
      if (!decision.allow) {
        set.status = 403
        return buildError('FORBIDDEN', decision.reasons.at(-1) ?? 'Not allowed', false)
      }
    }
    const deleted = await deleteAttendance(auth0Id, studentId, sessionDate)
    if (!deleted) {
      set.status = 404
      return buildError('NOT_FOUND', 'Attendance record not found', false)
    }
    auditOrg(request, auth0Id)('attendance.deleted', 'attendance', null, {
      student_id: studentId,
      session_date: sessionDate,
    })
    set.status = 200
    return { deleted: true }
  })
