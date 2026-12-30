import { describe, expect, mock, test } from 'bun:test'

import {
  capabilityErrorStatus,
  gateRateLimit,
  mapEngineError,
  readJsonBody,
  resolveJobRoute,
  type CapabilitySet,
} from '../src/lib/capability'
import { mintAttributionToken } from '../src/lib/attribution'
import { buildError } from '../src/lib/errors'
import type { ServerJob } from '../src/lib/jobs'

const set = (): CapabilitySet => ({ headers: {} })
const request = (): Request => new Request('http://localhost/api/scan-video')

describe('gateRateLimit', () => {
  test('allowed checks pass through and emit the remaining header', async () => {
    const check = mock(async () => ({ allowed: true, remaining: 7, reset: Date.now() + 1000 }))
    const box = set()
    const gate = await gateRateLimit(request(), box, {
      check,
      deniedMessage: 'Slow down.',
    })
    expect(gate).toEqual({ proceed: true })
    expect(box.headers['X-RateLimit-Remaining']).toBe('7')
    expect(box.status).toBeUndefined()
  })

  test('denied checks map to 429 with retry_after', async () => {
    const reset = Date.now() + 30_000
    const check = mock(async () => ({ allowed: false, remaining: 0, reset }))
    const box = set()
    const gate = await gateRateLimit(request(), box, {
      check,
      deniedMessage: 'Slow down.',
    })
    expect(box.status).toBe(429)
    if (!gate.proceed) {
      expect(gate.status).toBe(429)
      expect(gate.body).toMatchObject({ code: 'RATE_LIMITED', retryable: true })
      expect(gate.body).toHaveProperty('retry_after')
    } else {
      throw new Error('expected the gate to deny')
    }
  })

  test('routes that never sent the header opt out explicitly', async () => {
    const check = mock(async () => ({ allowed: true, remaining: 7, reset: Date.now() + 1000 }))
    const box = set()
    await gateRateLimit(request(), box, {
      check,
      deniedMessage: 'Slow down.',
      emitRemaining: false,
    })
    expect(box.headers['X-RateLimit-Remaining']).toBeUndefined()
  })
})

describe('resolveJobRoute', () => {
  const job: ServerJob = {
    server_job_id: 'srv-1',
    engine_job_id: 'eng-1',
    owner_ids: [],
    session_token: null,
    player_index: null,
    model: 'fixture',
    created_at: 0,
  }

  test('missing jobs map to 404 JOB_NOT_FOUND', async () => {
    const box: { status?: number | string } = {}
    const resolved = await resolveJobRoute('missing', request(), box, {
      getJob: async () => null,
    })
    expect(box.status).toBe(404)
    if (!resolved.ok) {
      expect(resolved.status).toBe(404)
      expect(resolved.body).toMatchObject({ code: 'JOB_NOT_FOUND' })
    } else {
      throw new Error('expected the resolve to fail')
    }
  })

  test('coach-uploaded media is accessible only to the roster-linked athlete', async () => {
    const previous = process.env.SERVICE_TOKEN
    process.env.SERVICE_TOKEN = 'capability-test-secret'
    try {
      const token = mintAttributionToken('player')!.token
      const req = new Request(`http://localhost/api/download/job?attribution=${token}`)
      const owned = { ...job, owner_ids: ['coach'] }
      const deps = {
        getJob: async () => owned,
        getAnalysisOwner: async () => ({
          auth0_id: 'coach',
          requested_by: 'coach',
          student_id: 'student-1',
        }),
        resolvePlayerScope: async () => ({
          accountAuth0Id: 'player',
          student: { id: 'student-1' },
          coachAuth0Id: 'coach',
        }),
      }
      expect(await resolveJobRoute('srv-1', req, {}, deps, { allowQuery: true })).toMatchObject({
        ok: true,
        callerSub: 'player',
      })
      expect(
        await resolveJobRoute(
          'srv-1',
          req,
          {},
          {
            ...deps,
            resolvePlayerScope: async () => ({
              accountAuth0Id: 'player',
              student: { id: 'student-2' },
              coachAuth0Id: 'coach',
            }),
          },
          { allowQuery: true },
        ),
      ).toMatchObject({ ok: false, status: 403 })
      expect(
        await resolveJobRoute(
          'srv-1',
          req,
          {},
          {
            ...deps,
            resolvePlayerScope: async () => ({
              accountAuth0Id: 'player',
              student: { id: 'student-1' },
              coachAuth0Id: 'other-org',
            }),
          },
          { allowQuery: true },
        ),
      ).toMatchObject({ ok: false, status: 403 })
    } finally {
      if (previous === undefined) delete process.env.SERVICE_TOKEN
      else process.env.SERVICE_TOKEN = previous
    }
  })

  test('former requesters lose media access, while current staff can read team clips', async () => {
    const previous = process.env.SERVICE_TOKEN
    process.env.SERVICE_TOKEN = 'capability-test-secret'
    try {
      const token = mintAttributionToken('staff')!.token
      const req = new Request('http://localhost/api/chat', { headers: { 'x-attribution': token } })
      const owned = { ...job, owner_ids: ['org', 'staff'] }
      const deps = {
        getJob: async () => owned,
        getAnalysisOwner: async () => ({
          auth0_id: 'org',
          requested_by: 'staff',
          student_id: 'student-1',
        }),
        resolvePlayerScope: async () => ({
          accountAuth0Id: 'staff',
          student: { id: 'student-2' },
          coachAuth0Id: 'other-org',
        }),
        getStudent: async () => ({ team_id: 'team-1' }) as never,
        resolveCaller: async () =>
          ({ role: null, can: () => false, canSeeTeam: () => false }) as never,
      }
      expect(await resolveJobRoute('srv-1', req, {}, deps)).toMatchObject({
        ok: false,
        status: 403,
      })
      expect(
        await resolveJobRoute(
          'srv-1',
          req,
          {},
          {
            ...deps,
            resolveCaller: async () =>
              ({
                role: 'head_coach',
                can: () => true,
                canSeeTeam: (id: string) => id === 'team-1',
              }) as never,
          },
        ),
      ).toMatchObject({ ok: true, callerSub: 'staff' })
      expect(
        await resolveJobRoute(
          'srv-1',
          req,
          {},
          {
            ...deps,
            resolveCaller: async () =>
              ({ role: 'player', can: () => true, canSeeTeam: () => true }) as never,
          },
        ),
      ).toMatchObject({ ok: false, status: 403 })
    } finally {
      if (previous === undefined) delete process.env.SERVICE_TOKEN
      else process.env.SERVICE_TOKEN = previous
    }
  })

  test('anonymous jobs pass with their server row', async () => {
    const box: { status?: number | string } = {}
    const resolved = await resolveJobRoute('srv-1', request(), box, {
      getJob: async () => job,
    })
    expect(resolved).toMatchObject({ ok: true, serverJob: job })
  })
})

