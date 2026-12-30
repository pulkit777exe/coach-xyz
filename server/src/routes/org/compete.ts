import {
  createMatch as defaultCreateMatch,
  createSeason as defaultCreateSeason,
  deleteMatch as defaultDeleteMatch,
  deleteSeason as defaultDeleteSeason,
  getMatch as defaultGetMatch,
  getSeason as defaultGetSeason,
  listMatches as defaultListMatches,
  listSeasons as defaultListSeasons,
  setMatchDemoFixture as defaultSetMatchDemoFixture,
} from '../../lib/orgRoster'
import { isCalendarDate } from '../../lib/orgValidate'
import { getTeam as defaultGetTeam } from '../../lib/teams'
import { resolveCaller as defaultResolveCaller } from '../../lib/caller'
import { UUID_RE } from './shared'
import { badRequest, buildError } from '../../lib/errors'
import { auditOrg } from '../../lib/orgRoute'
import { serviceGuard } from '../../lib/serviceGuard'
import { Elysia } from 'elysia'

export type CompeteRouteDeps = {
  resolveCaller?: typeof defaultResolveCaller
  listSeasons?: typeof defaultListSeasons
  createSeason?: typeof defaultCreateSeason
  getSeason?: typeof defaultGetSeason
  deleteSeason?: typeof defaultDeleteSeason
  listMatches?: typeof defaultListMatches
  createMatch?: typeof defaultCreateMatch
  getMatch?: typeof defaultGetMatch
  deleteMatch?: typeof defaultDeleteMatch
  getTeam?: typeof defaultGetTeam
  setMatchDemoFixture?: typeof defaultSetMatchDemoFixture
}

