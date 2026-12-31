import { describe, expect, mock, test } from 'bun:test'

import { buildError } from '../src/lib/errors'
import { resolveJobStatus, type StatusSeams } from '../src/lib/jobStatus'
import type { ServerJob } from '../src/lib/jobs'
import type { DashboardAnalysis } from '../src/lib/analyses'

const request = (): Request => new Request('http://localhost/api/job-status/srv-1')

const job = {
  server_job_id: 'srv-1',
  engine_job_id: 'eng-1',
  session_token: 'tok',
  player_index: 1,
  model: 'm',
  owner_ids: [],
} as unknown as ServerJob

const persisted = {
  server_job_id: 'srv-1',
  auth0_id: 'auth0|coach-1',
  complete: true,
  stage: 5,
  stage_name: 'Complete',
  progress: 100,
  summary_json: { form_score: 8 },
  video_ready: true,
  error_message: null,
  error_code: null,
} as unknown as DashboardAnalysis

const accessOk = { ok: true as const, callerSub: 'auth0|coach-1' }

const baseSeams = (): StatusSeams & {
  persist: ReturnType<typeof mock>
} => ({
  getJob: async () => job,
  getPersisted: async () => null,
  checkAccess: (() => accessOk) as StatusSeams['checkAccess'],
  pollEngine: async () => ({ status: 'not_found' }) as never,
  persist: mock(async () => undefined),
  ownerOf: async () => ({ auth0_id: 'auth0|coach-1', requested_by: null, student_id: null }),
  medical: async () => true,
  redact: (s: unknown) => s,
  requestId: () => 'r1',
})

