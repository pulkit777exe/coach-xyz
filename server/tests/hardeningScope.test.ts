import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { authRoute } from '../src/routes/auth'
import { orgShareRoute } from '../src/routes/share'
import {
  createShareTokenStore,
  type KeyValueLike,
  type ShareTokenRecord,
} from '../src/lib/shareTokens'
import {
  canAccessTeam,
  canSeeTeam,
  decide,
  hasPermission,
  resolveStudentScope,
  type Grant,
  type Permission,
} from '../src/lib/permissions'
import type { Caller } from '../src/lib/caller'
import type { OrgMemberRole } from '../src/lib/orgMembers'
import type { DashboardAnalysis } from '../src/lib/analyses'

function memoryClient(): KeyValueLike & { map: Map<string, ShareTokenRecord> } {
  const map = new Map<string, ShareTokenRecord>()
  return {
    map,
    async get(key) {
      return map.get(key) ?? null
    },
    async set(key, value) {
      map.set(key, value as ShareTokenRecord)
    },
    async del(key) {
      map.delete(key)
      return 1
    },
  }
}

const ORG = 'auth0|org-owner'
const TEST_SERVICE_TOKEN = 'test-service-token'
const headersFor = (auth0Id: string) => ({
  'x-service-token': TEST_SERVICE_TOKEN,
  'x-verified-auth0-id': auth0Id,
  'content-type': 'application/json',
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
      decide({ actorId: opts.verified ?? '', orgId, role, teamIds, grants }, permission, {
        orgId,
        ...resource,
      }),
    canAccessTeam: (teamId: string) => canAccessTeam(role, teamIds, teamId),
    canSeeTeam: (teamId: string) => canSeeTeam(role, teamIds, teamId),
  }
}

const scopedCoach = () =>
  makeCaller({ verified: 'auth0|coach-1', role: 'head_coach', teamIds: ['team-a'] })

const FAKE_ANALYSIS: DashboardAnalysis = {
  video_key: null,
  reanalyzed_from_job_id: null,
  analysis_kind: null,
  server_job_id: 'job-1',
  auth0_id: ORG,
  engine_job_id: 'eng-1',
  session_token: null,
  player_index: null,
  model: 'gemini-2.5-flash',
  stage: 6,
  stage_name: 'Complete',
  progress: 100,
  complete: false,
  video_ready: true,
  summary_json: {},
  error_code: null,
  error_message: null,
  requested_at: '2026-09-01T10:00:00.000Z',
  completed_at: null,
  download_count: 0,
  display_name: null,
  requested_by: null,
  file_name: null,
  file_size_bytes: null,
  player_count: 1,
  student_id: '11111111-1111-1111-1111-111111111111',
}

