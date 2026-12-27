import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import meRoute from '../src/routes/me'
import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { upsertUser } from '../src/lib/users'

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')('personal privacy controls', () => {
  beforeAll(ensureInitialized, 30_000)

  test('requests are identity scoped and idempotent; exports exclude other players and capability data', async () => {
    const suffix = randomUUID()
    const account = `fixture|privacy-${suffix}`
    const other = `fixture|privacy-other-${suffix}`
    const org = `fixture|privacy-org-${suffix}`
    const previous = process.env.SERVICE_TOKEN
    const token = 'privacy-fixture-token'
    process.env.SERVICE_TOKEN = token
    const app = new Elysia().use(meRoute)
    const call = (sub: string, path: string, method = 'GET', body?: unknown) =>
      app.handle(
        new Request(`http://fixture.test/api/me/privacy/${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            'x-service-token': token,
            'x-verified-auth0-id': sub,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
    try {
      await upsertUser({
        sub: account,
        email: `privacy-${suffix}@example.com`,
        email_verified: true,
      })
      await upsertUser({ sub: other, email: `other-${suffix}@example.com`, email_verified: true })
      await withHistoryStoreOrThrow(async (db) => {
        const [student] = await db<{ id: string }[]>`
          insert into students (auth0_id, full_name, account_auth0_id, guardian_phone, notes)
          values (${org}, 'Personal athlete', ${account}, 'private-guardian', 'private-coach-note') returning id;
        `
        if (!student) throw new Error('Fixture setup failed')
        await db`insert into students (auth0_id, full_name, account_auth0_id) values (${org}, 'Foreign athlete', ${other})`
        await db`insert into attendance (auth0_id, student_id, session_date, status) values (${org}, ${student.id}, '2026-12-01', 'present')`
        await db`insert into analysis_history (server_job_id, engine_job_id, auth0_id, student_id, model, session_token, video_key)
          values (${suffix}, ${suffix}, ${org}, ${student.id}, 'fixture', 'secret-capability', 'private-storage-path')`
      })
      const invalid = await call(account, 'requests', 'POST', { kind: 'erase_everything' })
      expect(invalid.status).toBe(400)
      const both = await Promise.all([
        call(account, 'requests', 'POST', { kind: 'deletion' }),
        call(account, 'requests', 'POST', { kind: 'deletion' }),
      ])
      expect(both.map((res) => res.status).sort()).toEqual([200, 201])
      const first = (await both[0].json()) as { request: { id: string } }
      const second = (await both[1].json()) as { request: { id: string } }
      expect(first.request.id).toBe(second.request.id)
      expect(await (await call(other, 'requests')).json()).toEqual({ requests: [] })
      const exported = await call(account, 'export')
      expect(exported.status).toBe(200)
      expect(exported.headers.get('cache-control')).toBe('private, no-store')
      const text = await exported.text()
      expect(text).toContain('Personal athlete')
      expect(text).toContain('present')
      for (const excluded of [
        'Foreign athlete',
        'private-guardian',
        'private-coach-note',
        'secret-capability',
        'private-storage-path',
      ]) {
        expect(text).not.toContain(excluded)
      }
      expect(
        (await app.handle(new Request('http://fixture.test/api/me/privacy/export'))).status,
      ).toBe(403)
    } finally {
      if (previous === undefined) delete process.env.SERVICE_TOKEN
      else process.env.SERVICE_TOKEN = previous
      await withHistoryStoreOrThrow(async (db) => {
        await db`delete from analysis_history where server_job_id = ${suffix}`
        await db`delete from privacy_requests where account_auth0_id in (${account},${other})`
        await db`delete from students where auth0_id = ${org}`
        await db`delete from coach_users where auth0_id in (${account},${other})`
      })
    }
  })
})
