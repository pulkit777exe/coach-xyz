import { randomUUID } from 'node:crypto'

import { beforeAll, describe, expect, test } from 'bun:test'
import type { SQL } from 'bun'

import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { claimExhaustedJobs, type DurableJob } from '../src/lib/serverJobsStore'
import { recoverExhaustedAnalysisClaim } from '../src/lib/stuckRecovery'

const makeJobRow = async (
  db: SQL,
  overrides: {
    key: string
    attempts?: number
    maxAttempts?: number
    oldMs?: number
    status?: string
  },
) => {
  const attempts = overrides.attempts ?? 3
  const maxAttempts = overrides.maxAttempts ?? 3
  const oldMs = overrides.oldMs ?? 20 * 60 * 1000
  const status = overrides.status ?? 'processing'
  await db`
    insert into server_jobs (kind, key, payload, priority, status, attempts, max_attempts, next_attempt_at, started_at, created_at, updated_at)
    values (
      'analysis', ${overrides.key},
      ${JSON.stringify({ server_job_id: overrides.key, engine_job_id: `eng-${overrides.key}`, session_token: null, player_index: 0, video_key: null })}::jsonb,
      0, ${status}, ${attempts}, ${maxAttempts}, now(), now() - (${oldMs} || ' milliseconds')::interval, now(), now()
    )
    on conflict (kind, key) do update set
      status = excluded.status, attempts = excluded.attempts, max_attempts = excluded.max_attempts,
      started_at = excluded.started_at, payload = excluded.payload, updated_at = now();
  `
}

const getRow = async (key: string) =>
  withHistoryStoreOrThrow(async (db) => {
    const rows = await db<
      Pick<
        DurableJob,
        'kind' | 'key' | 'status' | 'attempts' | 'max_attempts' | 'last_error' | 'finished_at'
      >[]
    >`select kind, key, status, attempts, max_attempts, last_error, finished_at from server_jobs where kind='analysis' and key=${key} limit 1;`
    return rows?.[0] ?? null
  })

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')('stuck recovery (Postgres)', () => {
  beforeAll(ensureInitialized, 30_000)

  test('claims exhausted jobs atomically and leaves them processing for reconciliation', async () => {
    const key = `srv-exhaust-${randomUUID()}`
    await withHistoryStoreOrThrow(async (db) =>
      makeJobRow(db as unknown as SQL, { key, attempts: 3, maxAttempts: 3 }),
    )

    const claimed = await claimExhaustedJobs('analysis', 13 * 60 * 1000)
    const mine = claimed.filter((j) => j.key === key)
    expect(mine).toHaveLength(1)
    expect(mine[0].status).toBe('processing')

    // second sweep should not claim it again
    const claimed2 = await claimExhaustedJobs('analysis', 13 * 60 * 1000)
    expect(claimed2.filter((j) => j.key === key)).toHaveLength(0)

    const row = await getRow(key)
    if (!row) throw new Error('Missing queue fixture')
    expect(row.status).toBe('processing')
    expect(row.finished_at).toBeNull()
  })

  test('engine complete => marks job completed and notifies once', async () => {
    const key = `srv-complete-${randomUUID()}`
    await withHistoryStoreOrThrow(async (db) =>
      makeJobRow(db as unknown as SQL, { key, attempts: 3, maxAttempts: 3 }),
    )
    const [job] = (await claimExhaustedJobs('analysis', 13 * 60 * 1000)).filter(
      (j) => j.key === key,
    )
    expect(job).toBeTruthy()
    if (!job) throw new Error('Missing claimed fixture')

    const notifications: string[] = []
    if (!job) throw new Error('Missing claimed fixture')
    const outcome = await recoverExhaustedAnalysisClaim(job, {
      getEngineJobStatus: async () => ({
        status: 'found' as const,
        data: {
          job_id: 'eng',
          state: 'completed',
          stage: 6,
          stage_name: 'Complete',
          progress: 100,
          complete: true,
          video_ready: true,
          summary: null,
          error: null,
          error_code: null,
          retryable: false,
          created_at: null,
        },
      }),
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
      requeueClaim: async () => {
        throw new Error('should not requeue')
      },
      notify: async () => {
        notifications.push('notified')
      },
    })

    expect(outcome).toBe('completed')
    const row = await getRow(key)
    if (!row) throw new Error('Missing queue fixture')
    expect(row.status).toBe('completed')
    expect(notifications).toEqual(['notified'])

    // second attempt should not notify
    const notifications2: string[] = []
    const outcome2 = await recoverExhaustedAnalysisClaim(
      { ...job, status: 'processing' },
      {
        getEngineJobStatus: async () => ({
          status: 'found' as const,
          data: {
            job_id: 'eng',
            state: 'completed',
            stage: 6,
            stage_name: 'Complete',
            progress: 100,
            complete: true,
            video_ready: true,
            summary: null,
            error: null,
            error_code: null,
            retryable: false,
            created_at: null,
          },
        }),
        getJob: async () => null,
        persistAnalysisStatus: async () => {},
        requeueClaim: async () => false,
        notify: async () => {
          notifications2.push('notified')
        },
      },
    )
    expect(outcome2).toBe('completed')
    // row already completed; should not notify again
    expect(notifications2).toEqual([])
  })

  test('engine unreachable => requeues the job', async () => {
    const key = `srv-defer-${randomUUID()}`
    await withHistoryStoreOrThrow(async (db) =>
      makeJobRow(db as unknown as SQL, { key, attempts: 3, maxAttempts: 3 }),
    )
    const [job] = (await claimExhaustedJobs('analysis', 13 * 60 * 1000)).filter(
      (j) => j.key === key,
    )

    if (!job) throw new Error('Missing claimed fixture')
    const outcome = await recoverExhaustedAnalysisClaim(job, {
      getEngineJobStatus: async () => {
        throw new Error('connect refused')
      },
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
      notify: async () => {
        throw new Error('should not notify')
      },
    })

    expect(outcome).toBe('deferred')
    const row = await getRow(key)
    if (!row) throw new Error('Missing queue fixture')
    expect(row.status).toBe('queued')
    expect(row.finished_at).toBeNull()
  })

  test('engine error => marks job failed and notifies once', async () => {
    const key = `srv-fail-${randomUUID()}`
    await withHistoryStoreOrThrow(async (db) =>
      makeJobRow(db as unknown as SQL, { key, attempts: 3, maxAttempts: 3 }),
    )
    const [job] = (await claimExhaustedJobs('analysis', 13 * 60 * 1000)).filter(
      (j) => j.key === key,
    )

    const notifications: string[] = []
    if (!job) throw new Error('Missing claimed fixture')
    const outcome = await recoverExhaustedAnalysisClaim(job, {
      getEngineJobStatus: async () => ({
        status: 'found' as const,
        data: {
          job_id: 'eng',
          state: 'failed',
          stage: -1,
          stage_name: 'Failed',
          progress: 0,
          complete: true,
          video_ready: false,
          summary: null,
          error: 'boom',
          error_code: 'ENGINE_ERROR',
          retryable: false,
          created_at: null,
        },
      }),
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
      notify: async () => {
        notifications.push('notified')
      },
    })

    expect(outcome).toBe('failed')
    const row = await getRow(key)
    if (!row) throw new Error('Missing queue fixture')
    expect(row.status).toBe('failed')
    expect(row.finished_at).not.toBeNull()
    expect(notifications).toEqual(['notified'])
  })
})
