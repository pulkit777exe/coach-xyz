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


const errorContract = read('api/errors.v1.json')
check(
  JSON.stringify(errorContract.envelope_fields) ===
    JSON.stringify(['code', 'message', 'layer', 'retryable']),
  'errors.v1 envelope_fields mismatch',
)
check(new Set(errorContract.server_fallback_codes).size === errorContract.server_fallback_codes.length, 'duplicate server_fallback_codes in errors.v1')
check(new Set(errorContract.engine_failure_codes).size === errorContract.engine_failure_codes.length, 'duplicate engine_failure_codes in errors.v1')
check(
  errorContract.engine_failure_codes.every((code) => /^F\d\d_[A-Z0-9_]+$/.test(code)),
  'errors.v1 engine_failure_codes must follow FNN_NAME',
)
check(
  JSON.stringify(errorContract.layers) === JSON.stringify(['engine', 'server', 'client']),
  'errors.v1 layers mismatch',
)

const jobStates = read('api/job_states.v1.json')
check(
  JSON.stringify(jobStates.server_job_states) ===
    JSON.stringify(['queued', 'processing', 'completed', 'failed', 'cancelled']),
  'job_states.v1 server_job_states mismatch',
)
check(
  JSON.stringify(jobStates.engine_job_states) ===
    JSON.stringify(['queued', 'running', 'completed', 'degraded', 'failed', 'cancelled']),
  'job_states.v1 engine_job_states mismatch',
)
check(
  JSON.stringify(jobStates.engine_persisted_states) ===
    JSON.stringify(['queued', 'running', 'completed', 'failed', 'cancelled']),
  'job_states.v1 engine_persisted_states mismatch',
)
for (const state of jobStates.engine_persisted_states) {
  check(
    jobStates.engine_job_states.includes(state),
    `job_states.v1 persisted state unknown: ${state}`,
  )
}
for (const state of jobStates.server_terminal_states) {
  check(jobStates.server_job_states.includes(state), `job_states.v1 terminal state unknown: ${state}`)
}
check(jobStates.default_lease_ms > jobStates.retry_backoff_ms, 'job_states.v1 lease must exceed retry backoff')
check(
  jobStates.retry_backoff_cap_ms >= jobStates.retry_backoff_ms,
  'job_states.v1 retry cap below base backoff',
)

const upload = read('api/upload.v1.json')
check(Array.isArray(upload.upload_modes) && upload.upload_modes.length === 3 && ['multipart', 'presigned', 'presigned_put'].every((mode) => upload.upload_modes.includes(mode)), 'upload.v1 upload_modes mismatch')
for (const mode of upload.upload_modes) {
  const fields = upload[`${mode}_fields`]
  check(Array.isArray(fields) && fields.includes('mode'), `upload.v1 missing ${mode}_fields`)
}
for (const field of upload.intent_response_fields) {
  check(typeof field === 'string' && field.length > 0, 'upload.v1 invalid intent_response_fields entry')
}

const chat = read('api/chat.v1.json')
for (const type of chat.stream_event_types) {
  check(Array.isArray(chat[`stream_${type}_fields`]), `chat.v1 missing stream_${type}_fields`)
  check(chat[`stream_${type}_fields`].includes('type'), `chat.v1 stream_${type}_fields missing type`)
}
check(chat.max_message_chars > 0, 'chat.v1 max_message_chars must be positive')
check(chat.max_engine_history_messages > 0, 'chat.v1 max_engine_history_messages must be positive')
for (const role of chat.message_roles) {
  check(typeof role === 'string' && role.length > 0, 'chat.v1 invalid message role')
}
for (const field of chat.request_fields) {
  check(typeof field === 'string' && field.length > 0, 'chat.v1 invalid request_fields entry')
}
for (const field of chat.request_optional_fields ?? []) {
  check(typeof field === 'string' && field.length > 0, 'chat.v1 invalid request_optional_fields entry')
}

const pagination = read('api/pagination.v1.json')
check(
  JSON.stringify(pagination.query_params) === JSON.stringify(['limit', 'offset']),
  'pagination.v1 query_params mismatch',
)
check(pagination.max_offset >= 0, 'pagination.v1 max_offset must be non-negative')
for (const [name, bounds] of Object.entries(pagination.limits)) {
  check(
    bounds.default_limit >= 1 && bounds.max_limit >= bounds.default_limit,
    `pagination.v1 invalid bounds for ${name}`,
  )
}

if (failures.length > 0) {
  console.error('Contract verification failed:')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(
  'Shared contracts verified: analysis_summary v5, pipeline_states v1, roles v1, route_permissions v1, errors v1, job_states v1, upload v1, chat v1, pagination v1',
)
