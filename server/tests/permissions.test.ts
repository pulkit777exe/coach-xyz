import { describe, expect, test } from 'bun:test'

import {
  PERMISSIONS,
  canAccessTeam,
  decide,
  hasPermission,
  maySeeMedical,
  redactWellness,
  resolveMedicalAccess,
  resolveStudentScope,
  type AccessSubject,
  type Grant,
  type Permission,
} from '../src/lib/permissions'

describe('hasPermission', () => {
  test('owner holds every permission', () => {
    for (const p of PERMISSIONS) {
      expect(hasPermission('owner', p)).toBe(true)
    }
  })

  test('head coach manages players and analyses but not medical by default', () => {
    expect(hasPermission('head_coach', 'analysis.create')).toBe(true)
    expect(hasPermission('head_coach', 'analysis.manage')).toBe(true)
    expect(hasPermission('head_coach', 'analysis.delete')).toBe(true)
    expect(hasPermission('head_coach', 'player.manage')).toBe(true)
    expect(hasPermission('head_coach', 'finding.review')).toBe(true)
    expect(hasPermission('head_coach', 'team.manage')).toBe(true)
    expect(hasPermission('head_coach', 'team.create')).toBe(false)
    expect(hasPermission('head_coach', 'org.manage_members')).toBe(false)
    expect(hasPermission('head_coach', 'org.invite')).toBe(true)
    expect(hasPermission('head_coach', 'medical.read')).toBe(false)
  })

  test('junior coach is scoped to analysis and roster reads', () => {
    expect(hasPermission('junior_coach', 'analysis.create')).toBe(true)
    expect(hasPermission('junior_coach', 'analysis.read')).toBe(true)
    expect(hasPermission('junior_coach', 'analysis.manage')).toBe(false)
    expect(hasPermission('junior_coach', 'analysis.delete')).toBe(false)
    expect(hasPermission('junior_coach', 'player.read')).toBe(true)
    expect(hasPermission('junior_coach', 'report.read')).toBe(true)
    expect(hasPermission('junior_coach', 'team.read')).toBe(true)
    expect(hasPermission('junior_coach', 'player.manage')).toBe(false)
    expect(hasPermission('junior_coach', 'team.manage')).toBe(false)
    expect(hasPermission('junior_coach', 'org.invite')).toBe(false)
    expect(hasPermission('junior_coach', 'medical.read')).toBe(false)
  })

  test('junior coach gains medical.read via grant', () => {
    expect(hasPermission('junior_coach', 'medical.read', ['medical.read'])).toBe(true)
  })

  test('player is read-only on own scope', () => {
    expect(hasPermission('player', 'analysis.read')).toBe(true)
    expect(hasPermission('player', 'report.read')).toBe(true)
    expect(hasPermission('player', 'analysis.create')).toBe(false)
    expect(hasPermission('player', 'team.read')).toBe(true)
  })

  test('null role holds nothing', () => {
    expect(hasPermission(null, 'team.read')).toBe(false)
  })

  test('permission vocabulary has no duplicates', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length)
  })
})

describe('canAccessTeam', () => {
  test('owner bypasses team scope', () => {
    expect(canAccessTeam('owner', [], 'team-1')).toBe(true)
  })

  test('head/junior coaches need a membership on that team', () => {
    expect(canAccessTeam('head_coach', ['team-1'], 'team-1')).toBe(true)
    expect(canAccessTeam('head_coach', ['team-2'], 'team-1')).toBe(false)
    expect(canAccessTeam('junior_coach', ['team-1'], 'team-1')).toBe(true)
    expect(canAccessTeam('junior_coach', [], 'team-1')).toBe(false)
  })

  test('player never passes team scope (self-scope only)', () => {
    expect(canAccessTeam('player', ['team-1'], 'team-1')).toBe(false)
  })

  test('null role never passes', () => {
    expect(canAccessTeam(null, ['team-1'], 'team-1')).toBe(false)
  })
})