describe('resolveJobStatus', () => {
  test('missing jobs with no persisted row map to 404', async () => {
    const outcome = await resolveJobStatus('missing', request(), {
      ...baseSeams(),
      getJob: async () => null,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.status).toBe(404)
      expect(outcome.body).toMatchObject({ code: 'JOB_NOT_FOUND' })
    }
  })

  test('registry misses fall back to the persisted analysis', async () => {
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...baseSeams(),
      getJob: async () => null,
      getPersisted: async () => persisted,
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.status).toBe(200)
      expect(outcome.body).toMatchObject({ state: 'completed', complete: true })
      expect(outcome.body.summary).toEqual({ form_score: 8 })
    }
  })

  test('persisted rows denied by access map to the access verdict', async () => {
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...baseSeams(),
      getJob: async () => null,
      getPersisted: async () => persisted,
      checkAccess: (() => ({
        ok: false as const,
        status: 403,
        body: buildError('FORBIDDEN', 'Forbidden', false),
      })) as StatusSeams['checkAccess'],
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.status).toBe(403)
  })

  test('persisted summaries redact without medical access', async () => {
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...baseSeams(),
      getJob: async () => null,
      getPersisted: async () => persisted,
      medical: async () => false,
      redact: () => ({ redacted: true }),
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.body.summary).toEqual({ redacted: true })
  })

  test('transient engine errors return retrying state without persisting', async () => {
    const seams = baseSeams()
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      pollEngine: (async () => ({ status: 'transient_error' })) as StatusSeams['pollEngine'],
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.body).toMatchObject({ state: 'scanning', stage_name: 'Retrying...' })
    }
    expect(seams.persist).not.toHaveBeenCalled()
  })

  test('polling a queued job before engine registration keeps it in progress', async () => {
    const seams = baseSeams()
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      getJob: async () => ({ ...job, engine_submission_pending: true }),
    })
    expect(outcome.body).toMatchObject({ stage_name: 'Queued', complete: false })
    expect(seams.persist).not.toHaveBeenCalled()
  })

  test('a durable cancellation bypasses the engine entirely', async () => {
    const seams = baseSeams()
    const pollEngine = mock(async () => ({ status: 'transient_error' as const }))
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      getJob: async () => ({ ...job, cancellation_progress: 35 }),
      pollEngine,
    })
    expect(outcome.body).toMatchObject({
      error_code: 'ANALYSIS_CANCELLED',
      complete: true,
      video_ready: false,
      progress: 35,
    })
    expect(pollEngine).not.toHaveBeenCalled()
  })

  test('expired engine output keeps completed coaching history and disables playback', async () => {
    const seams = baseSeams()
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      getPersisted: async () => persisted,
    })
    expect(outcome.body).toMatchObject({
      state: 'completed',
      summary: { form_score: 8 },
      complete: true,
      video_ready: false,
    })
    expect(seams.persist).not.toHaveBeenCalled()
  })

  test('engine not_found persists a failed status and returns failed', async () => {
    const seams = baseSeams()
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      pollEngine: (async () => ({ status: 'not_found' })) as StatusSeams['pollEngine'],
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.body).toMatchObject({ state: 'failed', error_code: 'JOB_NOT_FOUND' })
    }
    expect(seams.persist).toHaveBeenCalledTimes(1)
    const record = seams.persist.mock.calls[0]?.[0] as { status: { error_code: string } }
    expect(record.status.error_code).toBe('JOB_NOT_FOUND')
  })

  test('registry read outage maps to retryable 503, never 404 or failed status', async () => {
    const seams = baseSeams()
    const getPersisted = mock(async () => null)
    const pollEngine = mock(async () => ({ status: 'not_found' as const }))
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      getJob: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5432')
      },
      getPersisted,
      pollEngine: pollEngine as never,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.status).toBe(503)
      expect(outcome.body).toMatchObject({
        code: 'DATABASE_UNAVAILABLE',
        layer: 'server',
        retryable: true,
      })
    }
    expect(getPersisted).not.toHaveBeenCalled()
    expect(pollEngine).not.toHaveBeenCalled()
    expect(seams.persist).not.toHaveBeenCalled()
  })

  test('persisted fallback outage after a registry miss maps to retryable 503', async () => {
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...baseSeams(),
      getJob: async () => null,
      getPersisted: async () => {
        throw new Error('database unavailable')
      },
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.status).toBe(503)
      expect(outcome.body).toMatchObject({ code: 'DATABASE_UNAVAILABLE', retryable: true })
    }
  })

  test('expired-engine persisted fallback outage maps to 503 without persisting failure', async () => {
    const seams = baseSeams()
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      getPersisted: async () => {
        throw new Error('database unavailable')
      },
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.status).toBe(503)
      expect(outcome.body).toMatchObject({ code: 'DATABASE_UNAVAILABLE', retryable: true })
    }
    expect(seams.persist).not.toHaveBeenCalled()
  })

  test('a later poll recovers once the store is readable again', async () => {
    let reads = 0
    const seams = baseSeams()
    const getJob = async () => {
      reads += 1
      if (reads === 1) throw new Error('connection closed')
      return job
    }
    const first = await resolveJobStatus('srv-1', request(), { ...seams, getJob })
    expect(first.ok).toBe(false)
    if (!first.ok) expect(first.status).toBe(503)

    const second = await resolveJobStatus('srv-1', request(), {
      ...seams,
      getJob,
      pollEngine: (async () => ({
        status: 'found',
        data: {
          state: 'completed',
          stage: 6,
          stage_name: 'Complete',
          progress: 100,
          complete: true,
          summary: { form_score: 8 },
          video_ready: true,
          error: null,
          error_code: null,
          retryable: false,
        },
      })) as never,
    })
    expect(second.ok).toBe(true)
    if (second.ok) {
      expect(second.status).toBe(200)
      expect(second.body).toMatchObject({ state: 'completed', complete: true })
    }
  })

  test('unauthorized jobs are rejected before polling the engine', async () => {
    const pollEngine = mock(async () => ({ status: 'not_found' as const }))
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...baseSeams(),
      checkAccess: (() => ({
        ok: false as const,
        status: 403,
        body: buildError('FORBIDDEN', 'This analysis belongs to another account.', false),
      })) as StatusSeams['checkAccess'],
      pollEngine: pollEngine as never,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.status).toBe(403)
      expect(outcome.body).toMatchObject({ code: 'FORBIDDEN', retryable: false })
    }
    expect(pollEngine).not.toHaveBeenCalled()
  })

  test('engine success persists and redacts without medical access', async () => {
    const seams = baseSeams()
    const engineStatus = {
      state: 'analyzing',
      stage: 3,
      stage_name: 'Analyzing',
      progress: 50,
      complete: false,
      summary: { form_score: 7 },
      video_ready: false,
      error: null,
      error_code: null,
      retryable: true,
    }
    const outcome = await resolveJobStatus('srv-1', request(), {
      ...seams,
      pollEngine: (async () => ({ status: 'found', data: engineStatus })) as never,
      medical: async () => false,
      redact: () => ({ redacted: true }),
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.body).toMatchObject({ state: 'analyzing', progress: 50 })
      expect(outcome.body.summary).toEqual({ redacted: true })
    }
    expect(seams.persist).toHaveBeenCalledTimes(1)
  })
})

