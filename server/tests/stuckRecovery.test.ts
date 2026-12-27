import { describe, expect, test } from 'bun:test'
import type { DurableJob } from '../src/lib/serverJobsStore'
import { reconcileExhaustedClaim, type ExhaustedClaimDeps } from '../src/lib/stuckRecovery'

const makeJob = (overrides: Partial<DurableJob> = {}): DurableJob => ({
  kind: 'analysis',
  key: 'srv-1',
  payload: {
    server_job_id: 'srv-1',
    engine_job_id: 'eng-1',
    session_token: 'tok-1',
    player_index: 1,
    video_key: null,
  },
  priority: 0,
  status: 'processing',
  attempts: 3,
  max_attempts: 3,
  next_attempt_at: new Date(),
  last_error: null,
  started_at: new Date(),
  finished_at: null,
  ...overrides,
})

const deps = (overrides: Partial<ExhaustedClaimDeps> = {}) => {
  const calls = {
    persisted: [] as unknown[],
    requeued: [] as string[],
  }
  return {
    calls,
    deps: {
      getEngineJobStatus: async () => ({ status: 'transient_error' as const }),
      getJob: async () => null,
      persistAnalysisStatus: async (record: unknown) => {
        calls.persisted.push(record)
      },
      requeueClaim: async (job: DurableJob) => {
        calls.requeued.push(job.key)
      },
      ...overrides,
    } satisfies ExhaustedClaimDeps,
  }
}

describe('reconcileExhaustedClaim', () => {
  test('persists a completed engine result instead of failing the claim', async () => {
    const { calls, deps: d } = deps({
      getEngineJobStatus: async () => ({
        status: 'found' as const,
        data: {
          job_id: 'eng-1',
          state: 'completed',
          stage: 6,
          stage_name: 'Complete',
          progress: 100,
          complete: true,
          video_ready: true,
          summary: {
            sport: 'football',
            form_score: 88,
            overall_rating: null,
            top_tips: [],
            summary: 'Fixture',
            strengths: [],
            shot_events: [],
          },
          error: null,
          error_code: null,
          retryable: false,
          created_at: null,
        },
      }),
      getJob: async () => ({ server_job_id: 'srv-1', model: 'gemini-3.8-flash' }) as never,
    })

    const outcome = await reconcileExhaustedClaim(makeJob(), d)
    expect(outcome).toBe('completed')
    expect(calls.requeued).toEqual([])
    expect(calls.persisted).toHaveLength(1)
    expect(calls.persisted[0]).toMatchObject({
      serverJobId: 'srv-1',
      engineJobId: 'eng-1',
      model: 'gemini-3.8-flash',
      status: { complete: true, video_ready: true, summary: { form_score: 88 }, error: null },
    })
  })

  test('defers and requeues when the engine cannot be reached', async () => {
    const { calls, deps: d } = deps({
      getEngineJobStatus: async () => {
        throw new Error('connect refused')
      },
    })

    expect(await reconcileExhaustedClaim(makeJob(), d)).toBe('deferred')
    expect(calls.persisted).toEqual([])
    expect(calls.requeued).toEqual(['srv-1'])
  })

  test('defers and requeues on a transient engine status', async () => {
    const { calls, deps: d } = deps()
    expect(await reconcileExhaustedClaim(makeJob(), d)).toBe('deferred')
    expect(calls.requeued).toEqual(['srv-1'])
  })

  test('allows the normal failure path when the engine reported a failure', async () => {
    const { calls, deps: d } = deps({
      getEngineJobStatus: async () => ({
        status: 'found' as const,
        data: {
          job_id: 'eng-1',
          state: 'failed',
          stage: -1,
          stage_name: 'Failed',
          progress: 0,
          complete: true,
          video_ready: false,
          summary: null,
          error: 'Engine failed',
          error_code: 'ENGINE_ERROR',
          retryable: false,
          created_at: null,
        },
      }),
    })

    expect(await reconcileExhaustedClaim(makeJob(), d)).toBe('failed')
    expect(calls.requeued).toEqual([])
    expect(calls.persisted).toEqual([])
  })

  test('allows the normal failure path when the engine job is absent', async () => {
    const { deps: d } = deps({
      getEngineJobStatus: async () => ({ status: 'not_found' as const }),
    })
    expect(await reconcileExhaustedClaim(makeJob(), d)).toBe('failed')
  })
})

describe('requeueExhaustedClaim', () => {
  test('is exported for the stuck recovery path', async () => {
    const { requeueExhaustedClaim } = await import('../src/lib/stuckRecovery')
    expect(typeof requeueExhaustedClaim).toBe('function')
  })
})
