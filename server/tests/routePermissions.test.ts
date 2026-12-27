import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { ORG_MEMBER_ROLES, type OrgMemberRole } from '../src/lib/orgMembers'
import { PERMISSIONS, decide, type Permission } from '../src/lib/permissions'

const serverDir = resolve(import.meta.dir, '..')
const contractDir = resolve(serverDir, '../contracts')
const readContract = (rel: string) =>
  JSON.parse(readFileSync(resolve(contractDir, rel), 'utf8')) as Record<string, unknown>

type RouteEntry = {
  module: string
  file: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  access: 'org' | 'public'
  permission: Permission | null
  enforcement: 'authorizeOrg' | 'caller.can' | 'caller.decide' | 'orgRoleGuard' | 'none'
  role_guard?: boolean
}

const routePermissions = readContract('api/route_permissions.v1.json')
const roles = readContract('api/roles.v1.json')
const entries = routePermissions.entries as RouteEntry[]
const routeFiles = [...new Set(entries.map((entry) => entry.file))].sort()
const routePattern = /\.(get|post|put|patch|delete)\(\s*\n?\s*'(\/api\/[^']*)'/g

type ExtractedRoute = { method: string; path: string; file: string; block: string }

function extractRoutes(): ExtractedRoute[] {
  const extracted: ExtractedRoute[] = []
  for (const file of routeFiles) {
    const source = readFileSync(resolve(serverDir, '..', file), 'utf8')
    const matches = [...source.matchAll(routePattern)]
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index]!
      const start = match.index ?? 0
      const end =
        index + 1 < matches.length ? (matches[index + 1]!.index ?? source.length) : source.length
      extracted.push({
        file,
        method: match[1]!.toUpperCase(),
        path: match[2]!,
        block: source.slice(start, end),
      })
    }
  }
  return extracted
}

describe('org route permission matrix contract', () => {
  const extracted = extractRoutes()

  test('contract covers every org-scoped route exactly once', () => {
    const sourceKeys = extracted.map((route) => `${route.method} ${route.path}`).sort()
    const contractKeys = entries.map((entry) => `${entry.method} ${entry.path}`).sort()
    expect(new Set(contractKeys).size).toBe(contractKeys.length)
    expect(sourceKeys).toEqual(contractKeys)
    expect(entries.filter((entry) => entry.access === 'org').length).toBeGreaterThanOrEqual(73)
    expect(entries.filter((entry) => entry.access === 'public')).toEqual([
      expect.objectContaining({
        method: 'GET',
        path: '/api/share/:token',
        permission: null,
        enforcement: 'none',
      }),
    ])
  })

  test('every referenced permission exists in the shared roles contract', () => {
    const known = new Set(roles.permissions as string[])
    expect([...PERMISSIONS] as string[]).toEqual(roles.permissions as string[])
    for (const entry of entries) {
      if (entry.permission === null) continue
      expect(known.has(entry.permission), `${entry.method} ${entry.path}`).toBe(true)
    }
  })

  test('org routes are identity-guarded and each handler carries its declared enforcement', () => {
    const sourceByFile = new Map<string, string>()
    for (const file of routeFiles) {
      sourceByFile.set(file, readFileSync(resolve(serverDir, '..', file), 'utf8'))
    }
    for (const entry of entries) {
      const source = sourceByFile.get(entry.file)!
      expect(source, `${entry.file} must use serviceGuard`).toContain('serviceGuard')
      const route = extracted.find(
        (candidate) =>
          candidate.file === entry.file &&
          candidate.method === entry.method &&
          candidate.path === entry.path,
      )
      expect(route, `${entry.method} ${entry.path} missing from source`).toBeDefined()
      if (entry.access === 'public') continue
      expect(entry.path.startsWith('/api/org/:auth0Id/')).toBe(true)
      const block = route!.block
      if (entry.enforcement === 'authorizeOrg') {
        const usesAuthorizeOrg = block.includes('authorizeOrg(') || block.includes('guard(')
        expect(usesAuthorizeOrg, `${entry.method} ${entry.path} must call authorizeOrg`).toBe(true)
        expect(block, `${entry.method} ${entry.path} must pass '${entry.permission}'`).toContain(
          `'${entry.permission}'`,
        )
      } else if (entry.enforcement === 'caller.can') {
        expect(block).toContain(`can('${entry.permission}')`)
      } else if (entry.enforcement === 'caller.decide') {
        expect(block).toContain(`decide('${entry.permission}'`)
      } else if (entry.enforcement === 'orgRoleGuard') {
        expect(source, `${entry.file} must declare orgRoleGuard`).toContain('orgRoleGuard(')
        if (entry.permission) {
          expect(block).toContain(`'${entry.permission}'`)
        }
      }
      if (entry.role_guard) {
        expect(source, `${entry.file} must declare orgRoleGuard`).toContain('orgRoleGuard(')
      }
    }
  })
})

describe('permission denial matrix (all roles × all permissions)', () => {
  const matrix = roles.role_permissions as Record<string, Permission[]>
  const orgId = 'org|matrix'
  const teamId = 'team-matrix'

  for (const role of ORG_MEMBER_ROLES) {
    test(`${role} is allowed exactly the permissions in the shared role matrix`, () => {
      const allowed = new Set(matrix[role] ?? [])
      for (const permission of PERMISSIONS) {
        const decision = decide(
          {
            actorId: 'auth0|member',
            orgId,
            role: role as OrgMemberRole,
            teamIds: [teamId],
            grants: [],
          },
          permission,
          {
            orgId,
            teamId,
            inviteRole: permission === 'org.invite' ? 'player' : null,
          },
        )
        expect(decision.allow, `${role} ${permission}`).toBe(allowed.has(permission))
      }
    })
  }

  test('non-members are denied every permission', () => {
    for (const permission of PERMISSIONS) {
      const decision = decide(
        { actorId: 'auth0|stranger', orgId, role: null, teamIds: [], grants: [] },
        permission,
        { orgId, teamId },
      )
      expect(decision.allow, `stranger ${permission}`).toBe(false)
      expect(decision.reasons.at(-1)).toContain('Not a member')
    }
  })

  test('cross-org actors are denied every permission', () => {
    for (const permission of PERMISSIONS) {
      const decision = decide(
        { actorId: 'auth0|owner', orgId: 'org|other', role: 'owner', teamIds: [], grants: [] },
        permission,
        { orgId, teamId },
      )
      expect(decision.allow, `cross-org ${permission}`).toBe(false)
    }
  })

  test('players are denied mutation permissions even with a team assignment', () => {
    const mutations = PERMISSIONS.filter(
      (permission) => !['team.read', 'analysis.read', 'report.read'].includes(permission),
    )
    for (const permission of mutations) {
      const decision = decide(
        {
          actorId: 'auth0|player',
          orgId,
          role: 'player',
          teamIds: [teamId],
          grants: [],
        },
        permission,
        { orgId, teamId, inviteRole: permission === 'org.invite' ? 'player' : null },
      )
      expect(decision.allow, `player ${permission}`).toBe(false)
    }
  })
})
