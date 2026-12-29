import { randomUUID } from 'node:crypto'
import { auditRoute, listAuditLogs } from '../src/lib/audit'
import { requestIdFrom } from '../src/lib/requestMeta'

import { beforeAll, describe, expect, test } from 'bun:test'
import {
  getAiReportJob,
  initAiReportJob,
  publishClaimedAiReport,
  updateClaimedAiReportJob,
} from '../src/lib/aiReportData'

import {
  ensureInitialized,
  withHistoryStoreOrThrow,
  withTransaction,
} from '../src/lib/historyStore'
import {
  claimDueJobs,
  completeJob,
  enqueueDurableJob,
  failJob,
  listJobAttempts,
  listJobEvents,
  pruneJobExecutionRecords,
  reclaimStuckJobs,
  renewJobClaim,
} from '../src/lib/serverJobsStore'
import {
  analysisOutcomeOutbox,
  analysisOutcomeOutboxHandlers,
} from '../src/lib/notificationsEvents'
import {
  claimDueOutboxEvents,
  completeOutboxEvent,
  drainOutboxOnce,
  enqueueOutboxEvent,
  failOutboxEvent,
  listOutboxEvents,
  outboxStats,
  pruneOutboxEvents,
} from '../src/lib/outbox'

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')(
  'durable execution records (Postgres)',
  () => {
    beforeAll(ensureInitialized, 30_000)

    test('route audit persists the same request correlation identifier used by engine calls', async () => {
      const owner = `audit-fixture-${randomUUID()}`
      const request = new Request('http://localhost/api/org/fixture', {
        headers: { 'x-verified-auth0-id': owner },
      })
      const id = requestIdFrom(request)
      auditRoute(request, owner, 'settings.changed', 'fixture')
      let logs = await listAuditLogs(owner)
      for (let attempt = 0; logs.length === 0 && attempt < 30; attempt++) {
        await Bun.sleep(10)
        logs = await listAuditLogs(owner)
      }
      expect(logs[0]).toMatchObject({
        action: 'settings.changed',
        actor_auth0_id: owner,
        correlation_id: id,
      })
      expect(requestIdFrom(request)).toBe(id)
    })

    test('claims rotate a fencing lease token and record an attempt + event', async () => {
      const key = `lease-${randomUUID()}`
      await enqueueDurableJob('analysis', key, { engine_job_id: `eng-${key}` })
      const [job] = (await claimDueJobs<{ engine_job_id: string }>('analysis', 5)).filter(
        (candidate) => candidate.key === key,
      )
      expect(job).toBeTruthy()
      expect(job!.attempts).toBe(1)
      expect(job!.lease_token).toMatch(/^[0-9a-f-]{36}$/)
      expect(job!.lease_expires_at).toBeTruthy()

      const attempts = await listJobAttempts('analysis', key)
      expect(attempts).toHaveLength(1)
      expect(attempts[0]).toMatchObject({
        job_kind: 'analysis',
        job_key: key,
        attempt: 1,
        lease_token: job!.lease_token,
        status: 'running',
      })
      const events = await listJobEvents('analysis', key)
      expect(events.map((event) => event.event_type)).toContain('claimed')

      // Stale/incorrect lease tokens are fenced out of every mutation.
      expect(await renewJobClaim('analysis', key, job!.attempts, 'wrong-token')).toBe(false)
      expect(await completeJob('analysis', key, job!.attempts, 'wrong-token')).toBe(false)
      expect(await completeJob('analysis', key, job!.attempts)).toBe(false)
      expect(
        await failJob('analysis', key, {
          message: 'stale worker',
          attempt: job!.attempts,
          leaseToken: 'wrong-token',
        }),
      ).toBe('lease_lost')

      expect(
        await renewJobClaim('analysis', key, job!.attempts, job!.lease_token, {
          leaseMs: 30_000,
        }),
      ).toBe(true)
      expect(await completeJob('analysis', key, job!.attempts, job!.lease_token)).toBe(true)
      const finished = await listJobAttempts('analysis', key)
      expect(finished[0]).toMatchObject({ attempt: 1, status: 'completed' })
      expect(finished[0]!.finished_at).toBeTruthy()
      expect((await listJobEvents('analysis', key)).map((event) => event.event_type)).toEqual(
        expect.arrayContaining(['claimed', 'completed']),
      )
    })

    test('report publication is atomic and fenced against stale or expired claims', async () => {
      const key = randomUUID()
      const owner = `report-owner-${key}`
      await withTransaction(async (tx) => {
        await initAiReportJob({ report_job_id: key, auth0_id: owner }, tx)
        await enqueueDurableJob('ai_report', key, { report_job_id: key }, {}, tx)
      })
      const claim = (await claimDueJobs('ai_report', 100)).find((job) => job.key === key)!
      expect(claim).toBeTruthy()
      const input = {
        auth0_id: owner,
        report_type: 'progress' as const,
        title: 'Synthetic report',
        report: {},
        raw: 'fixture',
      }
      const reportCount = () =>
        withHistoryStoreOrThrow(async (db) => {
          const [row] = await db<
            { n: number }[]
          >`select count(*)::int as n from coach_reports where auth0_id=${owner};`
          return row?.n
        })
      await expect(
        publishClaimedAiReport({ ...claim, lease_token: 'wrong' }, key, input),
      ).rejects.toThrow('claim expired')
      await withHistoryStoreOrThrow(async (db) => {
        await db`update server_jobs set lease_expires_at=now()-interval '1 second' where kind='ai_report' and key=${key};`
      })
      await expect(updateClaimedAiReportJob(claim, key, { status: 'running' })).rejects.toThrow(
        'claim expired',
      )
      expect(await renewJobClaim('ai_report', key, claim.attempts, claim.lease_token)).toBe(false)
      expect(await completeJob('ai_report', key, claim.attempts, claim.lease_token)).toBe(false)
      expect(
        await failJob('ai_report', key, {
          message: 'stale',
          attempt: claim.attempts,
          leaseToken: claim.lease_token,
        }),
      ).toBe('lease_lost')
      expect(await reportCount()).toBe(0)
      await withHistoryStoreOrThrow(async (db) => {
        await db`update server_jobs set lease_expires_at=now()+interval '10 minutes' where kind='ai_report' and key=${key};`
      })
      await expect(
        publishClaimedAiReport(claim, key, { ...input, auth0_id: 'another-owner' }),
      ).rejects.toThrow('ownership mismatch')
      await expect(
        publishClaimedAiReport(claim, key, { ...input, student_id: randomUUID() }),
      ).rejects.toThrow()
      expect(await reportCount()).toBe(0)
      expect((await getAiReportJob(key))?.status).toBe('queued')
      const published = await publishClaimedAiReport(claim, key, input)
      expect(await getAiReportJob(key)).toMatchObject({ status: 'done', report_id: published.id })
      expect((await listJobAttempts('ai_report', key))[0]?.status).toBe('completed')
      await expect(publishClaimedAiReport(claim, key, input)).rejects.toThrow('claim expired')
      expect(await reportCount()).toBe(1)
    })

    test('retry then permanent failure updates attempt history and events', async () => {
      const key = `failure-${randomUUID()}`
      await enqueueDurableJob('ai_report', key, { report_job_id: key }, { maxAttempts: 3 })
      const [first] = (await claimDueJobs('ai_report', 5)).filter((job) => job.key === key)
      expect(first).toBeTruthy()
      const retryStatus = await failJob('ai_report', key, {
        message: 'GEMINI_TIMEOUT: timed out',
        attempt: first!.attempts,
        leaseToken: first!.lease_token,
      })
      expect(retryStatus).toBe('queued')
      let attempts = await listJobAttempts('ai_report', key)
      expect(attempts[0]).toMatchObject({ attempt: 1, status: 'retry_scheduled' })
      expect(attempts[0]!.error_message).toBe('GEMINI_TIMEOUT: timed out')

      await withHistoryStoreOrThrow(async (db) => {
        await db`update server_jobs set next_attempt_at = now() where kind = 'ai_report' and key = ${key};`
      })
      const [second] = (await claimDueJobs('ai_report', 5)).filter((job) => job.key === key)
      expect(second!.attempts).toBe(2)
      expect(second!.lease_token).not.toBe(first!.lease_token)
      const terminal = await failJob('ai_report', key, {
        message: 'GEMINI_QUOTA_EXCEEDED: quota',
        permanent: true,
        attempt: second!.attempts,
        leaseToken: second!.lease_token,
      })
      expect(terminal).toBe('failed')
      attempts = await listJobAttempts('ai_report', key)
      expect(attempts).toHaveLength(2)
      expect(attempts[0]).toMatchObject({ attempt: 2, status: 'failed' })
      expect(attempts[1]).toMatchObject({ attempt: 1, status: 'retry_scheduled' })
      expect((await listJobEvents('ai_report', key)).map((event) => event.event_type)).toEqual(
        expect.arrayContaining(['claimed', 'retry_scheduled', 'failed']),
      )
    })

    test('stuck reclaim clears the lease and marks the attempt lease_lost', async () => {
      const key = `stuck-${randomUUID()}`
      await enqueueDurableJob('analysis', key, { engine_job_id: `eng-${key}` }, { maxAttempts: 3 })
      const [claimed] = (await claimDueJobs('analysis', 5)).filter((job) => job.key === key)
      expect(claimed).toBeTruthy()
      await withHistoryStoreOrThrow(async (db) => {
        await db`update server_jobs set started_at = now() - interval '1 hour', lease_expires_at = now() - interval '1 hour' where kind = 'analysis' and key = ${key};`
      })
      const reclaimed = await reclaimStuckJobs('analysis', 60_000)
      const row = reclaimed.find((job) => job.key === key)
      expect(row).toBeTruthy()
      expect(row!.lease_token).toBeNull()
      const attempts = await listJobAttempts('analysis', key)
      expect(attempts[0]).toMatchObject({ attempt: 1, status: 'lease_lost' })
      // Old worker token can no longer complete the reclaimed job.
      expect(await completeJob('analysis', key, claimed!.attempts, claimed!.lease_token)).toBe(
        false,
      )
    })

    test('job transitions write outcome outbox atomically and only for terminal success/failure', async () => {
      const completedKey = `outbox-complete-${randomUUID()}`
      await enqueueDurableJob('analysis', completedKey, { engine_job_id: `eng-${completedKey}` })
      const [claimedDone] = (await claimDueJobs('analysis', 5)).filter(
        (job) => job.key === completedKey,
      )
      expect(claimedDone).toBeTruthy()
      // Stale tokens must not write the outbox event either.
      expect(
        await completeJob(
          'analysis',
          completedKey,
          claimedDone!.attempts,
          'wrong-token',
          analysisOutcomeOutbox(completedKey, `eng-${completedKey}`, 'completed'),
        ),
      ).toBe(false)
      expect(await listOutboxEvents({ aggregateKey: completedKey })).toHaveLength(0)
      expect(
        await completeJob(
          'analysis',
          completedKey,
          claimedDone!.attempts,
          claimedDone!.lease_token,
          analysisOutcomeOutbox(completedKey, `eng-${completedKey}`, 'completed'),
        ),
      ).toBe(true)
      const completedOutbox = await listOutboxEvents({ aggregateKey: completedKey })
      expect(completedOutbox).toHaveLength(1)
      expect(completedOutbox[0]).toMatchObject({
        event_type: 'analysis.outcome',
        dedupe_key: `analysis-outcome:${completedKey}:completed`,
        status: 'pending',
      })
      // Diagnostics event recorded and event shape accepted by the handler registry.
      expect(analysisOutcomeOutboxHandlers['analysis.outcome']).toBeTruthy()

      const retryKey = `outbox-retry-${randomUUID()}`
      await enqueueDurableJob(
        'analysis',
        retryKey,
        { engine_job_id: `eng-${retryKey}` },
        { maxAttempts: 3 },
      )
      const [firstAttempt] = (await claimDueJobs('analysis', 5)).filter(
        (job) => job.key === retryKey,
      )
      expect(
        await failJob('analysis', retryKey, {
          message: 'retryable',
          attempt: firstAttempt!.attempts,
          leaseToken: firstAttempt!.lease_token,
          outbox: analysisOutcomeOutbox(retryKey, `eng-${retryKey}`, 'failed'),
        }),
      ).toBe('queued')
      expect(await listOutboxEvents({ aggregateKey: retryKey })).toHaveLength(0)

      await withHistoryStoreOrThrow(async (db) => {
        await db`update server_jobs set next_attempt_at = now() where kind = 'analysis' and key = ${retryKey};`
      })
      const [secondAttempt] = (await claimDueJobs('analysis', 5)).filter(
        (job) => job.key === retryKey,
      )
      expect(
        await failJob('analysis', retryKey, {
          message: 'permanent',
          permanent: true,
          attempt: secondAttempt!.attempts,
          leaseToken: secondAttempt!.lease_token,
          outbox: analysisOutcomeOutbox(retryKey, `eng-${retryKey}`, 'failed'),
        }),
      ).toBe('failed')
      const failedOutbox = await listOutboxEvents({ aggregateKey: retryKey })
      expect(failedOutbox).toHaveLength(1)
      expect(failedOutbox[0]).toMatchObject({
        event_type: 'analysis.outcome',
        dedupe_key: `analysis-outcome:${retryKey}:failed`,
        status: 'pending',
      })
    })

    test('outbox enqueues idempotently, delivers once and retries failures', async () => {
      const aggregateKey = `outbox-${randomUUID()}`
      const dedupeKey = `dedupe-${randomUUID()}`
      await withTransaction(async (tx) => {
        await enqueueOutboxEvent(
          {
            eventType: 'analysis.outcome',
            aggregateKind: 'analysis',
            aggregateKey,
            dedupeKey,
            payload: { outcome: 'completed' },
          },
          tx,
        )
        await enqueueOutboxEvent(
          {
            eventType: 'analysis.outcome',
            aggregateKind: 'analysis',
            aggregateKey,
            dedupeKey,
            payload: { outcome: 'completed' },
          },
          tx,
        )
      })
      const stored = await listOutboxEvents({ aggregateKey })
      expect(stored).toHaveLength(1)
      expect(stored[0]).toMatchObject({ status: 'pending', event_type: 'analysis.outcome' })

      const claims = await claimDueOutboxEvents(20)
      const mine = claims.find((event) => event.aggregate_key === aggregateKey)
      expect(mine).toBeTruthy()
      expect(mine!.attempts).toBe(1)
      expect(await completeOutboxEvent(mine!.id, mine!.attempts)).toBe(true)
      expect(await completeOutboxEvent(mine!.id, mine!.attempts)).toBe(false)

      const failedAggregateKey = `outbox-fail-${randomUUID()}`
      await enqueueOutboxEvent({
        eventType: 'test.fails',
        aggregateKind: 'fixture',
        aggregateKey: failedAggregateKey,
        payload: {},
      })
      const failedClaims = await claimDueOutboxEvents(20)
      const failedEvent = failedClaims.find((event) => event.aggregate_key === failedAggregateKey)
      expect(failedEvent).toBeTruthy()
      expect(
        await failOutboxEvent(failedEvent!.id, failedEvent!.attempts, 'downstream offline'),
      ).toBe('pending')
      expect(
        await failOutboxEvent(failedEvent!.id, failedEvent!.attempts, 'already claimed', {
          permanent: true,
        }),
      ).toBe('lease_lost')
      const retried = await listOutboxEvents({ aggregateKey: failedAggregateKey })
      expect(retried[0]).toMatchObject({ status: 'pending', last_error: 'downstream offline' })

      // Drain a due event through the handler registry.
      const drainedKey = `outbox-drain-${randomUUID()}`
      await enqueueOutboxEvent({
        eventType: 'test.deliver',
        aggregateKind: 'fixture',
        aggregateKey: drainedKey,
        payload: { n: 1 },
      })
      let seen: unknown = null
      const result = await drainOutboxOnce({
        'test.deliver': async (event) => {
          seen = event.payload
        },
      })
      expect(result.delivered).toBeGreaterThanOrEqual(1)
      expect(seen).toEqual({ n: 1 })
      const delivered = await listOutboxEvents({ aggregateKey: drainedKey })
      expect(delivered[0]?.status).toBe('delivered')

      const beforeStats = await outboxStats()
      expect(beforeStats.pending).toBeGreaterThanOrEqual(0)
      expect(beforeStats.failed).toBeGreaterThanOrEqual(0)

      await withHistoryStoreOrThrow(async (db) => {
        await db`update outbox_events set updated_at = now() - interval '40 days' where id = ${mine!.id};`
      })
      const retention = process.env.RETENTION_MODE
      try {
        process.env.RETENTION_MODE = 'preview'
        expect(await pruneOutboxEvents(30 * 24 * 60 * 60 * 1000)).toBe(0)
        expect(await listOutboxEvents({ aggregateKey })).toHaveLength(1)
        process.env.RETENTION_MODE = 'apply'
        expect(await pruneOutboxEvents(30 * 24 * 60 * 60 * 1000)).toBeGreaterThanOrEqual(1)
      } finally {
        if (retention === undefined) delete process.env.RETENTION_MODE
        else process.env.RETENTION_MODE = retention
      }
    })

    test('reclaims expired deliveries, fences stale attempts and exhausts the retry budget', async () => {
      const aggregateKey = `outbox-recover-${randomUUID()}`
      await enqueueOutboxEvent({
        eventType: 'test.recover',
        aggregateKind: 'fixture',
        aggregateKey,
        payload: {},
        maxAttempts: 2,
      })
      const first = (await claimDueOutboxEvents(100)).find(
        (row) => row.aggregate_key === aggregateKey,
      )!
      expect(first.attempts).toBe(1)
      await withHistoryStoreOrThrow(async (db) => {
        await db`update outbox_events set next_attempt_at = now() - interval '1 second' where id = ${first.id};`
      })
      const second = (await claimDueOutboxEvents(100)).find((row) => row.id === first.id)!
      expect(second.attempts).toBe(2)
      expect(await completeOutboxEvent(first.id, first.attempts)).toBe(false)
      expect(await failOutboxEvent(first.id, first.attempts, 'stale failure')).toBe('lease_lost')
      await withHistoryStoreOrThrow(async (db) => {
        await db`update outbox_events set next_attempt_at = now() - interval '1 second' where id = ${first.id};`
      })
      expect((await claimDueOutboxEvents(100)).some((row) => row.id === first.id)).toBe(false)
      expect((await listOutboxEvents({ aggregateKey }))[0]?.status).toBe('failed')
    })

    test('replaying an outcome event creates exactly one notification', async () => {
      const key = randomUUID()
      const owner = `fixture|outbox-owner-${randomUUID()}`
      const engineId = randomUUID()
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into analysis_history (auth0_id, server_job_id, engine_job_id, model)
          values (${owner}, ${key}, ${engineId}, 'fixture');`
      })
      await enqueueOutboxEvent(analysisOutcomeOutbox(key, engineId, 'completed'))
      const event = (await claimDueOutboxEvents(100)).find((row) => row.aggregate_key === key)!
      expect(event).toBeDefined()
      const handler = analysisOutcomeOutboxHandlers['analysis.outcome']
      await handler(event)
      await handler(event)
      const rows = await withHistoryStoreOrThrow(
        (db) =>
          db<
            { count: number }[]
          >`select count(*)::int as count from coach_notifications where auth0_id = ${owner};`,
      )
      expect(rows[0]?.count).toBe(1)
      expect(await completeOutboxEvent(event.id, event.attempts)).toBe(true)
    })

    test('outbox delivery honors notifications.outbox_v2 per owner on replay', async () => {
      const key = randomUUID()
      const owner = `fixture|outbox-v2-owner-${randomUUID()}`
      const engineId = randomUUID()
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into analysis_history (auth0_id, server_job_id, engine_job_id, model, display_name)
          values (${owner}, ${key}, ${engineId}, 'fixture', 'V2 Session');`
      })
      await enqueueOutboxEvent(analysisOutcomeOutbox(key, engineId, 'completed'))
      const event = (await claimDueOutboxEvents(100)).find((row) => row.aggregate_key === key)!
      const previous = process.env.FEATURE_FLAGS
      try {
        process.env.FEATURE_FLAGS = JSON.stringify({
          'notifications.outbox_v2': { allow: [owner] },
        })
        const handler = analysisOutcomeOutboxHandlers['analysis.outcome']
        await handler(event)
        await handler(event)
        const rows = await withHistoryStoreOrThrow(
          (db) =>
            db<
              { count: number; data: Record<string, unknown>; body: string }[]
            >`select count(*) over()::int as count, data, body from coach_notifications where auth0_id = ${owner};`,
        )
        expect(rows[0]?.count).toBe(1)
        expect(rows[0]?.body).toBe('V2 Session')
        expect(rows[0]?.data).toMatchObject({
          server_job_id: key,
          engine_job_id: engineId,
          href: `/dashboard/analysis/${key}`,
          outcome: 'completed',
          notification_version: 2,
        })
      } finally {
        if (previous === undefined) delete process.env.FEATURE_FLAGS
        else process.env.FEATURE_FLAGS = previous
      }
      expect(await completeOutboxEvent(event.id, event.attempts)).toBe(true)
    })

    test('execution history retention preserves active claims and respects preview', async () => {
      const active = `active-${randomUUID()}`
      const terminal = `terminal-${randomUUID()}`
      for (const key of [active, terminal]) await enqueueDurableJob('ai_report', key, {})
      const claims = await claimDueJobs('ai_report', 100)
      const finished = claims.find((row) => row.key === terminal)!
      expect(
        await completeJob('ai_report', terminal, finished.attempts, finished.lease_token),
      ).toBe(true)
      await withHistoryStoreOrThrow(async (db) => {
        await db`update job_attempts set updated_at = now() - interval '40 days' where job_key in (${active}, ${terminal});`
        await db`update job_events set created_at = now() - interval '40 days' where job_key in (${active}, ${terminal});`
      })
      const previous = process.env.RETENTION_MODE
      try {
        process.env.RETENTION_MODE = 'preview'
        expect(await pruneJobExecutionRecords(30 * 24 * 60 * 60 * 1000)).toBe(0)
        expect(await listJobAttempts('ai_report', terminal)).toHaveLength(1)
        process.env.RETENTION_MODE = 'apply'
        expect(await pruneJobExecutionRecords(30 * 24 * 60 * 60 * 1000)).toBeGreaterThanOrEqual(2)
        expect(await listJobAttempts('ai_report', terminal)).toHaveLength(0)
        expect(await listJobEvents('ai_report', terminal)).toHaveLength(0)
        expect(await listJobAttempts('ai_report', active)).toHaveLength(1)
        expect(await listJobEvents('ai_report', active)).toHaveLength(1)
      } finally {
        if (previous === undefined) delete process.env.RETENTION_MODE
        else process.env.RETENTION_MODE = previous
        const claim = claims.find((row) => row.key === active)!
        await completeJob('ai_report', active, claim.attempts, claim.lease_token)
      }
    })
  },
)