describe('checkJobStatusRateLimit', () => {
  test('verified accounts on the same IP receive distinct polling budgets; spoofed headers do not', async () => {
    const { mintAttributionToken } = await import('../src/lib/attribution')
    const { __setLimitBackendForTests } = await import('../src/lib/ratelimit')
    const { checkJobStatusRateLimit } = await import('../src/routes/status')
    const previous = process.env.SERVICE_TOKEN
    const secret = 'status-qualification-test'
    process.env.SERVICE_TOKEN = secret
    const keys: string[] = []
    __setLimitBackendForTests({
      rateLimitIncrement: async (key) => {
        keys.push(key)
        return { allowed: true, current: 1, reset: Date.now() + 60_000 }
      },
    })
    try {
      const sameIp = '198.51.100.20'
      for (const sub of ['fixture|athlete-one', 'fixture|athlete-two']) {
        const token = mintAttributionToken(sub, secret)!.token
        expect(
          await checkJobStatusRateLimit(
            new Request('http://localhost/api/job-status/fixture', {
              headers: { 'x-attribution': token, 'x-real-ip': sameIp },
            }),
          ),
        ).toBe(true)
      }
      expect(
        await checkJobStatusRateLimit(
          new Request('http://localhost/api/job-status/fixture', {
            headers: {
              'x-auth0-id': 'spoofed',
              'x-verified-auth0-id': 'spoofed',
              'x-real-ip': sameIp,
            },
          }),
        ),
      ).toBe(true)
      expect(keys).toEqual([
        'rl:jobstatus:fixture|athlete-one',
        'rl:jobstatus:fixture|athlete-two',
        `rl:jobstatus:${sameIp}`,
      ])
    } finally {
      __setLimitBackendForTests(null)
      if (previous === undefined) delete process.env.SERVICE_TOKEN
      else process.env.SERVICE_TOKEN = previous
    }
  })

  test('allows normal polling and rejects floods', async () => {
    const { __setLimitBackendForTests } = await import('../src/lib/ratelimit')
    const { checkJobStatusRateLimit } = await import('../src/routes/status')
    __setLimitBackendForTests({
      rateLimitIncrement: async () => {
        throw new Error('redis_unavailable')
      },
    })
    try {
      const req = () => new Request('http://localhost/api/job-status/srv-1')
      // Default cap is 120/min: normal polls pass, a flood is rejected.
      for (let i = 0; i < 120; i++) {
        expect(await checkJobStatusRateLimit(req())).toBe(true)
      }
      expect(await checkJobStatusRateLimit(req())).toBe(false)
    } finally {
      __setLimitBackendForTests(null)
    }
  })
})
