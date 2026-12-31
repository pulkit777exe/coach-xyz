import { randomUUID } from 'node:crypto'

import { beforeAll, describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import authRoute from '../src/routes/auth'
import meRoute from '../src/routes/me'
import statusRoute from '../src/routes/status'
import orgRoute from '../src/routes/org'
import membersRoute from '../src/routes/members'
import emailRoute from '../src/routes/email'
import teamsRoute from '../src/routes/teams'

import {
  cancelAnalysis,
  deleteAnalysis,
  getAnalysisByServerJobId,
  persistAnalysisStatus,
} from '../src/lib/analyses'
import {
  claimDueJobs,
  completeJob,
  confirmEngineCancellation,
  enqueueDurableJob,
  failJob,
  reclaimStuckJobs,
  renewJobClaim,
  takePendingCancellations,
} from '../src/lib/serverJobsStore'
import { countTodayOrgAnalyses } from '../src/lib/analysisPolicy'
import { SCHEMA_LEVELS } from '../src/lib/dbSchema'
import { deleteReport, getReport } from '../src/lib/orgReports'
import downloadRoute from '../src/routes/download'
import { enqueueAnalysis } from '../src/lib/workerLifecycle'
import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { createObjective, submitObjectiveFollowup } from '../src/lib/orgObjectives'
import { applyCoachFindingReviews, saveCoachFindingReview } from '../src/lib/coachFindingReviews'
import { importStudents } from '../src/lib/orgRoster'
import { setAttendanceBatch } from '../src/lib/orgAttendance'
import { inviteOrgMember, listMembershipsForUser, listOrgMembers } from '../src/lib/orgMembers'

test('fresh schema DDL orders each dependency before its indexes, foreign keys and alterations', () => {
  const levelOf = (sqlFragment: string) =>
    SCHEMA_LEVELS.findIndex((level) => level.some((statement) => statement.includes(sqlFragment)))
  for (const [table, dependent] of [
    ['clips', 'create index if not exists idx_clips_server_job_id'],
    ['share_tokens', 'create index if not exists share_tokens_expires_idx'],
    ['server_jobs', 'create index if not exists server_jobs_due_idx'],
    ['analysis_history', 'create table if not exists coach_finding_reviews'],
    [
      'training_objectives',
      'alter table training_objectives add column if not exists followup_analysis_job_id',
    ],
    [
      'training_objectives',
      'alter table training_objectives add column if not exists followup_submitted_at',
    ],
  ]) {
    const tableLevel = levelOf(`create table if not exists ${table} (`)
    expect(tableLevel).toBeGreaterThanOrEqual(0)
    expect(levelOf(dependent)).toBeGreaterThan(tableLevel)
  }
})

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')('academy workflows on Postgres', () => {
  beforeAll(ensureInitialized, 30_000)

  test('four academy roles complete their scoped HTTP workflows using verified identities', async () => {
    const suffix = randomUUID()
    const ids = {
      owner: `fixture|owner-${suffix}`,
      head: `fixture|head-${suffix}`,
      junior: `fixture|junior-${suffix}`,
      player: `fixture|player-${suffix}`,
      foreign: `fixture|foreign-${suffix}`,
    }
    const email = (role: keyof typeof ids) => `${role}-${suffix}@example.com`
    const org = `/api/org/${encodeURIComponent(ids.owner)}`
    const previousToken = process.env.SERVICE_TOKEN
    const token = 'academy-fixture-http-token'
    process.env.SERVICE_TOKEN = token
    const app = new Elysia()
      .use(authRoute)
      .use(orgRoute)
      .use(meRoute)
      .use(membersRoute)
      .use(teamsRoute)
    async function call(role: keyof typeof ids, method: string, path: string, body?: unknown) {
      const res = await app.handle(
        new Request(`http://staging.test${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            'x-service-token': token,
            'x-verified-auth0-id': ids[role],
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
      type FixtureResponse = {
        team: { id: string }
        student: { id: string }
        token: string
        role: string
        students: Array<{ id: string }>
        imported: number
        would_import?: number
        duplicates_skipped: number
        failed: Array<{ row_index: number; reason: string }>
        objective: { id: string }
        report: { id: string }
        objectives: Array<{ id: string }>
        records: unknown[]
        analysis: {
          student_id?: string
          summary_json: { findings: Array<Record<string, unknown>> }
        }
        analyses: Array<{ server_job_id: string }>
      }
      return { status: res.status, body: (await res.json()) as FixtureResponse }
    }
    const expectStatus = async (
      role: keyof typeof ids,
      method: string,
      path: string,
      status: number,
      body?: unknown,
    ) => {
      const response = await call(role, method, path, body)
      expect(response.status, `${role} ${method} ${path}`).toBe(status)
      return response.body
    }
    try {
      await expectStatus('owner', 'POST', '/api/auth/sync', 200, {
        sub: ids.owner,
        name: 'Owner',
        email: email('owner'),
        email_verified: true,
      })
      const a = (
        await expectStatus('owner', 'POST', `${org}/teams`, 201, {
          name: 'Team A',
          sport: 'football',
        })
      ).team.id
      const b = (
        await expectStatus('owner', 'POST', `${org}/teams`, 201, {
          name: 'Team B',
          sport: 'football',
        })
      ).team.id
      const athlete = (
        await expectStatus('owner', 'POST', `${org}/students`, 201, {
          full_name: 'Player A',
          email: email('player'),
          sport: 'football',
          team_id: a,
        })
      ).student.id
      const foreign = (
        await expectStatus('owner', 'POST', `${org}/students`, 201, {
          full_name: 'Player B',
          email: email('foreign'),
          sport: 'football',
          team_id: b,
        })
      ).student.id
      for (const role of ['head', 'junior', 'player', 'foreign'] as const) {
        await expectStatus(role, 'POST', '/api/auth/sync', 200, {
          sub: ids[role],
          name: role,
          email: email(role),
          email_verified: true,
        })
        const membership =
          role === 'head' ? 'head_coach' : role === 'junior' ? 'junior_coach' : 'player'
        const invite = await expectStatus('owner', 'POST', `${org}/invites`, 201, {
          email: email(role),
          role: membership,
        })
        const accepted = await expectStatus(role, 'POST', '/api/me/invites/accept', 200, {
          token: invite.token,
        })
        expect(accepted.role).toBe(membership)
      }
      for (const role of ['head', 'junior'] as const) {
        await expectStatus('owner', 'POST', `${org}/teams/${a}/members`, 201, {
          member_auth0_id: ids[role],
          role: 'coach',
        })
      }
      expect((await expectStatus('owner', 'GET', `${org}/students`, 200)).students).toHaveLength(2)
      for (const role of ['head', 'junior'] as const) {
        expect(
          (await expectStatus(role, 'GET', `${org}/students`, 200)).students.map(
            (row: { id: string }) => row.id,
          ),
        ).toEqual([athlete])
        await expectStatus(role, 'GET', `${org}/students/${foreign}`, 404)
      }
      const importPath = `${org}/students/import`
      const importRows = [
        {
          full_name: 'Imported Player',
          email: `import-${suffix}@example.com`,
          position: 'Defender',
        },
        null,
        { full_name: 'Duplicate', email: email('player').toUpperCase() },
        { full_name: 'Bad date', joined_on: '2026-02-30' },
      ]
      await expectStatus('head', 'POST', importPath, 403, { rows: importRows, team_id: b })
      const preview = await expectStatus('head', 'POST', importPath, 200, {
        rows: importRows,
        team_id: a,
        preview: true,
      })
      expect(preview.would_import).toBe(1)
      expect(preview.imported).toBe(0)
      expect(preview.duplicates_skipped).toBe(1)
      expect(preview.failed.map((row) => row.row_index)).toEqual([1, 3])
      expect((await expectStatus('owner', 'GET', `${org}/students`, 200)).students).toHaveLength(2)
      const applied = await expectStatus('head', 'POST', importPath, 200, {
        rows: importRows,
        team_id: a,
      })
      expect(applied.imported).toBe(1)
      expect(applied.failed.map((row) => row.row_index)).toEqual([1, 3])
      const imported = (await expectStatus('head', 'GET', `${org}/students`, 200)).students.find(
        (row) => row.id !== athlete,
      )
      expect(imported).toBeDefined()
      if (imported) await expectStatus('owner', 'DELETE', `${org}/students/${imported.id}`, 200)
      const attendancePath = `${org}/attendance/batch`
      await expectStatus('head', 'POST', attendancePath, 400, { entries: [null] })
      await expectStatus('head', 'POST', attendancePath, 400, {
        entries: [{ student_id: athlete, session_date: '2026-02-30', status: 'present' }],
      })
      await expectStatus('head', 'POST', attendancePath, 404, {
        entries: [
          { student_id: athlete, session_date: '2026-01-01', status: 'present' },
          { student_id: foreign, session_date: '2026-01-01', status: 'present' },
        ],
      })
      await expectStatus('head', 'POST', `${org}/objectives`, 400, {
        student_id: 'invalid',
        title: 'Invalid target',
      })
      await expectStatus('owner', 'POST', `${org}/objectives`, 400, {
        student_id: athlete,
        team_id: b,
        title: 'Mismatched target',
      })
      const firstJob = `base-${suffix}`
      const otherJob = `other-${suffix}`
      const followupJob = `followup-${suffix}`
      const authPath = `/api/auth/user/${encodeURIComponent(ids.owner)}/analyses`
      const fixtureSummary = JSON.stringify({
        findings: [{ id: 'clip-finding', observation: 'Original finding' }],
      })
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into analysis_history
          (server_job_id, engine_job_id, model, auth0_id, student_id, complete, summary_json, requested_at)
          values
          (${firstJob}, ${firstJob}, 'fixture', ${ids.owner}, ${athlete}, true, ${fixtureSummary}::text::jsonb, now() - interval '1 day'),
          (${otherJob}, ${otherJob}, 'fixture', ${ids.owner}, ${foreign}, true, '{}'::jsonb, now() - interval '1 day')`
        await db`insert into findings (id, server_job_id, category, observation)
          values ('clip-finding', ${firstJob}, 'technique', 'Original finding')`
      })
      expect((await expectStatus('owner', 'GET', authPath, 200)).analyses).toHaveLength(2)
      for (const role of ['head', 'junior'] as const) {
        expect(
          (await expectStatus(role, 'GET', authPath, 200)).analyses.map((row) => row.server_job_id),
        ).toEqual([firstJob])
        await expectStatus(role, 'GET', `${authPath}/${otherJob}`, 404)
        await expectStatus(role, 'GET', `${authPath}/${firstJob}`, 200)
      }
      await expectStatus('player', 'GET', authPath, 403)
      await expectStatus('foreign', 'GET', `/api/me/analyses/${firstJob}`, 404)
      const reviewPath = `${org}/analyses/${firstJob}/findings/clip-finding`
      const correction = { review_state: 'approved', correction: 'Coach-confirmed cue' }
      await expectStatus('junior', 'PATCH', reviewPath, 403, correction)
      await expectStatus('head', 'PATCH', reviewPath, 200, correction)
      const reviewed = await expectStatus('player', 'GET', `/api/me/analyses/${firstJob}`, 200)
      expect(reviewed.analysis.summary_json.findings).toEqual([
        {
          id: 'clip-finding',
          observation: 'Original finding',
          review_state: 'approved',
          coach_correction: 'Coach-confirmed cue',
        },
      ])
      const objective = (
        await expectStatus('head', 'POST', `${org}/objectives`, 201, {
          student_id: athlete,
          title: 'Instep kick drill',
          analysis_job_id: firstJob,
          finding_id: 'clip-finding',
          description: '5 repetitions',
          due_on: '2027-01-01',
        })
      ).objective
      await expectStatus('junior', 'POST', `${org}/objectives`, 403, {
        student_id: athlete,
        title: 'Unauthorized assignment',
      })
      await expectStatus('junior', 'PUT', `${org}/attendance`, 200, {
        student_id: athlete,
        session_date: '2026-12-20',
        status: 'present',
      })
      await expectStatus('junior', 'POST', `${org}/invites`, 403, {
        email: 'denied@example.com',
        role: 'player',
      })
      await expectStatus('junior', 'POST', `${org}/schedule`, 403, {
        team_id: a,
        title: 'Unauthorized practice',
        starts_at: '2027-01-01T00:00:00Z',
        event_type: 'practice',
      })
      const reports = await expectStatus('junior', 'POST', `${org}/reports`, 201, {
        student_id: athlete,
        report_type: 'progress',
        title: 'Weekly progress',
      })
      expect(reports.report.id).toBeTruthy()
      const personal = await expectStatus('player', 'GET', '/api/me/objectives', 200)
      expect(personal.objectives.map((row: { id: string }) => row.id)).toContain(objective.id)
      expect((await expectStatus('player', 'GET', '/api/me/attendance', 200)).records).toHaveLength(
        1,
      )
      await expectStatus('player', 'GET', `/api/me/reports/${reports.report.id}`, 200)
      await expectStatus('foreign', 'GET', `/api/me/reports/${reports.report.id}`, 404)
      expect(
        (await expectStatus('foreign', 'GET', '/api/me/objectives', 200)).objectives,
      ).toHaveLength(0)
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into analysis_history
          (server_job_id, engine_job_id, model, auth0_id, student_id, complete, summary_json, requested_at)
          values (${followupJob}, ${followupJob}, 'fixture', ${ids.owner}, ${athlete}, true, '{}'::jsonb, now() + interval '1 hour')`
      })
      const followupPath = `/api/me/objectives/${objective.id}/followup`
      await expectStatus('foreign', 'POST', followupPath, 404, { job_id: followupJob })
      await expectStatus('player', 'POST', followupPath, 404, { job_id: otherJob })
      await expectStatus('player', 'POST', followupPath, 404, { job_id: firstJob })
      await expectStatus('player', 'POST', followupPath, 200, { job_id: followupJob })
      await expectStatus('player', 'POST', followupPath, 404, { job_id: followupJob })
      await expectStatus('head', 'PATCH', `${org}/objectives/${objective.id}`, 200, {
        status: 'done',
      })
      await expectStatus('player', 'GET', `${org}/students`, 403)
      const personalJob = `personal-cancel-${suffix}`
      const coachJob = `coach-cancel-${suffix}`
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into analysis_history (server_job_id, engine_job_id, model, auth0_id, student_id, requested_by, complete)
          values (${personalJob}, ${personalJob}, 'fixture', ${ids.owner}, ${athlete}, ${ids.player}, false),
                 (${coachJob}, ${coachJob}, 'fixture', ${ids.owner}, ${athlete}, ${ids.owner}, false)`
      })
      await expectStatus('foreign', 'POST', `/api/me/analyses/${personalJob}/cancel`, 404)
      await expectStatus('player', 'POST', `/api/me/analyses/${coachJob}/cancel`, 404)
      await expectStatus('player', 'POST', `/api/me/analyses/${personalJob}/cancel`, 200)
      await expectStatus('player', 'POST', `/api/me/analyses/${personalJob}/cancel`, 200)
      expect((await getAnalysisByServerJobId(personalJob))?.error_code).toBe('ANALYSIS_CANCELLED')
      expect((await getAnalysisByServerJobId(coachJob))?.complete).toBe(false)
      await confirmEngineCancellation(personalJob, false)
    } finally {
      if (previousToken === undefined) delete process.env.SERVICE_TOKEN
      else process.env.SERVICE_TOKEN = previousToken
    }
  }, 120_000)

  test('guest cancellation accepts only an anonymous bearer job', async () => {
    const guest = randomUUID()
    const owned = randomUUID()
    await withHistoryStoreOrThrow(async (db) => {
      await db`insert into analysis_history (server_job_id, engine_job_id, model, auth0_id, complete) values
        (${guest}, ${guest}, 'fixture', null, false), (${owned}, ${owned}, 'fixture', 'fixture-owner', false)`
    })
    const app = new Elysia().use(statusRoute)
    const cancel = (id: string) =>
      app.handle(
        new Request(`http://localhost/api/job-status/${id}/cancel`, {
          method: 'POST',
          headers: { 'x-real-ip': `fixture-${guest}` },
        }),
      )
    expect((await cancel(owned)).status).toBe(404)
    expect((await cancel(guest)).status).toBe(200)
    expect((await cancel(guest)).status).toBe(200)
    expect((await getAnalysisByServerJobId(guest))?.error_code).toBe('ANALYSIS_CANCELLED')
    expect((await getAnalysisByServerJobId(owned))?.complete).toBe(false)
    await confirmEngineCancellation(guest, false)
  })

  test('serializes concurrent roster imports and preserves successful rows around a failed insert', async () => {
    const org = `fixture|import-${randomUUID()}`
    const rows = [
      { cleaned: { full_name: 'First', email: 'same@example.com' }, row_index: 0 },
      { cleaned: { full_name: 'Invalid', status: 'not-a-status' }, row_index: 4 },
      { cleaned: { full_name: 'Last', email: 'last@example.com' }, row_index: 7 },
    ]
    try {
      const results = await Promise.all([importStudents(org, rows), importStudents(org, rows)])
      expect(results.reduce((sum, result) => sum + result.imported, 0)).toBe(2)
      expect(results.reduce((sum, result) => sum + result.duplicates_skipped, 0)).toBe(2)
      expect(results.every((result) => result.failed[0]?.row_index === 4)).toBe(true)
      const stored = await withHistoryStoreOrThrow(
        (db) => db<{ full_name: string }[]>`
        select full_name from students where auth0_id = ${org} order by full_name
      `,
      )
      expect(stored.map((row) => row.full_name)).toEqual(['First', 'Last'])
    } finally {
      await withHistoryStoreOrThrow((db) => db`delete from students where auth0_id = ${org}`)
    }
  })

  test('bootstraps an owner and resolves staff and player memberships from coach_users', async () => {
    const suffix = randomUUID()
    const orgId = `fixture|owner-${suffix}`
    const staffId = `fixture|staff-${suffix}`
    const playerId = `fixture|player-${suffix}`
    const staffEmail = `staff-${suffix}@example.com`
    const playerEmail = `player-${suffix}@example.com`

    await withHistoryStoreOrThrow(async (db) => {
      await db`
        insert into coach_users (auth0_id, email, name, email_verified)
        values (${orgId}, ${`owner-${suffix}@example.com`}, 'Academy Owner', true),
               (${staffId}, ${staffEmail}, 'Test Coach', true),
               (${playerId}, ${playerEmail}, 'Test Player', true);
      `
    })

    const initialMembers = await listOrgMembers(orgId)
    expect(initialMembers).toMatchObject([{ member_auth0_id: orgId, role: 'owner' }])
    expect(
      await inviteOrgMember(orgId, orgId, { email: staffEmail, role: 'head_coach' }),
    ).toMatchObject({ member_auth0_id: staffId, role: 'head_coach' })
    expect(
      await inviteOrgMember(orgId, orgId, { email: playerEmail, role: 'player' }),
    ).toMatchObject({ member_auth0_id: playerId, role: 'player' })
    expect(await listMembershipsForUser(staffId)).toContainEqual({
      org_auth0_id: orgId,
      role: 'head_coach',
      display_name: 'Academy Owner',
    })
    expect(await listMembershipsForUser(staffId)).toContainEqual({
      org_auth0_id: staffId,
      role: 'owner',
      display_name: 'Test Coach',
      has_workspace_data: false,
    })
    expect(
      (await listMembershipsForUser(orgId)).find((o) => o.org_auth0_id === orgId),
    ).toMatchObject({ role: 'owner', has_workspace_data: true })

    expect(await listMembershipsForUser(playerId)).toContainEqual({
      org_auth0_id: orgId,
      role: 'player',
      display_name: 'Academy Owner',
    })
  })

  test('links coach feedback and permits only the assigned athlete’s completed follow-up', async () => {
    const org = `fixture|coaching-${randomUUID()}`
    const studentId = randomUUID()
    const otherId = randomUUID()
    const first = `base-${randomUUID()}`
    const next = `next-${randomUUID()}`
    const foreign = `other-${randomUUID()}`
    try {
      await withHistoryStoreOrThrow(async (db) => {
        await db`insert into students (id, auth0_id, full_name) values
          (${studentId}, ${org}, 'Assigned'), (${otherId}, ${org}, 'Other')`
        await db`insert into analysis_history (server_job_id, engine_job_id, model, auth0_id, student_id, complete, summary_json, requested_at) values
          (${first}, ${first}, 'sample', ${org}, ${studentId}, true, '{}'::jsonb, now() - interval '1 day'),
          (${next}, ${next}, 'sample', ${org}, ${studentId}, true, '{}'::jsonb, now() + interval '1 hour'),
          (${foreign}, ${foreign}, 'sample', ${org}, ${otherId}, true, '{}'::jsonb, now() + interval '1 hour')`
        await db`insert into findings (id, server_job_id, category, observation) values ('f1', ${first}, 'technique', 'Original')`
      })
      expect(await saveCoachFindingReview(org, first, 'f1', org, 'flagged', 'Coach note')).toBe(
        true,
      )
      expect(await saveCoachFindingReview(org, first, 'f1', org, 'approved', null)).toBe(false)
      expect(
        await applyCoachFindingReviews(first, {
          findings: [{ id: 'f1', observation: 'Original' }],
        }),
      ).toEqual({
        findings: [
          {
            id: 'f1',
            observation: 'Original',
            review_state: 'flagged',
            coach_correction: 'Coach note',
          },
        ],
      })
      expect(
        await createObjective(org, org, {
          title: 'Invalid',
          student_id: otherId,
          analysis_job_id: first,
        }),
      ).toBeNull()
      const objective = await createObjective(org, org, {
        title: 'Practice',
        student_id: studentId,
        finding_id: 'f1',
        analysis_job_id: first,
      })
      expect(objective).not.toBeNull()
      if (!objective) throw new Error('Missing objective')
      expect(await submitObjectiveFollowup(org, otherId, objective.id, foreign)).toBeNull()
      expect(await submitObjectiveFollowup(org, studentId, objective.id, foreign)).toBeNull()
      expect(await submitObjectiveFollowup(org, studentId, objective.id, first)).toBeNull()
      expect(await submitObjectiveFollowup(org, studentId, objective.id, next)).toMatchObject({
        followup_analysis_job_id: next,
      })
      expect(await submitObjectiveFollowup(org, studentId, objective.id, next)).toBeNull()
    } finally {
      await withHistoryStoreOrThrow(async (db) => {
        await db`delete from training_objectives where org_auth0_id = ${org}`
        await db`delete from findings where server_job_id = ${first}`
        await db`delete from analysis_history where auth0_id = ${org}`
        await db`delete from students where auth0_id = ${org}`
      })
    }
  })

  test('imports reports from the legacy table once without reviving deleted reports', async () => {
    const orgId = `fixture|legacy-reports-${randomUUID()}`
    const reportId = randomUUID()
    const migration = SCHEMA_LEVELS.flat().find((sql) =>
      sql.includes('coachxyz_copy_legacy_reports'),
    )
    if (!migration) throw new Error('Missing report migration')
    let fixtureCreated = false

    try {
      await withHistoryStoreOrThrow(async (db) => {
        await db`create table reports (like coach_reports including all);`
        fixtureCreated = true
        await db`alter table reports add foreign key (student_id) references students(id);`
        await db`
          insert into reports (id, auth0_id, title)
          values (${reportId}, ${orgId}, 'Existing coaching report');
        `
        await db.unsafe(migration)
      })
      expect(await getReport(orgId, reportId)).toMatchObject({
        title: 'Existing coaching report',
        content_json: {},
      })
      expect(await deleteReport(orgId, reportId)).toBe(true)
      await withHistoryStoreOrThrow(async (db) => {
        await db.unsafe(migration)
      })
      expect(await getReport(orgId, reportId)).toBeNull()
    } finally {
      if (fixtureCreated) {
        await withHistoryStoreOrThrow(async (db) => {
          await db`drop table reports;`
        })
      }
    }
  })

  test('rolls back an earlier attendance row when a later row fails and accepts a retry', async () => {
    const orgId = `fixture|attendance-${randomUUID()}`
    const studentId = await withHistoryStoreOrThrow(async (db) => {
      const [student] = await db<{ id: string }[]>`
        insert into students (auth0_id, full_name)
        values (${orgId}, 'Test Athlete')
        returning id;
      `
      if (!student) throw new Error('Failed to create attendance fixture')
      return student.id
    })
    const entry = { studentId, sessionDate: '2026-12-10', status: 'present' } as const

    await expect(
      setAttendanceBatch(orgId, [entry, { ...entry, studentId: randomUUID() }]),
    ).rejects.toThrow()

    const persisted = await withHistoryStoreOrThrow(
      (db) => db`select id from attendance where auth0_id = ${orgId};`,
    )
    expect(persisted).toHaveLength(0)
    expect(await setAttendanceBatch(orgId, [entry])).toMatchObject([
      { student_id: studentId, status: 'present' },
    ])
  })
  test('rolls back the analysis registry if the queue insert fails', async () => {
    const jobId = randomUUID()
    const engineId = randomUUID()
    const job = {
      server_job_id: jobId,
      engine_job_id: engineId,
      session_token: null,
      player_index: null,
      video_key: null,
      priority: 2 ** 40,
    }
    const record = {
      serverJobId: jobId,
      engineJobId: engineId,
      sessionToken: null,
      playerIndex: null,
      model: 'fixture',
      clientIp: null,
      userAgent: null,
    }
    await expect(enqueueAnalysis(job, record)).rejects.toThrow()
    expect(await getAnalysisByServerJobId(jobId)).toBeNull()
  })

  test('cancels queued and claimed jobs and rejects late worker transitions', async () => {
    const orgId = `fixture|cancellation-${randomUUID()}`
    const queuedId = randomUUID()
    const claimedId = randomUUID()
    const engineId = randomUUID()
    await withHistoryStoreOrThrow(async (db) => {
      await db`
        insert into analysis_history (auth0_id, server_job_id, engine_job_id, model)
        values (${orgId}, ${queuedId}, ${engineId}, 'fixture'),
               (${orgId}, ${claimedId}, ${engineId}, 'fixture');
      `
    })
    await enqueueDurableJob('analysis', claimedId, { engine_job_id: engineId })
    expect((await claimDueJobs('analysis', 10)).some(({ key }) => key === claimedId)).toBe(true)
    await enqueueDurableJob('analysis', queuedId, { engine_job_id: engineId })

    expect(await cancelAnalysis(orgId, queuedId)).toBe(engineId)
    expect(await cancelAnalysis(orgId, claimedId)).toBe(engineId)
    expect(await cancelAnalysis(orgId, claimedId)).toBeNull()
    await enqueueDurableJob('analysis', queuedId, { engine_job_id: engineId })
    expect(await claimDueJobs('analysis', 10)).toHaveLength(0)
    expect(await completeJob('analysis', claimedId)).toBe(false)
    expect(await failJob('analysis', claimedId, { message: 'late failure' })).toBe('lease_lost')

    await persistAnalysisStatus({
      serverJobId: claimedId,
      engineJobId: engineId,
      sessionToken: null,
      playerIndex: null,
      model: 'fixture',
      status: {
        stage: 6,
        stage_name: 'Complete',
        progress: 100,
        complete: true,
        video_ready: true,
        summary: null,
        error: null,
        error_code: null,
        retryable: false,
      },
    })
    expect(await getAnalysisByServerJobId(claimedId)).toMatchObject({
      error_code: 'ANALYSIS_CANCELLED',
      video_ready: false,
    })
  })
  test('delivers direct and token invitations and counts each unique email once', async () => {
    const orgId = `fixture|email-${randomUUID()}`
    const orgPath = `/api/org/${encodeURIComponent(orgId)}`
    const keys = ['SERVICE_TOKEN', 'RESEND_API_KEY', 'EMAIL_RATE_LIMIT'] as const
    const previous = keys.map((key) => process.env[key])
    const originalFetch = globalThis.fetch
    const messages: Array<{ to: string[]; html: string }> = []
    process.env.SERVICE_TOKEN = 'invite-fixture-token'
    process.env.RESEND_API_KEY = 'synthetic-resend-key'
    process.env.EMAIL_RATE_LIMIT = '3'
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.resend.com/emails')
      messages.push(JSON.parse(String(init.body)))
      return Response.json({ id: `fixture-${messages.length}` })
    }) as unknown as typeof fetch
    const app = new Elysia().use(authRoute).use(membersRoute).use(emailRoute)
    const post = (path: string, body: unknown) =>
      app.handle(
        new Request(`http://fixture.test${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-service-token': 'invite-fixture-token',
            'x-verified-auth0-id': orgId,
          },
          body: JSON.stringify(body),
        }),
      )
    try {
      expect(
        (
          await post('/api/auth/sync', {
            sub: orgId,
            name: 'Fixture Coach',
            email: `owner-${randomUUID()}@example.invalid`,
            email_verified: true,
          })
        ).status,
      ).toBe(200)
      const direct = await post(`${orgPath}/members`, {
        email: 'staff@example.invalid',
        role: 'head_coach',
        send_email: true,
      })
      expect(direct.status).toBe(201)
      expect(await direct.json()).toMatchObject({ email_delivery: 'sent' })
      const tokenResponse = await post(`${orgPath}/invites`, {
        email: 'player@example.invalid',
        role: 'player',
        send_email: true,
      })
      expect(tokenResponse.status).toBe(201)
      const invitation = (await tokenResponse.json()) as { token: string; email_delivery: string }
      expect(invitation.email_delivery).toBe('sent')
      expect(messages[1].html).toContain(`/invite?token=${invitation.token}`)
      const batchPath = `/api/email/${encodeURIComponent(orgId)}/invite`
      const batch = await post(batchPath, {
        emails: ['PLAYER2@example.invalid', 'player2@example.invalid'],
      })
      expect(batch.status).toBe(200)
      expect(await batch.json()).toMatchObject({ total: 1, failed: 0 })
      expect(batch.headers.get('x-ratelimit-remaining')).toBe('0')
      expect((await post(batchPath, { emails: ['another@example.invalid'] })).status).toBe(429)
      expect(messages.map((message) => message.to[0])).toEqual([
        'staff@example.invalid',
        'player@example.invalid',
        'player2@example.invalid',
      ])
    } finally {
      globalThis.fetch = originalFetch
      keys.forEach((key, index) => {
        if (previous[index] === undefined) delete process.env[key]
        else process.env[key] = previous[index]
      })
    }
  })

  test('identical browser status polls avoid rewriting the analysis row', async () => {
    const id = randomUUID()
    const status = {
      stage: 2,
      stage_name: 'Tracking',
      progress: 30,
      complete: false,
      video_ready: false,
      summary: null,
      error: null,
      error_code: null,
      retryable: true,
    }
    const record = {
      serverJobId: id,
      engineJobId: randomUUID(),
      sessionToken: null,
      playerIndex: null,
      model: 'fixture',
      status,
    }
    const read = () =>
      withHistoryStoreOrThrow(async (db) => {
        const [row] = await db<{ version: string; progress: number }[]>`
        select xmin::text as version, progress from analysis_history where server_job_id = ${id}
      `
        return row
      })
    await persistAnalysisStatus(record, true)
    const first = await read()
    await persistAnalysisStatus(record, true)
    expect(await read()).toEqual(first)
    await persistAnalysisStatus({ ...record, status: { ...status, progress: 40 } }, true)
    expect(await read()).toMatchObject({ progress: 40 })
    expect((await read()).version).not.toBe(first.version)
  })

  test('rejects stale worker updates after the queue reclaims a job', async () => {
    const key = randomUUID()
    await enqueueDurableJob('ai_report', key, { fixture: 'report' })
    const [oldClaim] = await claimDueJobs('ai_report', 1)
    expect(oldClaim?.key).toBe(key)
    await withHistoryStoreOrThrow(async (db) => {
      await db`update server_jobs set started_at = now() - interval '1 hour', lease_expires_at = now() - interval '1 hour' where key = ${key};`
    })
    await renewJobClaim('ai_report', key, oldClaim.attempts + 1, oldClaim.lease_token)
    expect((await reclaimStuckJobs('ai_report', 60_000)).map((job) => job.key)).toContain(key)
    await enqueueDurableJob('ai_report', key, { unexpected: true })
    const [newClaim] = await claimDueJobs('ai_report', 1)
    expect(newClaim?.key).toBe(key)
    expect(newClaim.payload).toEqual({ fixture: 'report' })
    expect(newClaim.attempts).toBe(oldClaim.attempts + 1)
    expect(
      await failJob('ai_report', key, {
        message: 'late',
        attempt: oldClaim.attempts,
        leaseToken: oldClaim.lease_token,
      }),
    ).toBe('lease_lost')
    expect(await completeJob('ai_report', key, oldClaim.attempts, oldClaim.lease_token)).toBe(false)
    await withHistoryStoreOrThrow(async (db) => {
      await db`update server_jobs set started_at = now() - interval '1 hour' where key = ${key};`
    })
    expect(await renewJobClaim('ai_report', key, newClaim.attempts, newClaim.lease_token)).toBe(
      true,
    )
    expect((await reclaimStuckJobs('ai_report', 60_000)).map((job) => job.key)).not.toContain(key)
    expect(await completeJob('ai_report', key, newClaim.attempts, newClaim.lease_token)).toBe(true)
  })

  test('deleting an analysis revokes history and leaves durable artifact cleanup', async () => {
    const orgId = `fixture|deletion-${randomUUID()}`
    const jobId = randomUUID()
    const engineId = randomUUID()
    await withHistoryStoreOrThrow(async (db) => {
      await db`
        insert into analysis_history (auth0_id, server_job_id, engine_job_id, model)
        values (${orgId}, ${jobId}, ${engineId}, 'fixture');
      `
    })

    await cancelAnalysis(orgId, jobId)
    expect(await deleteAnalysis(orgId, jobId)).toBe(true)
    await confirmEngineCancellation(jobId, false)
    expect(await getAnalysisByServerJobId(jobId)).toBeNull()
    expect(await takePendingCancellations()).toContainEqual({
      key: jobId,
      engine_job_id: engineId,
      remove_artifacts: true,
    })
    await persistAnalysisStatus(
      {
        serverJobId: jobId,
        engineJobId: engineId,
        sessionToken: null,
        playerIndex: null,
        model: 'fixture',
        status: {
          stage: 6,
          stage_name: 'Complete',
          progress: 100,
          complete: true,
          video_ready: true,
          summary: null,
          error: null,
          error_code: null,
          retryable: false,
        },
      },
      true,
    )
    expect(await getAnalysisByServerJobId(jobId)).toBeNull()
  })
  test('serves private partial media responses with the correct status and byte headers', async () => {
    const jobId = randomUUID()
    const engineId = randomUUID()
    await withHistoryStoreOrThrow(async (db) => {
      await db`
        insert into analysis_history (server_job_id, engine_job_id, model)
        values (${jobId}, ${engineId}, 'fixture');
      `
    })
    const fixture = Bun.serve({
      hostname: '127.0.0.1',
      port: 18001,
      fetch(request) {
        const url = new URL(request.url)
        const range = request.headers.get('range')
        if (url.pathname === `/download/${engineId}`) {
          return Response.redirect(new URL('/signed-object', url).toString(), 302)
        }
        if (url.pathname !== '/signed-object') return new Response(null, { status: 404 })
        if (request.headers.has('x-request-id')) return new Response(null, { status: 403 })
        if (range === 'bytes=3-5') {
          return new Response('345', {
            status: 206,
            headers: { 'content-range': 'bytes 3-5/10', 'content-length': '3' },
          })
        }
        return new Response(null, {
          status: 416,
          headers: { 'content-range': 'bytes */10' },
        })
      },
    })
    try {
      const url = `http://localhost/api/download/${jobId}`
      const partial = await downloadRoute.handle(
        new Request(url, { headers: { Range: 'bytes=3-5' } }),
      )
      expect(partial.status).toBe(206)
      expect(partial.headers.get('content-range')).toBe('bytes 3-5/10')
      expect(partial.headers.get('content-length')).toBe('3')
      expect(partial.headers.get('cache-control')).toBe('private, no-store')
      expect(await partial.text()).toBe('345')

      const unsatisfiable = await downloadRoute.handle(
        new Request(url, { headers: { Range: 'bytes=20-' } }),
      )
      expect(unsatisfiable.status).toBe(416)
      expect(unsatisfiable.headers.get('content-range')).toBe('bytes */10')
    } finally {
      fixture.stop(true)
    }
  })

  test('serializes daily quota reservations and keeps them after an analysis is deleted', async () => {
    const orgId = `fixture|quota-${randomUUID()}`
    const previousLimit = process.env.ORG_DAILY_ANALYSIS_LIMIT
    process.env.ORG_DAILY_ANALYSIS_LIMIT = '1'
    try {
      const entries = [randomUUID(), randomUUID()]
      const results = await Promise.allSettled(
        entries.map((id) =>
          enqueueAnalysis(
            {
              server_job_id: id,
              engine_job_id: id,
              session_token: null,
              player_index: null,
              video_key: null,
            },
            {
              serverJobId: id,
              engineJobId: id,
              sessionToken: null,
              playerIndex: null,
              model: 'fixture',
              auth0Id: orgId,
              clientIp: null,
              userAgent: null,
            },
            orgId,
          ),
        ),
      )
      expect(results.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
      expect(results.find((outcome) => outcome.status === 'rejected')).toMatchObject({
        reason: { reason: 'quota' },
      })
      const admitted = entries[results.findIndex((outcome) => outcome.status === 'fulfilled')]
      expect(await deleteAnalysis(orgId, admitted)).toBe(true)
      expect(await countTodayOrgAnalyses(orgId)).toBe(1)
    } finally {
      if (previousLimit === undefined) delete process.env.ORG_DAILY_ANALYSIS_LIMIT
      else process.env.ORG_DAILY_ANALYSIS_LIMIT = previousLimit
    }
  })

  test('anonymous analysis capacity is shared across IPs and retries remain idempotent at the limit', async () => {
    const previous = process.env.ANON_DAILY_ANALYSIS_LIMIT
    process.env.ANON_DAILY_ANALYSIS_LIMIT = '1'
    const key = randomUUID()
    const ids: string[] = []
    const admit = (ip: string, retryKey: string) => {
      const id = randomUUID()
      ids.push(id)
      return enqueueAnalysis(
        {
          server_job_id: id,
          engine_job_id: id,
          session_token: null,
          player_index: null,
          video_key: null,
        },
        {
          serverJobId: id,
          engineJobId: id,
          sessionToken: null,
          playerIndex: null,
          model: 'fixture',
          auth0Id: null,
          clientIp: ip,
          userAgent: null,
          idempotencyKey: retryKey,
        },
      )
    }
    try {
      const retries = await Promise.all([admit('192.0.2.1', key), admit('192.0.2.1', key)])
      expect(retries[0].serverJobId).toBe(retries[1].serverJobId)
      await expect(admit('192.0.2.2', randomUUID())).rejects.toMatchObject({
        reason: 'anonymous_quota',
      })
    } finally {
      if (previous === undefined) delete process.env.ANON_DAILY_ANALYSIS_LIMIT
      else process.env.ANON_DAILY_ANALYSIS_LIMIT = previous
      await withHistoryStoreOrThrow(async (db) => {
        await db`delete from usage_records where analysis_job_id = any(${ids}::text[])`
        await db`delete from server_jobs where key = any(${ids}::text[])`
        await db`delete from analysis_history where server_job_id = any(${ids}::text[])`
      })
    }
  })

  test('concurrent retries with one idempotency key admit exactly one analysis', async () => {
    const owner = `fixture|idem-${randomUUID()}`
    const key = `retry-${randomUUID()}`
    const ids = [randomUUID(), randomUUID()]
    const engineIds = ids.map(() => randomUUID())

    const outcomes = await Promise.all(
      ids.map((id, i) =>
        enqueueAnalysis(
          {
            server_job_id: id,
            engine_job_id: engineIds[i],
            session_token: null,
            player_index: null,
            video_key: null,
          },
          {
            serverJobId: id,
            engineJobId: engineIds[i],
            sessionToken: null,
            playerIndex: null,
            model: 'fixture',
            auth0Id: owner,
            clientIp: null,
            userAgent: null,
            idempotencyKey: key,
          },
        ),
      ),
    )

    const effective = new Set(outcomes.map((outcome) => outcome.serverJobId))
    expect(effective.size).toBe(1)
    expect(outcomes.filter((outcome) => outcome.duplicate === false)).toHaveLength(1)

    const [jobId] = [...effective]
    const history = await withHistoryStoreOrThrow(
      (db) => db<{ server_job_id: string }[]>`
        select server_job_id from analysis_history where idempotency_key = ${key};
      `,
    )
    expect(history).toHaveLength(1)
    expect(history[0].server_job_id).toBe(jobId)

    const queued = await withHistoryStoreOrThrow(
      (db) => db<{ key: string }[]>`
        select key from server_jobs where kind = 'analysis' and key = ${jobId};
      `,
    )
    expect(queued).toHaveLength(1)
  })
  test('same retry key is isolated between requesters in one organization', async () => {
    const owner = 'fixture|batch-' + randomUUID()
    const key = 'batch-' + randomUUID()
    const admit = (requestedBy: string) => {
      const id = randomUUID()
      const engineId = randomUUID()
      return enqueueAnalysis(
        {
          server_job_id: id,
          engine_job_id: engineId,
          session_token: null,
          player_index: null,
          video_key: null,
        },
        {
          serverJobId: id,
          engineJobId: engineId,
          sessionToken: null,
          playerIndex: null,
          model: 'fixture',
          auth0Id: owner,
          requestedBy,
          clientIp: null,
          userAgent: null,
          idempotencyKey: key,
        },
      )
    }
    const first = await admit('fixture|one')
    const second = await admit('fixture|two')
    const retry = await admit('fixture|one')
    expect(first.serverJobId).not.toBe(second.serverJobId)
    expect(retry.serverJobId).toBe(first.serverJobId)
    expect(retry.duplicate).toBe(true)
  })
})