describe('medical boundary', () => {
  test('owner always sees wellness signals', () => {
    expect(maySeeMedical('owner', false)).toBe(true)
    expect(maySeeMedical(null, true)).toBe(true)
  })

  test('granted junior coach sees wellness; others do not', () => {
    expect(maySeeMedical('junior_coach', false, ['medical.read'])).toBe(true)
    expect(maySeeMedical('junior_coach', false)).toBe(false)
    expect(maySeeMedical('head_coach', false)).toBe(false)
    expect(maySeeMedical('player', false)).toBe(false)
    expect(maySeeMedical(null, false)).toBe(false)
  })

  test('redactWellness strips injury_risk but keeps scores and feedback', () => {
    const summary = {
      form_score: 7,
      shot_events: [
        {
          timestamp: 1,
          form_score: 7,
          feedback: 'good',
          injury_risk: { level: 'high' },
        },
        { timestamp: 2, form_score: 8, feedback: 'great' },
      ],
    }
    const redacted = redactWellness(summary) as typeof summary
    expect(redacted.form_score).toBe(7)
    expect(redacted.shot_events[0]).not.toHaveProperty('injury_risk')
    expect(redacted.shot_events[0].feedback).toBe('good')
    expect(redacted.shot_events[1].feedback).toBe('great')
  })

  test('redactWellness passes through non-summaries', () => {
    expect(redactWellness(null)).toBeNull()
    expect(redactWellness('x')).toBe('x')
    expect(redactWellness([1])).toEqual([1])
  })

  test('resolveMedicalAccess allows the owning account without a DB', async () => {
    await expect(resolveMedicalAccess('auth0|a', 'auth0|a')).resolves.toBe(true)
    await expect(resolveMedicalAccess(null, 'auth0|a')).resolves.toBe(false)
    await expect(resolveMedicalAccess('auth0|a', null)).resolves.toBe(false)
  })
})

describe('resolveStudentScope', () => {
  test('owner sees the whole roster', () => {
    expect(resolveStudentScope('owner', ['t1'])).toEqual({ all: true })
  })

  test('staff see only their teams', () => {
    expect(resolveStudentScope('head_coach', ['t1', 't2'])).toEqual({
      all: false,
      teamIds: ['t1', 't2'],
    })
    expect(resolveStudentScope('junior_coach', [])).toEqual({
      all: false,
      teamIds: [],
    })
  })

  test('players and strangers see nothing', () => {
    expect(resolveStudentScope('player', ['t1'])).toEqual({
      all: false,
      teamIds: [],
    })
    expect(resolveStudentScope(null, ['t1'])).toEqual({
      all: false,
      teamIds: [],
    })
  })
})

