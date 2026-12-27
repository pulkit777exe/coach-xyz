import {
  createScheduleEvent,
  deleteScheduleEvent,
  getScheduleEvent,
  listSchedule,
  updateScheduleEvent,
} from '../../lib/orgAttendance'
import { isIsoDate } from '../../lib/orgValidate'
import { EVENT_STATUS_SET, EVENT_TYPE_SET, parseScheduleInput, resolveTeamId } from './shared'
import { badRequest, buildError } from '../../lib/errors'
import { serviceGuard } from '../../lib/serviceGuard'
import { auditOrg, authorizeOrg } from '../../lib/orgRoute'
import { Elysia } from 'elysia'

export default new Elysia()
  .use(serviceGuard)
  // ── Schedule ───────────────────────────────────────────────────────────────
  .get('/api/org/:auth0Id/schedule', async ({ params, request, set }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'team.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const events = await listSchedule(auth0Id, {
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
      scope: auth.caller.studentScope,
    })
    set.status = 200
    return { events }
  })
  .post('/api/org/:auth0Id/schedule', async ({ params, body, request, set }) => {
    const { auth0Id } = params
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return badRequest(set, 'Invalid request body.')
    const raw = body as Record<string, unknown>
    const team = await resolveTeamId(auth0Id, raw.team_id)
    if (!team.ok) return badRequest(set, team.error)

    const auth = await authorizeOrg(request, auth0Id, 'schedule.manage', {
      ...(team.teamId ? { teamId: team.teamId } : {}),
    })
    if (!auth.ok) {
      set.status = auth.status
      if (!team.teamId) {
        return buildError(
          'FORBIDDEN',
          'Team scope required for this action; team-scoped coaches must assign schedule events to a team',
          false,
        )
      }
      return auth.body
    }

    const input = parseScheduleInput(raw)
    input.team_id = team.teamId
    if (!input.title || typeof input.title !== 'string') {
      return badRequest(set, 'Missing required field: title')
    }
    if (!input.starts_at || !isIsoDate(input.starts_at)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'starts_at must be a valid ISO datetime', false)
    }
    if (input.event_type !== undefined && !EVENT_TYPE_SET.has(input.event_type as string)) {
      return badRequest(set, `event_type must be one of ${[...EVENT_TYPE_SET].join(', ')}`)
    }
    if (input.status !== undefined && !EVENT_STATUS_SET.has(input.status as string)) {
      return badRequest(set, `status must be one of ${[...EVENT_STATUS_SET].join(', ')}`)
    }
    if (input.ends_at !== undefined && input.ends_at !== null && !isIsoDate(input.ends_at)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'ends_at must be a valid ISO datetime', false)
    }

    const event = await createScheduleEvent(auth0Id, input)
    if (!event) {
      set.status = 500
      return buildError('INTERNAL_ERROR', 'Failed to create schedule event', true)
    }
    auditOrg(request, auth0Id)('schedule.created', 'schedule_event', event.id, {
      team_id: event.team_id,
    })
    set.status = 201
    return { event }
  })
  .put('/api/org/:auth0Id/schedule/:id', async ({ params, body, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id) {
      return badRequest(set, 'Missing required parameters')
    }
    const existing = await getScheduleEvent(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Schedule event not found', false)
    }
    const auth = await authorizeOrg(request, auth0Id, 'schedule.manage', {
      ...(existing.team_id ? { teamId: existing.team_id } : {}),
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }

    if (!body || typeof body !== 'object' || Array.isArray(body))
      return badRequest(set, 'Invalid request body.')
    const raw = body as Record<string, unknown>
    const input = parseScheduleInput(raw)
    if (raw.team_id !== undefined) {
      const team = await resolveTeamId(auth0Id, raw.team_id)
      if (!team.ok) return badRequest(set, team.error)
      if (team.teamId) {
        const targetAuth = await authorizeOrg(request, auth0Id, 'schedule.manage', {
          teamId: team.teamId,
        })
        if (!targetAuth.ok) {
          set.status = targetAuth.status
          return targetAuth.body
        }
      } else {
        // Moving to org-wide: only owner can manage org-wide events.
        const ownerAuth = await authorizeOrg(request, auth0Id, 'schedule.manage')
        if (!ownerAuth.ok) {
          set.status = 403
          return buildError(
            'FORBIDDEN',
            'Team scope required for this action; team-scoped coaches must assign schedule events to a team',
            false,
          )
        }
      }
      input.team_id = team.teamId
    }
    if (input.starts_at !== undefined && !isIsoDate(input.starts_at as string)) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'starts_at must be a valid ISO datetime', false)
    }
    if (input.event_type !== undefined && !EVENT_TYPE_SET.has(input.event_type as string)) {
      return badRequest(set, `event_type must be one of ${[...EVENT_TYPE_SET].join(', ')}`)
    }
    if (input.status !== undefined && !EVENT_STATUS_SET.has(input.status as string)) {
      set.status = 400
      return buildError(
        'INVALID_REQUEST',
        `status must be one of ${[...EVENT_STATUS_SET].join(', ')}`,
        false,
      )
    }
    if (
      input.ends_at !== undefined &&
      input.ends_at !== null &&
      !isIsoDate(input.ends_at as string)
    ) {
      set.status = 400
      return buildError('INVALID_REQUEST', 'ends_at must be a valid ISO datetime', false)
    }

    const event = await updateScheduleEvent(auth0Id, id, input)
    if (!event) {
      set.status = 404
      return buildError('NOT_FOUND', 'Schedule event not found', false)
    }
    auditOrg(request, auth0Id)('schedule.updated', 'schedule_event', event.id, {
      team_id: event.team_id,
    })
    set.status = 200
    return { event }
  })
  .delete('/api/org/:auth0Id/schedule/:id', async ({ params, request, set }) => {
    const { auth0Id, id } = params
    if (!auth0Id || !id) {
      return badRequest(set, 'Missing required parameters')
    }
    const existing = await getScheduleEvent(auth0Id, id)
    if (!existing) {
      set.status = 404
      return buildError('NOT_FOUND', 'Schedule event not found', false)
    }
    const auth = await authorizeOrg(request, auth0Id, 'schedule.manage', {
      ...(existing.team_id ? { teamId: existing.team_id } : {}),
    })
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const deleted = await deleteScheduleEvent(auth0Id, id)
    if (!deleted) {
      set.status = 404
      return buildError('NOT_FOUND', 'Schedule event not found', false)
    }
    auditOrg(request, auth0Id)('schedule.deleted', 'schedule_event', id, {
      team_id: existing.team_id,
    })
    set.status = 200
    return { deleted: true }
  })
