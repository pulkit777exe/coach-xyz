// Dependency-free structural verification for shared contract files.
// Run from anywhere: `node contracts/verify.mjs`.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const read = (rel) => JSON.parse(readFileSync(join(dir, rel), 'utf8'))
const failures = []
const check = (cond, message) => {
  if (!cond) failures.push(message)
}

const summary = read('analysis/analysis_summary.v5.json')
check(summary.schema_version === 5, 'analysis_summary.v5 must have schema_version 5')
for (const key of [
  'sport',
  'form_score',
  'overall_rating',
  'top_tips',
  'summary',
  'strengths',
  'shot_events',
]) {
  check(key in summary, `analysis_summary.v5 missing required key: ${key}`)
}
check(Array.isArray(summary.shot_events), 'shot_events must be an array')

const pipeline = read('api/pipeline_states.v1.json')
const expectedStates = [
  'uploading',
  'scanning',
  'player_selection',
  'analyzing',
  'rendering',
  'completed',
  'failed',
]
check(
  JSON.stringify(pipeline.engine_states) === JSON.stringify(expectedStates),
  'pipeline_states.v1 engine_states mismatch',
)
check(
  JSON.stringify(pipeline.engine_states) ===
    JSON.stringify([...pipeline.forward_flow, ...pipeline.terminal]),
  'pipeline_states.v1 forward_flow + terminal must equal engine_states',
)

const roles = read('api/roles.v1.json')
const knownPermissions = new Set(roles.permissions)
check(knownPermissions.size === roles.permissions.length, 'duplicate permissions in roles.v1')
check(
  JSON.stringify(roles.org_member_roles) ===
    JSON.stringify(['owner', 'head_coach', 'junior_coach', 'player']),
  'roles.v1 org_member_roles mismatch',
)
for (const role of roles.org_member_roles) {
  const granted = roles.role_permissions[role]
  check(Array.isArray(granted), `roles.v1 missing role_permissions for ${role}`)
  for (const permission of granted ?? []) {
    check(knownPermissions.has(permission), `${role} grants unknown permission ${permission}`)
  }
}
for (const [legacy, canonical] of Object.entries(roles.legacy_org_role_map)) {
  check(
    roles.org_member_roles.includes(canonical),
    `legacy role ${legacy} maps to unknown role ${canonical}`,
  )
}

const routePermissions = read('api/route_permissions.v1.json')
const routeEntries = Array.isArray(routePermissions.entries)
  ? routePermissions.entries
  : []
check(routeEntries.length > 0, 'route_permissions.v1 must contain entries')
const seenRoutes = new Set()
const validEnforcements = new Set(['authorizeOrg', 'caller.can', 'caller.decide', 'orgRoleGuard', 'none'])
for (const entry of routeEntries) {
  const label = `${entry.method} ${entry.path}`
  check(
    typeof entry.module === 'string' && entry.module.length > 0,
    `route_permissions entry missing module: ${label}`,
  )
  check(
    typeof entry.file === 'string' && entry.file.startsWith('server/src/routes/'),
    `route_permissions entry has invalid file: ${label}`,
  )
  check(
    entry.method === 'GET' ||
      entry.method === 'POST' ||
      entry.method === 'PUT' ||
      entry.method === 'PATCH' ||
      entry.method === 'DELETE',
    `route_permissions entry has invalid method: ${label}`,
  )
  check(typeof entry.path === 'string' && entry.path.startsWith('/api/'), `invalid path: ${label}`)
  const key = `${entry.method} ${entry.path}`
  check(!seenRoutes.has(key), `duplicate route_permissions entry: ${key}`)
  seenRoutes.add(key)
  check(validEnforcements.has(entry.enforcement), `unknown enforcement for ${label}: ${entry.enforcement}`)
  if (entry.access === 'org') {
    check(
      entry.path.startsWith('/api/org/:auth0Id/'),
      `org route must be scoped to :auth0Id: ${label}`,
    )
    check(entry.enforcement !== 'none', `org route without enforcement: ${label}`)
  } else {
    check(
      entry.access === 'public' && entry.permission === null && entry.enforcement === 'none',
      `public route must have permission=null and enforcement=none: ${label}`,
    )
  }
  if (entry.permission !== null) {
    check(
      knownPermissions.has(entry.permission),
      `route ${label} references unknown permission ${entry.permission}`,
    )
  }
}

if (failures.length > 0) {
  console.error('Contract verification failed:')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(
  'Shared contracts verified: analysis_summary v5, pipeline_states v1, roles v1, route_permissions v1',
)
