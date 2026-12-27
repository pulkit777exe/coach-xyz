import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { ORG_MEMBER_INVITE_ROLES, ORG_MEMBER_ROLES, type OrgMemberRole } from '@/lib/members'
import {
  AUTH_USER_ALLOWED_MEMBER_ROLES,
  MEMBER_INVITE_ROLES,
  PERMISSIONS,
  REPORT_SEND_ROLES,
  ROLE_PERMISSIONS,
  TEAM_DELETE_ROLES,
  analysisDetailCapabilities,
  dashboardQuickActions,
  hasPermission,
  type Permission,
} from '@/lib/permissions'

// Read the declarations in the server's policy module directly. A copied
// test literal can drift alongside the web policy and miss a real mismatch.
const serverPolicy = readFileSync(
  resolve(import.meta.dirname, '../../../server/src/lib/permissions.ts'),
  'utf8',
)
function serverPermissions(name: string): Permission[] {
  const declaration = serverPolicy.match(new RegExp(`const ${name}[^=]*=\\s*\\[([^\\]]*)\\]`))
  if (!declaration) throw new Error(`Missing server permission declaration: ${name}`)
  return [...declaration[1].matchAll(/'([^']+)'/g)].map((match) => match[1] as Permission)
}

const CANONICAL: Record<OrgMemberRole, readonly Permission[]> = {
  owner: serverPermissions('PERMISSIONS'),
  head_coach: serverPermissions('HEAD_COACH_PERMISSIONS'),
  junior_coach: serverPermissions('JUNIOR_COACH_PERMISSIONS'),
  player: serverPermissions('PLAYER_PERMISSIONS'),
}

// Route floors as mounted by the server (guards are server-side; these lists
// pin the UI mirror).
const CANONICAL_REPORT_SEND: readonly OrgMemberRole[] = ['owner', 'head_coach', 'junior_coach']
const CANONICAL_TEAM_DELETE: readonly OrgMemberRole[] = ['owner']
const CANONICAL_MEMBER_INVITE: readonly OrgMemberRole[] = ['owner', 'head_coach']

describe('permissions vocabulary', () => {
  test('covers every org member role exactly', () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ORG_MEMBER_ROLES].sort())
  })

  test('permission vocabulary is unique', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length)
  })

  test('every role grants only known permissions', () => {
    for (const role of ORG_MEMBER_ROLES) {
      for (const permission of ROLE_PERMISSIONS[role]) {
        expect(PERMISSIONS).toContain(permission)
      }
    }
  })
})

describe('role → permission matrix (mirrors the server)', () => {
  test('matrix matches the canonical server literal for every role', () => {
    for (const role of ORG_MEMBER_ROLES) {
      expect([...ROLE_PERMISSIONS[role]].sort(), `role: ${role}`).toEqual(
        [...CANONICAL[role]].sort(),
      )
    }
  })

  test('hasPermission is false for a null/unresolved role', () => {
    expect(hasPermission(null, 'team.read')).toBe(false)
    expect(hasPermission(undefined, 'report.read')).toBe(false)
  })

  test('attendance.mark is held by the coaching roles only', () => {
    for (const role of ['owner', 'head_coach', 'junior_coach'] as const) {
      expect(hasPermission(role, 'attendance.mark'), `role: ${role}`).toBe(true)
    }
    for (const role of ['player'] as const) {
      expect(hasPermission(role, 'attendance.mark'), `role: ${role}`).toBe(false)
    }
  })

  test.each(['owner', 'head_coach', 'junior_coach', 'player'] as const)(
    '%s sees academy actions consistent with server permissions',
    (role) => {
      const canManage = role === 'owner' || role === 'head_coach'
      expect(hasPermission(role, 'org.invite')).toBe(canManage)
      expect(hasPermission(role, 'schedule.manage')).toBe(canManage)
      expect(hasPermission(role, 'report.export')).toBe(canManage)
      expect(hasPermission(role, 'report.delete')).toBe(canManage)
      expect(hasPermission(role, 'report.create')).toBe(role !== 'player')
      expect(hasPermission(role, 'attendance.mark')).toBe(role !== 'player')
    },
  )

  test('owner holds every permission', () => {
    for (const permission of PERMISSIONS) {
      expect(hasPermission('owner', permission)).toBe(true)
    }
  })

  test('player is self-service: analysis.read + report.read + team.read only', () => {
    expect([...CANONICAL.player].sort()).toEqual(
      ['analysis.read', 'report.read', 'team.read'].sort(),
    )
    expect(hasPermission('player', 'player.read')).toBe(false)
  })
})

describe('route floors pinned from server guards', () => {
  test('report send floor matches server/src/index.ts email guard', () => {
    expect([...REPORT_SEND_ROLES].sort()).toEqual([...CANONICAL_REPORT_SEND].sort())
  })

  test('team delete floor matches the server/src/routes/teams.ts owner floor', () => {
    expect([...TEAM_DELETE_ROLES].sort()).toEqual([...CANONICAL_TEAM_DELETE].sort())
  })

  test('member invite floor matches server/src/routes/members.ts invite guards', () => {
    expect([...MEMBER_INVITE_ROLES].sort()).toEqual([...CANONICAL_MEMBER_INVITE].sort())
  })

  test('floors only ever name real roles', () => {
    for (const role of [...REPORT_SEND_ROLES, ...TEAM_DELETE_ROLES, ...MEMBER_INVITE_ROLES]) {
      expect(ORG_MEMBER_ROLES).toContain(role)
    }
  })

  test('every send-capable role also holds report.create (floor ⊆ matrix)', () => {
    for (const role of REPORT_SEND_ROLES) {
      expect(hasPermission(role, 'report.create'), `role: ${role}`).toBe(true)
    }
  })

  test('every delete-capable role also holds team.manage', () => {
    for (const role of TEAM_DELETE_ROLES) {
      expect(hasPermission(role, 'team.manage'), `role: ${role}`).toBe(true)
    }
  })
})

