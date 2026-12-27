import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { pruneRetention } from '../src/lib/analysisPolicy'
import { retainRows } from '../src/lib/retention'

describe.skipIf(process.env.RUN_RETENTION_DB_TESTS !== '1')(
  'retention on isolated Postgres',
  () => {
    const originalMode = process.env.RETENTION_MODE
    const originalBatch = process.env.RETENTION_BATCH_SIZE

    beforeAll(async () => {
      await ensureInitialized()
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into analysis_history (server_job_id, engine_job_id, model, complete, requested_at, client_ip, video_key)
        values ('retention-old', 'retention-engine', 'fixture', true, now() - interval '400 days', '127.0.0.1', 'retention-key'),
        ('retention-active','retention-engine-active','fixture',false,now() - interval '400 days','127.0.0.1','retention-active-key')`
        await db`insert into video_conversations (session_token,file_name,file_mime_type,file_size_bytes,player_count,created_at)
        values ('retention-scan','fixture.mp4','video/mp4',1,1,now() - interval '400 days')`
        await db`insert into org_invites (org_auth0_id,email,role,token_hash,expires_at)
        values ('retention','fixture@example.com','player','retention-old',now()-interval '400 days'),
        ('retention','fixture@example.com','player','retention-live',now()+interval '1 day')`
        await db`insert into videos (storage_key,created_at)
        values ('retention-key',now()-interval '400 days'), ('retention-orphan',now()-interval '400 days')`
        await db`insert into coach_notifications (auth0_id,type,title,created_at)
        values ('retention','fixture','fixture',now()-interval '400 days')`
        await db`insert into ai_report_jobs (report_job_id,auth0_id,status,created_at,updated_at)
        values ('retention-report','retention','done',now()-interval '400 days',now()-interval '400 days')`
        await db`insert into audit_logs (org_auth0_id,action,resource_type,created_at)
        values ('retention','fixture','fixture',now()-interval '400 days')`
        await db`insert into share_tokens (token,auth0_id,server_job_id,expires_at)
        values ('retention-share','retention','retention-old',now()-interval '1 day')`
        await db`insert into server_jobs (kind,key,status,finished_at)
        values ('analysis','retention-terminal','completed',now()-interval '400 days'),
        ('analysis','retention-pending','cancelled',null)`
      })
    }, 30_000)

    afterAll(() => {
      if (originalMode === undefined) delete process.env.RETENTION_MODE
      else process.env.RETENTION_MODE = originalMode
      if (originalBatch === undefined) delete process.env.RETENTION_BATCH_SIZE
      else process.env.RETENTION_BATCH_SIZE = originalBatch
    })

    test('preview does not mutate; apply batches and preserves protected rows', async () => {
      process.env.RETENTION_MODE = 'preview'
      process.env.RETENTION_BATCH_SIZE = '1'
      const policies = [
        'video_conversations',
        'analysis_request_meta',
        'org_invites',
        'videos',
        'coach_notifications',
        'ai_report_jobs',
        'audit_logs',
        'server_jobs',
      ] as const
      for (const policy of policies) {
        expect(await retainRows(policy, 30)).toBe(0)
      }
      expect(await retainRows('share_tokens')).toBe(0)
      expect(await pruneRetention()).toBe(0)

      process.env.RETENTION_MODE = 'apply'
      for (const policy of policies) {
        expect(await retainRows(policy, 30)).toBe(1)
      }
      expect(await retainRows('analysis_request_meta', 30)).toBe(1)
      expect(await retainRows('share_tokens')).toBe(1)
      expect(await pruneRetention()).toBe(1)
      expect(await pruneRetention()).toBe(0)

      await withHistoryStoreOrThrow(async (db) => {
        expect(
          await db`select server_job_id from analysis_history where server_job_id like 'retention-%'`,
        ).toEqual([{ server_job_id: 'retention-active' }])
        expect(await db`select token_hash from org_invites where org_auth0_id='retention'`).toEqual(
          [{ token_hash: 'retention-live' }],
        )
        expect(
          await db`select storage_key from videos where storage_key like 'retention-%'`,
        ).toEqual([{ storage_key: 'retention-key' }])
        const pending =
          await db`select finished_at from server_jobs where key in ('retention-old','retention-pending')`
        expect(pending).toEqual([{ finished_at: null }, { finished_at: null }])
      })
    })
  },
)