describe('hardening scope regressions', () => {
  const prevToken = process.env.SERVICE_TOKEN
  beforeEach(() => {
    process.env.SERVICE_TOKEN = TEST_SERVICE_TOKEN
  })
  afterEach(() => {
    if (prevToken === undefined) delete process.env.SERVICE_TOKEN
    else process.env.SERVICE_TOKEN = prevToken
  })

  describe('share scope', () => {
    test('denies mint when team-scoped caller cannot access linked student team', async () => {
      const app = orgShareRoute({
        store: createShareTokenStore(memoryClient()),
        getAnalysis: async () => FAKE_ANALYSIS,
        resolveCaller: async () => scopedCoach(),
        getStudent: async () => ({ id: FAKE_ANALYSIS.student_id, team_id: 'team-b' }) as never,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/org/${encodeURIComponent(ORG)}/analyses/job-1/share-token`,
          {
            method: 'POST',
            headers: headersFor(ORG),
          },
        ),
      )
      expect(res.status).toBe(404)
      expect((await res.json()) as { code: string }).toMatchObject({ code: 'NOT_FOUND' })
    })

    test('allows mint when team-scoped caller can access linked student team', async () => {
      const app = orgShareRoute({
        store: createShareTokenStore(memoryClient()),
        getAnalysis: async () => FAKE_ANALYSIS,
        resolveCaller: async () => scopedCoach(),
        getStudent: async () => ({ id: FAKE_ANALYSIS.student_id, team_id: 'team-a' }) as never,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/org/${encodeURIComponent(ORG)}/analyses/job-1/share-token`,
          {
            method: 'POST',
            headers: headersFor(ORG),
          },
        ),
      )
      expect(res.status).toBe(201)
      const body = (await res.json()) as { token: string }
      expect(typeof body.token).toBe('string')
    })
  })

  describe('findings scope', () => {
    test('GET findings returns 404 for out-of-scope student', async () => {
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getStudent: async () =>
          ({ id: '11111111-1111-1111-1111-111111111111', team_id: 'team-b' }) as never,
        getStudentFindings: async () => [{ id: 'f1' }] as never,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/findings?student_id=11111111-1111-1111-1111-111111111111`,
          { headers: headersFor(ORG) },
        ),
      )
      expect(res.status).toBe(404)
    })

    test('GET findings export returns 404 for out-of-scope student', async () => {
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getStudent: async () =>
          ({ id: '11111111-1111-1111-1111-111111111111', team_id: 'team-b' }) as never,
        getStudentFindings: async () => [{ id: 'f1' }] as never,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/findings/export?student_id=11111111-1111-1111-1111-111111111111`,
          { headers: headersFor(ORG) },
        ),
      )
      expect(res.status).toBe(404)
    })
  })

  describe('auth analysis mutation authz (A2: analysis.manage / analysis.delete)', () => {
    const analysis = {
      ...FAKE_ANALYSIS,
      complete: false,
      student_id: '11111111-1111-1111-1111-111111111111',
    }
    const completeAnalysis = { ...FAKE_ANALYSIS, complete: true, video_key: 'videos/test.mp4' }

    test('cancel returns 403 for head coach out of team scope (analysis.manage TEAM_GATED)', async () => {
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getUserAnalysisById: async () => analysis as never,
        getStudent: async () => ({ id: analysis.student_id, team_id: 'team-b' }) as never,
        cancelAnalysis: async () => 'engine-job-1',
        deliverCancellation: async () => undefined,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/cancel`,
          {
            method: 'POST',
            headers: headersFor(ORG),
          },
        ),
      )
      expect(res.status).toBe(403)
    })

    test('delete returns 403 for head coach out of team scope (analysis.delete TEAM_GATED)', async () => {
      let deleted = false
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getUserAnalysisById: async () => analysis as never,
        getStudent: async () => ({ id: analysis.student_id, team_id: 'team-b' }) as never,
        deliverCancellation: async () => undefined,
        deleteAnalysis: async () => {
          deleted = true
          return true
        },
      })
      const res = await app.handle(
        new Request(`http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`, {
          method: 'DELETE',
          headers: headersFor(ORG),
        }),
      )
      expect(res.status).toBe(403)
      expect(deleted).toBe(false)
    })

    test('patch display_name returns 403 for head coach out of team scope (analysis.manage TEAM_GATED)', async () => {
      let updated = false
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getUserAnalysisById: async () => analysis as never,
        getStudent: async () => ({ id: analysis.student_id, team_id: 'team-b' }) as never,
        updateAnalysisDisplayName: async () => {
          updated = true
          return analysis as never
        },
      })
      const res = await app.handle(
        new Request(`http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`, {
          method: 'PATCH',
          headers: headersFor(ORG),
          body: JSON.stringify({ display_name: 'Renamed' }),
        }),
      )
      expect(res.status).toBe(403)
      expect(updated).toBe(false)
    })

    test('reanalyze returns 403 for head coach out of team scope (analysis.manage TEAM_GATED)', async () => {
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getUserAnalysisById: async () => completeAnalysis as never,
        getStudent: async () => ({ id: analysis.student_id, team_id: 'team-b' }) as never,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/reanalyze`,
          {
            method: 'POST',
            headers: headersFor(ORG),
          },
        ),
      )
      expect(res.status).toBe(403)
    })

    test('cancel/delete/patch/reanalyze return 403 for junior coach (no analysis.manage/delete)', async () => {
      const junior = () =>
        makeCaller({ verified: 'auth0|junior-1', role: 'junior_coach', teamIds: ['team-a'] })
      for (const [label, req, deps] of [
        [
          'cancel',
          {
            method: 'POST',
            url: `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/cancel`,
          },
          {},
        ],
        [
          'delete',
          { method: 'DELETE', url: `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1` },
          {},
        ],
        [
          'patch',
          {
            method: 'PATCH',
            url: `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`,
            body: JSON.stringify({ display_name: 'x' }),
          },
          {},
        ],
        [
          'reanalyze',
          {
            method: 'POST',
            url: `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/reanalyze`,
          },
          {},
        ],
      ] as const) {
        const app = authRoute({
          resolveCaller: async () => junior(),
          getUserAnalysisById: async () =>
            (label === 'reanalyze' ? completeAnalysis : analysis) as never,
          getStudent: async () => ({ id: analysis.student_id, team_id: 'team-a' }) as never,
          cancelAnalysis: async () => 'engine-job-1',
          deliverCancellation: async () => undefined,
          deleteAnalysis: async () => true,
          updateAnalysisDisplayName: async () => analysis as never,
          ...deps,
        })
        const res = await app.handle(
          new Request(`http://localhost${req.url}`, {
            method: req.method,
            headers: headersFor(ORG),
            body: 'body' in req ? req.body : undefined,
          }),
        )
        expect(res.status, `expected ${label} to be 403 for junior coach`).toBe(403)
      }
    })

    test('cancel/delete/patch/reanalyze return 403 for player role', async () => {
      const player = () =>
        makeCaller({ verified: 'auth0|player-1', role: 'player', teamIds: ['team-a'] })
      for (const label of ['cancel', 'delete', 'patch', 'reanalyze'] as const) {
        const url =
          label === 'cancel'
            ? `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/cancel`
            : label === 'reanalyze'
              ? `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/reanalyze`
              : `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`
        const method = label === 'patch' ? 'PATCH' : label === 'delete' ? 'DELETE' : 'POST'
        const app = authRoute({
          resolveCaller: async () => player(),
          getUserAnalysisById: async () =>
            (label === 'reanalyze' ? completeAnalysis : analysis) as never,
          getStudent: async () => ({ id: analysis.student_id, team_id: 'team-a' }) as never,
          cancelAnalysis: async () => 'engine-job-1',
          deliverCancellation: async () => undefined,
          deleteAnalysis: async () => true,
          updateAnalysisDisplayName: async () => analysis as never,
        })
        const res = await app.handle(
          new Request(`http://localhost${url}`, {
            method,
            headers: headersFor(ORG),
            body: label === 'patch' ? JSON.stringify({ display_name: 'x' }) : undefined,
          }),
        )
        expect(res.status, `expected ${label} to be 403 for player`).toBe(403)
      }
    })

    test('head coach is denied on unlinked analysis (missing team scope, fail-closed)', async () => {
      const unlinked = { ...analysis, student_id: null }
      const unlinkedComplete = { ...completeAnalysis, student_id: null }
      for (const label of ['cancel', 'delete', 'patch', 'reanalyze'] as const) {
        const url =
          label === 'cancel'
            ? `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/cancel`
            : label === 'reanalyze'
              ? `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/reanalyze`
              : `/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`
        const method = label === 'patch' ? 'PATCH' : label === 'delete' ? 'DELETE' : 'POST'
        const app = authRoute({
          resolveCaller: async () => scopedCoach(),
          getUserAnalysisById: async () =>
            (label === 'reanalyze' ? unlinkedComplete : unlinked) as never,
          getStudent: async () => null as never,
          cancelAnalysis: async () => 'engine-job-1',
          deliverCancellation: async () => undefined,
          deleteAnalysis: async () => true,
          updateAnalysisDisplayName: async () => unlinked as never,
        })
        const res = await app.handle(
          new Request(`http://localhost${url}`, {
            method,
            headers: headersFor(ORG),
            body: label === 'patch' ? JSON.stringify({ display_name: 'x' }) : undefined,
          }),
        )
        expect(res.status, `expected ${label} to be 403 for unlinked analysis`).toBe(403)
      }
    })

    test('org owner (self, verified==auth0Id) can mutate unlinked analysis via self-owner bypass', async () => {
      const unlinked = { ...analysis, student_id: null }
      const ownerCaller = () =>
        makeCaller({ verified: ORG, role: 'owner', teamIds: [], orgId: ORG })
      // patch
      const patchApp = authRoute({
        resolveCaller: async () => ownerCaller(),
        getUserAnalysisById: async () => unlinked as never,
        getStudent: async () => null as never,
        updateAnalysisDisplayName: async () => ({ ...unlinked, display_name: 'Renamed' }) as never,
      })
      const patchRes = await patchApp.handle(
        new Request(`http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`, {
          method: 'PATCH',
          headers: headersFor(ORG),
          body: JSON.stringify({ display_name: 'Renamed' }),
        }),
      )
      expect(patchRes.status).toBe(200)

      // delete
      const deleteApp = authRoute({
        resolveCaller: async () => ownerCaller(),
        getUserAnalysisById: async () => unlinked as never,
        getStudent: async () => null as never,
        deliverCancellation: async () => undefined,
        deleteAnalysis: async () => true,
      })
      const delRes = await deleteApp.handle(
        new Request(`http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`, {
          method: 'DELETE',
          headers: headersFor(ORG),
        }),
      )
      expect(delRes.status).toBe(200)
    })
  })

  describe('share revoke scope', () => {
    test('denies revoke when team-scoped caller cannot access linked analysis', async () => {
      const store = createShareTokenStore(memoryClient())
      const { token } = await store.createShareToken({
        auth0_id: ORG,
        server_job_id: FAKE_ANALYSIS.server_job_id,
      })
      const app = orgShareRoute({
        store,
        getAnalysis: async () => FAKE_ANALYSIS,
        resolveCaller: async () => scopedCoach(),
        getStudent: async () => ({ id: FAKE_ANALYSIS.student_id, team_id: 'team-b' }) as never,
      })
      const res = await app.handle(
        new Request(`http://localhost/api/org/${encodeURIComponent(ORG)}/share-tokens/${token}`, {
          method: 'DELETE',
          headers: headersFor(ORG),
        }),
      )
      expect(res.status).toBe(404)
      expect(await store.getShareToken(token)).not.toBeNull()
    })
  })

  describe('findings export allowed scope', () => {
    test('returns CSV for in-scope student', async () => {
      const app = authRoute({
        resolveCaller: async () => scopedCoach(),
        getStudent: async () =>
          ({ id: '11111111-1111-1111-1111-111111111111', team_id: 'team-a' }) as never,
        getStudentFindings: async () => [{ id: 'f1' }] as never,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/findings/export?student_id=11111111-1111-1111-1111-111111111111`,
          { headers: headersFor(ORG) },
        ),
      )
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/csv')
    })
  })

  describe('auth analysis mutation delegated allow (A2)', () => {
    const analysis = {
      ...FAKE_ANALYSIS,
      complete: false,
      student_id: '11111111-1111-1111-1111-111111111111',
    }
    test('cancel allows in-scope head coach with analysis.manage', async () => {
      const app = authRoute({
        resolveCaller: async () =>
          makeCaller({ verified: 'auth0|coach-1', role: 'head_coach', teamIds: ['team-a'] }),
        getUserAnalysisById: async () => analysis as never,
        getStudent: async () => ({ id: analysis.student_id, team_id: 'team-a' }) as never,
        cancelAnalysis: async () => 'engine-job-1',
        deliverCancellation: async () => undefined,
      })
      const res = await app.handle(
        new Request(
          `http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1/cancel`,
          {
            method: 'POST',
            headers: headersFor(ORG),
          },
        ),
      )
      expect(res.status).toBe(200)
      expect((await res.json()) as { cancelled: boolean }).toMatchObject({ cancelled: true })
    })

    test('delete allows in-scope head coach with analysis.delete', async () => {
      const app = authRoute({
        resolveCaller: async () =>
          makeCaller({ verified: 'auth0|coach-1', role: 'head_coach', teamIds: ['team-a'] }),
        getUserAnalysisById: async () => analysis as never,
        getStudent: async () => ({ id: analysis.student_id, team_id: 'team-a' }) as never,
        deliverCancellation: async () => undefined,
        deleteAnalysis: async () => true,
      })
      const res = await app.handle(
        new Request(`http://localhost/api/auth/user/${encodeURIComponent(ORG)}/analyses/job-1`, {
          method: 'DELETE',
          headers: headersFor(ORG),
        }),
      )
      expect(res.status).toBe(200)
      expect((await res.json()) as { deleted: boolean }).toMatchObject({ deleted: true })
    })
  })
})
