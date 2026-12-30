import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { competeRoute } from '../src/routes/org/compete'
import { reportsRoute } from '../src/routes/org/reports'
import { studentsRoute } from '../src/routes/org/students'
import { authRoute } from '../src/routes/auth'
import { chatRoute } from '../src/routes/chat'
import {
  canAccessTeam,
  canSeeTeam,
  decide,
  hasPermission,
  parseGrants,
  resolveStudentScope,
  type Grant,
  type Permission,
} from '../src/lib/permissions'
import type { Caller } from '../src/lib/caller'
import type { OrgMemberRole } from '../src/lib/orgMembers'
import { buildError } from '../src/lib/errors'

const TEST_SERVICE_TOKEN = 'test-service-token'
const ORG = 'auth0|org-owner'

const headersFor = (auth0Id: string) => ({
  'x-service-token': TEST_SERVICE_TOKEN,
  'x-verified-auth0-id': auth0Id,
})

const makeCaller = (opts: {
  verified: string | null
  role: OrgMemberRole | null
  teamIds?: string[]
  grants?: Grant[]
  orgId?: string
}): Caller => {
  const orgId = opts.orgId ?? ORG
  const teamIds = opts.teamIds ?? []
  const grants = opts.grants ?? []
  const role = opts.role
  return {
    verified: opts.verified,
    orgId,
    role,
    grants,
    teamIds,
    studentScope: resolveStudentScope(role, teamIds),
    can: (permission: Permission) => hasPermission(role, permission, grants),
    decide: (permission: Permission, resource = {}) =>
      decide(
        {
          actorId: opts.verified ?? '',
          orgId,
          role,
          teamIds,
          grants,
        },
        permission,
        { orgId, ...resource },
      ),
    canAccessTeam: (teamId: string) => canAccessTeam(role, teamIds, teamId),
    canSeeTeam: (teamId: string) => canSeeTeam(role, teamIds, teamId),
  }
}

const ownerCaller = (verified = ORG) =>
  makeCaller({ verified, role: 'owner', teamIds: [], grants: [] })
const coachCaller = (verified: string, teamIds: string[]) =>
  makeCaller({ verified, role: 'head_coach', teamIds, grants: parseGrants([]) })