describe('decide', () => {
  const TEAM_GATED: Permission[] = [
    'team.manage',
    'team.manage_members',
    'team.delete',
    'player.manage',
    'analysis.create',
    'analysis.manage',
    'analysis.delete',
    'finding.review',
    'report.create',
    'report.publish',
    'report.delete',
    'attendance.mark',
    'schedule.manage',
    'medical.read',
  ]

  const subject = (
    role: AccessSubject['role'],
    overrides: Partial<AccessSubject> = {},
  ): AccessSubject => ({
    actorId: 'auth0|actor',
    orgId: 'org-1',
    role,
    teamIds: ['team-a'],
    grants: [],
    ...overrides,
  })

  test('head coach is denied TEAM_GATED actions without team scope', () => {
    for (const action of TEAM_GATED) {
      const d = decide(subject('head_coach'), action, { orgId: 'org-1' })
      // head coach lacks permission for team.delete; others they have should fail-closed
      if (!hasPermission('head_coach', action)) {
        expect(d.allow).toBe(false)
        expect(d.reasons.at(-1)).toBe(`Role does not grant ${action}`)
      } else {
        expect(d.allow).toBe(false)
        expect(d.reasons.at(-1)).toBe('Team scope required for this action')
      }
    }
  })

  test('junior coach is denied TEAM_GATED actions without team scope when permitted', () => {
    for (const action of TEAM_GATED) {
      const d = decide(subject('junior_coach'), action, { orgId: 'org-1' })
      if (!hasPermission('junior_coach', action)) {
        expect(d.allow).toBe(false)
        expect(d.reasons.at(-1)).toBe(`Role does not grant ${action}`)
      } else {
        expect(d.allow).toBe(false)
        expect(d.reasons.at(-1)).toBe('Team scope required for this action')
      }
    }
  })

  test('head/junior coach allowed on TEAM_GATED actions with matching team scope', () => {
    for (const action of TEAM_GATED) {
      if (action === 'team.delete') continue // head coach lacks this permission
      if (!hasPermission('head_coach', action)) continue
      const d = decide(subject('head_coach', { teamIds: ['team-a'] }), action, {
        orgId: 'org-1',
        teamId: 'team-a',
      })
      expect(d.allow).toBe(true)
    }

    for (const action of TEAM_GATED) {
      if (!hasPermission('junior_coach', action)) continue
      const d = decide(subject('junior_coach', { teamIds: ['team-a'] }), action, {
        orgId: 'org-1',
        teamId: 'team-a',
      })
      expect(d.allow).toBe(true)
    }
  })

  test('head/junior coach denied when teamId is present but not in their scope', () => {
    const d = decide(subject('head_coach', { teamIds: ['team-a'] }), 'player.manage', {
      orgId: 'org-1',
      teamId: 'team-b',
    })
    expect(d.allow).toBe(false)
    expect(d.reasons.at(-1)).toBe('Not assigned to this team')
  })

  test('owner bypasses TEAM_GATED fail-closed without team scope', () => {
    for (const action of TEAM_GATED) {
      const d = decide(subject('owner', { teamIds: [] }), action, { orgId: 'org-1' })
      expect(d.allow).toBe(true)
    }
  })

  test('player is unaffected by TEAM_GATED fail-closed (permission still governs)', () => {
    for (const action of TEAM_GATED) {
      const d = decide(subject('player', { teamIds: ['team-a'] }), action, { orgId: 'org-1' })
      expect(d.allow).toBe(false)
      expect(d.reasons.at(-1)).toBe(`Role does not grant ${action}`)
    }
  })

  test('junior coach with medical.read grant still needs team scope', () => {
    const grants: Grant[] = ['medical.read']
    const denied = decide(subject('junior_coach', { grants }), 'medical.read', { orgId: 'org-1' })
    expect(denied.allow).toBe(false)
    expect(denied.reasons.at(-1)).toBe('Team scope required for this action')

    const allowed = decide(
      subject('junior_coach', { grants, teamIds: ['team-a'] }),
      'medical.read',
      {
        orgId: 'org-1',
        teamId: 'team-a',
      },
    )
    expect(allowed.allow).toBe(true)
  })

  test('route regression: org-wide report create/delete requires team scope for coaches', () => {
    // reports.ts POST/PUT/DELETE authorize with teamId from the report's student (null for org-wide)
    for (const action of ['report.create', 'report.delete'] as const) {
      const hc = decide(subject('head_coach'), action, { orgId: 'org-1', teamId: null })
      expect(hc.allow).toBe(false)
      expect(hc.reasons.at(-1)).toBe('Team scope required for this action')

      const owner = decide(subject('owner', { teamIds: [] }), action, {
        orgId: 'org-1',
        teamId: null,
      })
      expect(owner.allow).toBe(true)
    }
  })

  test('route regression: org-wide schedule.manage requires team scope for coaches', () => {
    // schedule.ts POST/PUT pass teamId only when event is team-scoped
    const hc = decide(subject('head_coach'), 'schedule.manage', { orgId: 'org-1' })
    expect(hc.allow).toBe(false)
    expect(hc.reasons.at(-1)).toBe('Team scope required for this action')

    const jc = decide(subject('junior_coach'), 'schedule.manage', { orgId: 'org-1' })
    expect(jc.allow).toBe(false)
    // junior coach lacks schedule.manage permission entirely
    expect(jc.reasons.at(-1)).toBe('Role does not grant schedule.manage')
  })

  test('route regression: objective/plan manage requires resolved team scope for coaches', () => {
    // objectives.ts/plans.ts pass player.manage with teamId derived from student/team; null => fail-closed
    const hcNoScope = decide(subject('head_coach'), 'player.manage', {
      orgId: 'org-1',
      teamId: null,
    })
    expect(hcNoScope.allow).toBe(false)
    expect(hcNoScope.reasons.at(-1)).toBe('Team scope required for this action')

    const hcScoped = decide(subject('head_coach', { teamIds: ['team-a'] }), 'player.manage', {
      orgId: 'org-1',
      teamId: 'team-a',
    })
    expect(hcScoped.allow).toBe(true)

    const owner = decide(subject('owner', { teamIds: [] }), 'player.manage', { orgId: 'org-1' })
    expect(owner.allow).toBe(true)
  })

  test('route regression: attendance.mark and analysis.create fail-closed without team scope', () => {
    for (const role of ['head_coach', 'junior_coach'] as const) {
      for (const action of ['attendance.mark', 'analysis.create'] as const) {
        const denied = decide(subject(role), action, { orgId: 'org-1' })
        expect(denied.allow).toBe(false)
        expect(denied.reasons.at(-1)).toBe('Team scope required for this action')

        const allowed = decide(subject(role, { teamIds: ['team-a'] }), action, {
          orgId: 'org-1',
          teamId: 'team-a',
        })
        expect(allowed.allow).toBe(true)
      }
    }
  })

  test('non-TEAM_GATED actions are not fail-closed by missing teamId', () => {
    // team.read, analysis.read, player.read, report.read are not in TEAM_GATED
    const d = decide(subject('head_coach'), 'team.read', { orgId: 'org-1' })
    expect(d.allow).toBe(true)
    const d2 = decide(subject('junior_coach'), 'analysis.read', { orgId: 'org-1' })
    expect(d2.allow).toBe(true)
  })
})