export const competeRoute = (deps: CompeteRouteDeps = {}) => {
  const resolveCaller = deps.resolveCaller ?? defaultResolveCaller
  const listSeasons = deps.listSeasons ?? defaultListSeasons
  const createSeason = deps.createSeason ?? defaultCreateSeason
  const getSeason = deps.getSeason ?? defaultGetSeason
  const deleteSeason = deps.deleteSeason ?? defaultDeleteSeason
  const listMatches = deps.listMatches ?? defaultListMatches
  const createMatch = deps.createMatch ?? defaultCreateMatch
  const getMatch = deps.getMatch ?? defaultGetMatch
  const deleteMatch = deps.deleteMatch ?? defaultDeleteMatch
  const getTeam = deps.getTeam ?? defaultGetTeam
  const setMatchDemoFixture = deps.setMatchDemoFixture ?? defaultSetMatchDemoFixture

  return (
    new Elysia()
      .use(serviceGuard)
      // ── Seasons & matches ────────────────────────────────────────────────
      .get('/api/org/:auth0Id/seasons', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const caller = await resolveCaller(auth0Id, request)
        if (!caller.can('team.read')) {
          set.status = 403
          return buildError('FORBIDDEN', 'Reading seasons requires team.read', false)
        }
        // Seasons are org-wide metadata with no team_id; readable by any team.read
        // caller (same rationale as org-wide schedule events with team_id null).
        set.status = 200
        return { seasons: await listSeasons(auth0Id) }
      })
      .post('/api/org/:auth0Id/seasons', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const caller = await resolveCaller(auth0Id, request)
        const decision = caller.decide('team.manage')
        if (!decision.allow) {
          set.status = 403
          return buildError(
            'FORBIDDEN',
            decision.reasons.at(-1) ?? 'Managing seasons requires team.manage',
            false,
          )
        }
        const raw = (body ?? {}) as Record<string, unknown>
        if (
          raw.starts_on !== undefined &&
          raw.starts_on !== null &&
          !isCalendarDate(raw.starts_on)
        ) {
          return badRequest(set, 'starts_on must be YYYY-MM-DD')
        }
        if (raw.ends_on !== undefined && raw.ends_on !== null && !isCalendarDate(raw.ends_on)) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'ends_on must be YYYY-MM-DD', false)
        }
        const season = await createSeason(auth0Id, {
          name: typeof raw.name === 'string' ? raw.name : '',
          starts_on: typeof raw.starts_on === 'string' ? raw.starts_on : null,
          ends_on: typeof raw.ends_on === 'string' ? raw.ends_on : null,
        })
        if (!season) {
          return badRequest(set, 'name is required')
        }
        auditOrg(request, auth0Id)('season.created', 'season', season.id)
        set.status = 201
        return { season }
      })
      .delete('/api/org/:auth0Id/seasons/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        if (!auth0Id || !id || !UUID_RE.test(id)) {
          return badRequest(set, 'Invalid season id')
        }
        const season = await getSeason(auth0Id, id)
        if (!season) {
          set.status = 404
          return buildError('NOT_FOUND', 'Season not found', false)
        }
        const caller = await resolveCaller(auth0Id, request)
        const decision = caller.decide('team.manage')
        if (!decision.allow) {
          set.status = 403
          return buildError(
            'FORBIDDEN',
            decision.reasons.at(-1) ?? 'Managing seasons requires team.manage',
            false,
          )
        }
        const removed = await deleteSeason(auth0Id, id)
        if (!removed) {
          set.status = 404
          return buildError('NOT_FOUND', 'Season not found', false)
        }
        auditOrg(request, auth0Id)('season.deleted', 'season', id)
        set.status = 200
        return { deleted: true }
      })
      .get('/api/org/:auth0Id/matches', async ({ params, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const url = new URL(request.url)
        const pickId = (v: string | null) => (v && UUID_RE.test(v) ? v : null)
        const caller = await resolveCaller(auth0Id, request)
        if (!caller.can('team.read')) {
          set.status = 403
          return buildError('FORBIDDEN', 'Reading matches requires team.read', false)
        }
        const scopeTeamIds = caller.role === 'owner' ? null : caller.teamIds
        set.status = 200
        return {
          matches: await listMatches(auth0Id, {
            teamId: pickId(url.searchParams.get('team_id')),
            seasonId: pickId(url.searchParams.get('season_id')),
            scopeTeamIds,
          }),
        }
      })
      .post('/api/org/:auth0Id/matches', async ({ params, body, request, set }) => {
        const { auth0Id } = params
        if (!auth0Id) {
          return badRequest(set, 'Missing auth0Id parameter')
        }
        const raw = (body ?? {}) as Record<string, unknown>
        const pickId = (v: unknown) => (typeof v === 'string' && UUID_RE.test(v) ? v : null)
        if (raw.match_on !== undefined && raw.match_on !== null && !isCalendarDate(raw.match_on)) {
          return badRequest(set, 'match_on must be YYYY-MM-DD')
        }
        const teamId = pickId(raw.team_id)
        if (teamId && !(await getTeam(auth0Id, teamId))) {
          set.status = 400
          return buildError('INVALID_REQUEST', 'team not found in this organization', false)
        }
        const caller = await resolveCaller(auth0Id, request)
        const decision = caller.decide('team.manage', { teamId })
        if (!decision.allow) {
          set.status = 403
          return buildError(
            'FORBIDDEN',
            decision.reasons.at(-1) ?? 'Managing matches requires team.manage',
            false,
          )
        }
        const match = await createMatch(auth0Id, {
          team_id: teamId,
          season_id: pickId(raw.season_id),
          opponent: typeof raw.opponent === 'string' ? raw.opponent : null,
          match_on: typeof raw.match_on === 'string' ? raw.match_on : null,
          location: typeof raw.location === 'string' ? raw.location : null,
          result: typeof raw.result === 'string' ? raw.result : null,
        })
        if (!match) {
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Could not create match', true)
        }
        auditOrg(request, auth0Id)('match.created', 'match', match.id, { team_id: match.team_id })
        set.status = 201
        return { match }
      })
      .patch(
        '/api/org/:auth0Id/matches/:id/demo-fixture',
        async ({ params, body, request, set }) => {
          const { auth0Id, id } = params
          if (!auth0Id || !UUID_RE.test(id)) return badRequest(set, 'Invalid match id')
          const fixtureId = (body as { fixture_id?: unknown } | null)?.fixture_id
          if (fixtureId !== null && fixtureId !== 'football-receptions-v1') {
            return badRequest(set, 'Choose the supported demonstration fixture or null')
          }
          const caller = await resolveCaller(auth0Id, request)
          const match = await getMatch(auth0Id, id)
          if (!match?.team_id || !caller.canAccessTeam(match.team_id)) {
            set.status = 404
            return buildError('NOT_FOUND', 'Match not found', false)
          }
          if (!caller.decide('team.manage', { teamId: match.team_id }).allow) {
            set.status = 403
            return buildError('FORBIDDEN', 'Managing match links requires team.manage', false)
          }
          const updated = await setMatchDemoFixture(auth0Id, id, match.team_id, fixtureId)
          if (!updated) {
            set.status = 409
            return buildError(
              'INVALID_REQUEST',
              'Link requires an existing football team match',
              false,
            )
          }
          auditOrg(request, auth0Id)('match.updated', 'match', id, {
            fixture_id: fixtureId,
          })
          return { match: updated }
        },
      )
      .delete('/api/org/:auth0Id/matches/:id', async ({ params, request, set }) => {
        const { auth0Id, id } = params
        if (!auth0Id || !id || !UUID_RE.test(id)) {
          return badRequest(set, 'Invalid match id')
        }
        const match = await getMatch(auth0Id, id)
        if (!match) {
          set.status = 404
          return buildError('NOT_FOUND', 'Match not found', false)
        }
        const caller = await resolveCaller(auth0Id, request)
        if (caller.role !== 'owner' && !(match.team_id && caller.canAccessTeam(match.team_id))) {
          set.status = 404
          return buildError('NOT_FOUND', 'Match not found', false)
        }
        const decision = caller.decide('team.manage', { teamId: match.team_id })
        if (!decision.allow) {
          set.status = 403
          return buildError(
            'FORBIDDEN',
            decision.reasons.at(-1) ?? 'Managing matches requires team.manage',
            false,
          )
        }
        const removed = await deleteMatch(auth0Id, id)
        if (!removed) {
          set.status = 404
          return buildError('NOT_FOUND', 'Match not found', false)
        }
        auditOrg(request, auth0Id)('match.deleted', 'match', id, { team_id: match.team_id })
        set.status = 200
        return { deleted: true }
      })
  )
}

export default competeRoute()