describe('analysis detail capabilities', () => {
  test.each([
    ['owner', true, true, true, true],
    ['head_coach', true, true, true, true],
    ['junior_coach', true, false, false, false],
    ['player', false, false, false, false],
  ] as const)(
    '%s share=%s link=%s manage=%s delete=%s',
    (role, canShareTokens, canLinkToStudent, canManageAnalysis, canDeleteAnalysis) => {
      expect(analysisDetailCapabilities(role)).toEqual({
        canShareTokens,
        canLinkToStudent,
        canManageAnalysis,
        canDeleteAnalysis,
      })
    },
  )

  test('an unresolved role receives neither action', () => {
    expect(analysisDetailCapabilities(null)).toEqual({
      canShareTokens: false,
      canLinkToStudent: false,
      canManageAnalysis: false,
      canDeleteAnalysis: false,
    })
  })
})

describe('dashboard quick actions (landing tiles stay honest)', () => {
  test('New analysis tile follows analysis.create + analysis.read', () => {
    for (const role of ORG_MEMBER_ROLES) {
      const expected =
        hasPermission(role, 'analysis.create') && hasPermission(role, 'analysis.read')
      expect(dashboardQuickActions(role).analyze, `role: ${role}`).toBe(expected)
    }
    expect(dashboardQuickActions(null).analyze).toBe(false)
  })

  test('Add student tile follows player.manage; Invite tile follows the invite floor', () => {
    for (const role of ORG_MEMBER_ROLES) {
      const caps = dashboardQuickActions(role)
      expect(caps.manageStudents, `role: ${role}`).toBe(hasPermission(role, 'player.manage'))
      expect(caps.invite, `role: ${role}`).toBe(MEMBER_INVITE_ROLES.includes(role))
    }
    expect(dashboardQuickActions('owner').invite).toBe(true)
    expect(dashboardQuickActions('head_coach').invite).toBe(true)
    expect(dashboardQuickActions('junior_coach').invite).toBe(false)
    expect(dashboardQuickActions('player').invite).toBe(false)
  })

  test('Schedule tile is staff-only; an unresolved role gets no tiles at all', () => {
    for (const role of ORG_MEMBER_ROLES) {
      expect(dashboardQuickActions(role).schedule, `role: ${role}`).toBe(role !== 'player')
    }
    expect(dashboardQuickActions(null)).toEqual({
      analyze: false,
      manageStudents: false,
      schedule: false,
      invite: false,
    })
  })
})

describe('auth-user cross-account floor (dashboard stats + analyses)', () => {
  test('mirrors the server list exactly', () => {
    expect([...AUTH_USER_ALLOWED_MEMBER_ROLES]).toEqual(['owner', 'head_coach', 'junior_coach'])
  })

  test('every floor member holds analysis.read; players never do', () => {
    for (const role of AUTH_USER_ALLOWED_MEMBER_ROLES) {
      expect(hasPermission(role, 'analysis.read'), `role: ${role}`).toBe(true)
    }
    expect(AUTH_USER_ALLOWED_MEMBER_ROLES.includes('player')).toBe(false)
  })
})

// Shared contract file at the repository root (contracts/README.md).
const rolesContract = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../contracts/api/roles.v1.json'), 'utf8'),
) as {
  user_roles: string[]
  org_member_roles: string[]
  org_member_invite_roles: string[]
  permissions: Permission[]
  grants: string[]
  role_permissions: Record<OrgMemberRole, Permission[]>
  route_floors: {
    report_send_roles: OrgMemberRole[]
    team_delete_roles: OrgMemberRole[]
    member_invite_roles: OrgMemberRole[]
    auth_user_allowed_member_roles: OrgMemberRole[]
  }
}

describe('shared roles contract (contracts/api/roles.v1.json)', () => {
  test('org roles and invite roles match the shared contract', () => {
    expect([...ORG_MEMBER_ROLES]).toEqual(rolesContract.org_member_roles)
    expect([...ORG_MEMBER_INVITE_ROLES]).toEqual(rolesContract.org_member_invite_roles)
  })

  test('permission vocabulary and matrix match the shared contract', () => {
    expect([...PERMISSIONS]).toEqual(rolesContract.permissions)
    for (const role of ORG_MEMBER_ROLES) {
      expect([...ROLE_PERMISSIONS[role]], role).toEqual(rolesContract.role_permissions[role])
    }
  })

  test('route floors match the shared contract', () => {
    expect([...REPORT_SEND_ROLES]).toEqual(rolesContract.route_floors.report_send_roles)
    expect([...TEAM_DELETE_ROLES]).toEqual(rolesContract.route_floors.team_delete_roles)
    expect([...MEMBER_INVITE_ROLES]).toEqual(rolesContract.route_floors.member_invite_roles)
    expect([...AUTH_USER_ALLOWED_MEMBER_ROLES]).toEqual(
      rolesContract.route_floors.auth_user_allowed_member_roles,
    )
  })
})
