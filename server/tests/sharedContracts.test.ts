import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { ENGINE_PIPELINE_STATES } from '../src/types'
import { USER_ROLES } from '../src/lib/userRoles'
import {
  ORG_MEMBER_INVITE_ROLES,
  ORG_MEMBER_ROLES,
  canonicalizeOrgRole,
} from '../src/lib/orgMembers'
import { GRANTS, PERMISSIONS, hasPermission } from '../src/lib/permissions'

// Shared contract files live at the repository root (contracts/README.md).
const contractDir = resolve(import.meta.dir, '../../contracts')
const readContract = (rel: string) =>
  JSON.parse(readFileSync(resolve(contractDir, rel), 'utf8')) as Record<string, unknown>

describe('shared pipeline-states contract', () => {
  const pipeline = readContract('api/pipeline_states.v1.json')

  test('server ENGINE_PIPELINE_STATES matches engine_states exactly', () => {
    expect([...ENGINE_PIPELINE_STATES] as string[]).toEqual(pipeline.engine_states as string[])
  })

  test('forward_flow + terminal equals engine_states', () => {
    expect([...(pipeline.forward_flow as string[]), ...(pipeline.terminal as string[])]).toEqual(
      pipeline.engine_states as string[],
    )
  })
})

describe('shared roles-and-permissions contract', () => {
  const roles = readContract('api/roles.v1.json')

  test('user and organization role vocabularies match', () => {
    expect([...USER_ROLES] as string[]).toEqual(roles.user_roles as string[])
    expect([...ORG_MEMBER_ROLES] as string[]).toEqual(roles.org_member_roles as string[])
    expect([...ORG_MEMBER_INVITE_ROLES] as string[]).toEqual(
      roles.org_member_invite_roles as string[],
    )
  })

  test('permission and grant vocabularies match', () => {
    expect([...PERMISSIONS] as string[]).toEqual(roles.permissions as string[])
    expect([...GRANTS] as string[]).toEqual(roles.grants as string[])
  })

  test('role to permission matrix matches for every role', () => {
    const matrix = roles.role_permissions as Record<string, string[]>
    for (const role of ORG_MEMBER_ROLES) {
      const granted = PERMISSIONS.filter((permission) => hasPermission(role, permission))
      expect(granted as string[], role).toEqual(matrix[role])
    }
  })

  test('legacy org role canonicalization matches the contract map', () => {
    const legacy = roles.legacy_org_role_map as Record<string, string>
    for (const [alias, canonical] of Object.entries(legacy)) {
      expect(canonicalizeOrgRole(alias) as string, alias).toBe(canonical)
    }
  })
})

describe('shared analysis summary contract fixture', () => {
  test('fixture is present and matches the v5 summary contract shape', () => {
    const summary = readContract('analysis/analysis_summary.v5.json')
    expect(summary.schema_version).toBe(5)
    for (const key of [
      'sport',
      'form_score',
      'overall_rating',
      'top_tips',
      'summary',
      'strengths',
      'shot_events',
    ]) {
      expect(summary).toHaveProperty(key)
    }
    expect(Array.isArray(summary.shot_events)).toBe(true)
  })
})