describe('capabilityErrorStatus', () => {
  test('maps scan-domain codes and defaults unknown codes to 500', () => {
    expect(capabilityErrorStatus('NO_PLAYERS_DETECTED')).toBe(422)
    expect(capabilityErrorStatus('VIDEO_DECODE_FAILED')).toBe(422)
    expect(capabilityErrorStatus('ENGINE_UNAVAILABLE')).toBe(503)
    expect(capabilityErrorStatus('MEDIAPIPE_UNAVAILABLE')).toBe(503)
    expect(capabilityErrorStatus('INVALID_REQUEST')).toBe(400)
    expect(capabilityErrorStatus('SOMETHING_ELSE')).toBe(500)
  })
})

describe('mapEngineError', () => {
  test('structured errors pass through by code', () => {
    const box: { status?: number | string } = {}
    const body = mapEngineError(box, buildError('ENGINE_UNAVAILABLE', 'down', true), {
      logType: 't',
      unknownMessage: 'u',
    })
    expect(box.status).toBe(503)
    expect(body).toMatchObject({ code: 'ENGINE_UNAVAILABLE' })
  })

  test('unknown failures normalize to a safe retryable 500', () => {
    const box: { status?: number | string } = {}
    const body = mapEngineError(box, new TypeError('fetch failed'), {
      logType: 't',
      unknownMessage: 'Try again.',
    })
    expect(box.status).toBe(500)
    expect(body).toMatchObject({ code: 'INTERNAL_ERROR', retryable: true })
    expect(JSON.stringify(body)).not.toContain('fetch failed')
  })
})

describe('readJsonBody', () => {
  test('parses object bodies', async () => {
    const parsed = await readJsonBody(
      new Request('http://localhost/api/scan-intent', {
        method: 'POST',
        body: JSON.stringify({ filename: 'a.mp4' }),
      }),
    )
    expect(parsed).toEqual({ ok: true, body: { filename: 'a.mp4' } })
  })

  test('rejects malformed JSON and non-objects as 400', async () => {
    const malformed = await readJsonBody(
      new Request('http://localhost/api/scan-intent', { method: 'POST', body: '{{{' }),
    )
    expect(malformed.ok).toBe(false)

    const literalNull = await readJsonBody(
      new Request('http://localhost/api/scan-intent', { method: 'POST', body: 'null' }),
    )
    expect(literalNull.ok).toBe(false)
    if (!literalNull.ok) {
      expect(literalNull.body).toMatchObject({ code: 'INVALID_REQUEST' })
    }
  })
})

describe('readJsonBody size pre-check', () => {
  test('rejects declared bodies over the cap with 413 before parsing', async () => {
    const { MAX_JSON_BODY_BYTES } = await import('../src/lib/capability')
    const parsed = await readJsonBody(
      new Request('http://localhost/api/scan-intent', {
        method: 'POST',
        headers: { 'content-length': String(MAX_JSON_BODY_BYTES + 1) },
        body: JSON.stringify({ filename: 'a.mp4' }),
      }),
    )
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.status).toBe(413)
      expect(parsed.body).toMatchObject({ code: 'FILE_TOO_LARGE' })
    }
  })
})
