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
import { FALLBACK_MESSAGES, buildError, isCoachAIError, wrapEngineError } from '../src/lib/errors'
import {
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_ATTEMPTS,
  RETRY_BACKOFF_CAP_MS,
  RETRY_BACKOFF_MS,
  retryDelayMs,
} from '../src/lib/serverJobsStore'
import { MAX_CHAT_MESSAGE_CHARS, MAX_ENGINE_HISTORY_MESSAGES } from '../src/routes/chat'
import { DEFAULT_CHAT_PAGE_LIMIT, MAX_CHAT_PAGE_LIMIT } from '../src/lib/chatMessages'
import { boundedInt } from '../src/lib/env'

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

describe('shared errors contract', () => {
  const errors = readContract('api/errors.v1.json')

  test('server fallback error code catalogue matches exactly', () => {
    expect(Object.keys(FALLBACK_MESSAGES)).toEqual(errors.server_fallback_codes as string[])
  })

  test('error builders emit the canonical envelope and layers', () => {
    const built = buildError('RATE_LIMITED', undefined, true)
    expect(Object.keys(built).sort()).toEqual([...(errors.envelope_fields as string[])].sort())
    expect(built.layer).toBe('server')
    expect(built.retryable).toBe(true)
    expect(isCoachAIError(built)).toBe(true)

    const wrapped = wrapEngineError({ code: 'GEMINI_TIMEOUT', message: 'slow' })
    expect(wrapped.layer).toBe('engine')
    expect(isCoachAIError(wrapped)).toBe(true)
    expect((errors.layers as string[]).includes(wrapped.layer)).toBe(true)
  })
})

describe('shared job-states contract', () => {
  const jobs = readContract('api/job_states.v1.json')

  test('durable queue constants match the contract', () => {
    expect(DEFAULT_MAX_ATTEMPTS).toBe(jobs.default_max_attempts as number)
    expect(DEFAULT_LEASE_MS).toBe(jobs.default_lease_ms as number)
    expect(RETRY_BACKOFF_MS).toBe(jobs.retry_backoff_ms as number)
    expect(RETRY_BACKOFF_CAP_MS).toBe(jobs.retry_backoff_cap_ms as number)
    expect(retryDelayMs(1)).toBe(RETRY_BACKOFF_MS)
    expect(retryDelayMs(10)).toBe(RETRY_BACKOFF_CAP_MS)
  })
})

describe('shared chat contract', () => {
  const chat = readContract('api/chat.v1.json')

  test('server chat limits and page bounds match the contract', () => {
    expect(MAX_CHAT_MESSAGE_CHARS).toBe(chat.max_message_chars as number)
    expect(MAX_ENGINE_HISTORY_MESSAGES).toBe(chat.max_engine_history_messages as number)
    const bounds = (
      readContract('api/pagination.v1.json').limits as Record<
        string,
        { default_limit: number; max_limit: number }
      >
    ).chat_messages
    expect(DEFAULT_CHAT_PAGE_LIMIT).toBe(bounds.default_limit)
    expect(MAX_CHAT_PAGE_LIMIT).toBe(bounds.max_limit)
    expect(boundedInt('9999', 100, 1, MAX_CHAT_PAGE_LIMIT)).toBe(bounds.max_limit)
  })
})
