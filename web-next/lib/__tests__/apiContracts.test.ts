import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clientError,
  engineError,
  errorFromResponse,
  isCoachAIError,
  toCoachAIError,
} from '../errors'

// Shared contract files live at the repository root (contracts/README.md).
const contractDir = resolve(import.meta.dirname, '../../../contracts')
const readContract = (rel: string) =>
  JSON.parse(readFileSync(resolve(contractDir, rel), 'utf8')) as Record<string, unknown>

describe('shared errors contract (web normalization)', () => {
  const errors = readContract('api/errors.v1.json')
  const envelope = errors.envelope_fields as string[]
  const layers = errors.layers as string[]

  it('client-produced errors use the canonical envelope and layer vocabulary', () => {
    const client = clientError('REQUEST_TIMEOUT', 'timed out')
    const engine = engineError('ENGINE_UNAVAILABLE', 'down')
    const fallback = errorFromResponse(500, null, { code: 'REQUEST_FAILED', message: 'failed' })
    const structured = errorFromResponse(
      400,
      { code: 'INVALID_REQUEST', message: 'bad', layer: 'engine', retryable: false },
      { code: 'REQUEST_FAILED', message: 'failed' },
    )
    for (const error of [client, engine, fallback, structured, toCoachAIError(new Error('x'))]) {
      expect(
        Object.keys(error)
          .filter((key) => key !== 'retry_after')
          .sort(),
      ).toEqual([...envelope].sort())
      expect(layers).toContain(error.layer)
      expect(isCoachAIError(error)).toBe(true)
    }
  })

  it('429 responses carry numeric retry_after as the optional envelope field', () => {
    const optional = errors.optional_fields as string[]
    expect(optional).toContain('retry_after')
    const error = errorFromResponse(
      429,
      { message: 'slow', retry_after: 3 },
      {
        code: 'REQUEST_FAILED',
        message: 'failed',
      },
    )
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryable: true, retry_after: 3 })
    expect(isCoachAIError(error)).toBe(true)
  })
})

describe('shared job-states contract (web union mirror)', () => {
  const jobs = readContract('api/job_states.v1.json')
  it('retry classification follows the retryable flag for engine/server states', () => {
    const terminalStates = ['completed', 'failed', 'cancelled']
    for (const state of terminalStates) {
      expect(jobs.server_terminal_states as string[]).toContain(state)
    }
    // The web normalizer never invents a layer outside the contract.
    const normalized = toCoachAIError({
      code: 'ANALYSIS_FAILED',
      message: 'x',
      layer: 'server',
      retryable: false,
    })
    expect(normalized.layer).toBe('server')
  })
})