describe('read-scope and chat-clear regression', () => {
  const prevToken = process.env.SERVICE_TOKEN
  beforeEach(() => {
    // Disable serviceGuard DB membership lookup for cross-account scope tests.
    // Route logic is exercised via injected deps; identity boundary is covered elsewhere.
    delete process.env.SERVICE_TOKEN
  })
  afterEach(() => {
    if (prevToken === undefined) delete process.env.SERVICE_TOKEN
    else process.env.SERVICE_TOKEN = prevToken
  })

  describe('compete matches GET scope', () => {
    test('team-scoped coach gets only scoped team matches', async () => {
      let capturedOpts: unknown = null
      const app = competeRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        listMatches: async (_auth0Id, opts) => {
          capturedOpts = opts
          return [
            {
              id: 'm1',
              org_auth0_id: ORG,
              team_id: 'team-a',
              season_id: null,
              opponent: 'Rivals',
              match_on: '2026-11-01',
              location: null,
              result: null,
              created_at: '2026-01-01T00:00:00Z',
            },
          ] as never
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/matches`, {
          headers: headersFor('auth0|coach-1'),
        }),
      )

      expect(res.status).toBe(200)
      const body = (await res.json()) as { matches: Array<{ team_id: string }> }
      expect(body.matches).toHaveLength(1)
      expect(body.matches[0].team_id).toBe('team-a')
      expect(capturedOpts).toMatchObject({ scopeTeamIds: ['team-a'] })
    })

    test('owner gets all matches (no team scope filter)', async () => {
      let capturedOpts: unknown = null
      const app = competeRoute({
        resolveCaller: async () => ownerCaller(),
        listMatches: async (_auth0Id, opts) => {
          capturedOpts = opts
          return [
            { id: 'm1', team_id: 'team-a' },
            { id: 'm2', team_id: 'team-b' },
            { id: 'm3', team_id: null },
          ] as never
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/matches`, {
          headers: headersFor(ORG),
        }),
      )

      expect(res.status).toBe(200)
      const body = (await res.json()) as { matches: unknown[] }
      expect(body.matches).toHaveLength(3)
      expect(capturedOpts).toMatchObject({ scopeTeamIds: null })
    })
  })

  describe('compete match DELETE out-of-scope', () => {
    test('returns 404 (no existence leak) for out-of-scope team match', async () => {
      let deleted = false
      const app = competeRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        getMatch: async () =>
          ({
            id: '11111111-1111-1111-1111-111111111111',
            org_auth0_id: ORG,
            team_id: 'team-b',
            season_id: null,
            opponent: 'Secret',
            match_on: null,
            location: null,
            result: null,
            created_at: '2026-01-01T00:00:00Z',
          }) as never,
        deleteMatch: async () => {
          deleted = true
          return true
        },
      })

      const res = await app.handle(
        new Request(
          `http://localhost/api/org/${encodeURIComponent(ORG)}/matches/11111111-1111-1111-1111-111111111111`,
          { method: 'DELETE', headers: headersFor('auth0|coach-1') },
        ),
      )

      expect(res.status).toBe(404)
      expect((await res.json()) as { code: string }).toMatchObject({ code: 'NOT_FOUND' })
      expect(deleted).toBe(false)
    })

    test('returns 404 (no existence leak) for null-team match for scoped coach', async () => {
      let deleted = false
      const app = competeRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        getMatch: async () =>
          ({
            id: '22222222-2222-2222-2222-222222222222',
            org_auth0_id: ORG,
            team_id: null,
            season_id: null,
            opponent: 'Org-wide',
            match_on: null,
            location: null,
            result: null,
            created_at: '2026-01-01T00:00:00Z',
          }) as never,
        deleteMatch: async () => {
          deleted = true
          return true
        },
      })

      const res = await app.handle(
        new Request(
          `http://localhost/api/org/${encodeURIComponent(ORG)}/matches/22222222-2222-2222-2222-222222222222`,
          { method: 'DELETE', headers: headersFor('auth0|coach-1') },
        ),
      )

      expect(res.status).toBe(404)
      expect(deleted).toBe(false)
    })
  })

  describe('students sports GET scope', () => {
    test('passes caller studentScope to listStudentSports', async () => {
      let capturedScope: unknown = null
      const caller = coachCaller('auth0|coach-1', ['team-a'])
      const app = studentsRoute({
        authorizeOrg: async () => ({ ok: true, caller }) as never,
        listStudentSports: async (_auth0Id, scope) => {
          capturedScope = scope
          return ['tennis']
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/students/sports`, {
          headers: headersFor('auth0|coach-1'),
        }),
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ sports: ['tennis'] })
      expect(capturedScope).toEqual({ all: false, teamIds: ['team-a'] })
    })

    test('owner scope is passed through as all', async () => {
      let capturedScope: unknown = null
      const caller = ownerCaller()
      const app = studentsRoute({
        authorizeOrg: async () => ({ ok: true, caller }) as never,
        listStudentSports: async (_auth0Id, scope) => {
          capturedScope = scope
          return ['tennis', 'swim']
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/students/sports`, {
          headers: headersFor(ORG),
        }),
      )

      expect(res.status).toBe(200)
      expect(capturedScope).toEqual({ all: true })
    })
  })

  describe('report DELETE/PUT out-of-scope', () => {
    const reportId = '33333333-3333-3333-3333-333333333333'
    const baseReport = {
      id: reportId,
      auth0_id: ORG,
      student_id: 'stu-1',
      report_type: 'progress',
      title: 'R',
      period_start: null,
      period_end: null,
      content_json: {},
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }

    test('DELETE returns 404 for org-wide report for scoped coach', async () => {
      let deleted = false
      const app = reportsRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        getReport: async () => ({ ...baseReport, student_id: null }) as never,
        deleteReport: async () => {
          deleted = true
          return true
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/reports/${reportId}`, {
          method: 'DELETE',
          headers: headersFor('auth0|coach-1'),
        }),
      )

      expect(res.status).toBe(404)
      expect((await res.json()) as { code: string }).toMatchObject({ code: 'NOT_FOUND' })
      expect(deleted).toBe(false)
    })

    test('DELETE returns 404 for out-of-scope student report for scoped coach', async () => {
      let deleted = false
      const app = reportsRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        getReport: async () => ({ ...baseReport, student_id: 'stu-other' }) as never,
        getStudent: async () => ({ id: 'stu-other', team_id: 'team-b' }) as never,
        deleteReport: async () => {
          deleted = true
          return true
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/reports/${reportId}`, {
          method: 'DELETE',
          headers: headersFor('auth0|coach-1'),
        }),
      )

      expect(res.status).toBe(404)
      expect(deleted).toBe(false)
    })

    test('PUT returns 404 for org-wide report for scoped coach', async () => {
      let updated = false
      const app = reportsRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        getReport: async () => ({ ...baseReport, student_id: null }) as never,
        updateReportRecord: async () => {
          updated = true
          return baseReport as never
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/reports/${reportId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...headersFor('auth0|coach-1') },
          body: JSON.stringify({ title: 'x' }),
        }),
      )

      expect(res.status).toBe(404)
      expect(updated).toBe(false)
    })

    test('PUT returns 404 for out-of-scope student report for scoped coach', async () => {
      let updated = false
      const app = reportsRoute({
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        getReport: async () => ({ ...baseReport, student_id: 'stu-other' }) as never,
        getStudent: async () => ({ id: 'stu-other', team_id: 'team-b' }) as never,
        updateReportRecord: async () => {
          updated = true
          return baseReport as never
        },
      })

      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/reports/${reportId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...headersFor('auth0|coach-1') },
          body: JSON.stringify({ title: 'x' }),
        }),
      )

      expect(res.status).toBe(404)
      expect(updated).toBe(false)
    })
  })

  describe('auth chat DELETE', () => {
    test('clears only target owner messages and returns {deleted}', async () => {
      const calls: Array<{ jobId: string; auth0Id: string }> = []
      const app = authRoute({
        resolveCaller: async () => ownerCaller(ORG),
        deleteChatMessages: async (jobId, auth0Id) => {
          calls.push({ jobId, auth0Id })
          return 3
        },
      })

      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-123/chat`,
          { method: 'DELETE', headers: headersFor(ORG) },
        ),
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ deleted: 3 })
      expect(calls).toEqual([{ jobId: 'job-123', auth0Id: ORG }])
    })

    test('allows authorized member through same auth/permission path', async () => {
      let called = false
      const app = authRoute({
        // head_coach has analysis.read, which this route requires.
        resolveCaller: async () => coachCaller('auth0|coach-1', ['team-a']),
        deleteChatMessages: async () => {
          called = true
          return 1
        },
      })

      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-123/chat`,
          { method: 'DELETE', headers: headersFor('auth0|coach-1') },
        ),
      )

      expect(res.status).toBe(200)
      expect(called).toBe(true)
    })

    test('denies non-member without permission', async () => {
      let called = false
      const app = authRoute({
        resolveCaller: async () => makeCaller({ verified: 'auth0|stranger', role: null }),
        deleteChatMessages: async () => {
          called = true
          return 1
        },
      })

      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-123/chat`,
          { method: 'DELETE', headers: headersFor('auth0|stranger') },
        ),
      )

      expect(res.status).toBe(403)
      expect(called).toBe(false)
    })
  })

  describe('capability conversation DELETE', () => {
    test('requires resolved job access and clears owner-scoped conversation', async () => {
      const calls: Array<{ jobId: string; owner: string }> = []
      const app = chatRoute({
        resolveJobRoute: async (jobId, _request, _set) => ({
          ok: true,
          serverJob: { id: jobId } as never,
          callerSub: 'auth0|user-1',
        }),
        deleteChatMessages: async (jobId, owner) => {
          calls.push({ jobId, owner })
          return 2
        },
      })

      const res = await app.handle(
        new Request('http://localhost/api/conversation/job-abc', { method: 'DELETE' }),
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ deleted: 2 })
      expect(calls).toEqual([{ jobId: 'job-abc', owner: 'auth0|user-1' }])
    })

    test('returns access error when job access is not resolved', async () => {
      let called = false
      const app = chatRoute({
        resolveJobRoute: async (_jobId, _request, set) => {
          set.status = 403
          return {
            ok: false,
            status: 403,
            body: buildError('FORBIDDEN', 'Not allowed', false),
          }
        },
        deleteChatMessages: async () => {
          called = true
          return 1
        },
      })

      const res = await app.handle(
        new Request('http://localhost/api/conversation/job-abc', { method: 'DELETE' }),
      )

      expect(res.status).toBe(403)
      expect((await res.json()) as { code: string }).toMatchObject({ code: 'FORBIDDEN' })
      expect(called).toBe(false)
    })

    test('scopes anonymous/bearer conversation by ANONYMOUS sentinel when no callerSub', async () => {
      const calls: Array<{ jobId: string; owner: string }> = []
      const app = chatRoute({
        resolveJobRoute: async (jobId) => ({
          ok: true,
          serverJob: { id: jobId } as never,
          callerSub: null,
        }),
        deleteChatMessages: async (jobId, owner) => {
          calls.push({ jobId, owner })
          return 1
        },
      })

      const res = await app.handle(
        new Request('http://localhost/api/conversation/job-abc', { method: 'DELETE' }),
      )

      expect(res.status).toBe(200)
      expect(calls).toEqual([{ jobId: 'job-abc', owner: 'anonymous' }])
    })
  })
})

describe('football demonstration match linking', () => {
  const id = '11111111-1111-1111-1111-111111111111'
  const teamId = '22222222-2222-2222-2222-222222222222'
  const previous = process.env.SERVICE_TOKEN
  beforeEach(() => {
    delete process.env.SERVICE_TOKEN
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.SERVICE_TOKEN
    else process.env.SERVICE_TOKEN = previous
  })
  for (const [role, scoped, expected] of [
    ['owner', false, 200],
    ['head_coach', true, 200],
    ['head_coach', false, 404],
    ['junior_coach', true, 403],
    ['player', true, 404],
  ] as const) {
    test(`${role}, assigned team ${scoped}: HTTP ${expected}`, async () => {
      const match = {
        id,
        org_auth0_id: ORG,
        team_id: teamId,
        season_id: null,
        opponent: 'Demo',
        match_on: null,
        location: null,
        result: null,
        created_at: '2026-01-01T00:00:00Z',
      }
      let calls = 0
      const app = competeRoute({
        resolveCaller: async () =>
          makeCaller({ verified: ORG, role, teamIds: scoped ? [teamId] : [] }),
        getMatch: async () => match,
        setMatchDemoFixture: async (org, matchId, team, fixture) => {
          expect([org, matchId, team, fixture]).toEqual([ORG, id, teamId, 'football-receptions-v1'])
          calls++
          return { ...match, demo_fixture_id: fixture }
        },
      })
      const response = await app.handle(
        new Request(
          `http://localhost/api/org/${encodeURIComponent(ORG)}/matches/${id}/demo-fixture`,
          {
            method: 'PATCH',
            headers: { ...headersFor(ORG), 'content-type': 'application/json' },
            body: JSON.stringify({ fixture_id: 'football-receptions-v1' }),
          },
        ),
      )
      expect(response.status).toBe(expected)
      expect(calls).toBe(expected === 200 ? 1 : 0)
    })
  }
})
