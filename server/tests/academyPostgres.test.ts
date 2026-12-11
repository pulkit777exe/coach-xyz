import { randomUUID } from 'node:crypto'

import { beforeAll, describe, expect, test } from 'bun:test'

import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { setAttendanceBatch } from '../src/lib/orgAttendance'
import { inviteOrgMember, listMembershipsForUser, listOrgMembers } from '../src/lib/orgMembers'

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')('academy workflows on Postgres', () => {
  beforeAll(ensureInitialized, 30_000)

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
    expect(await inviteOrgMember(orgId, orgId, { email: staffEmail, role: 'head_coach' }))
      .toMatchObject({ member_auth0_id: staffId, role: 'head_coach' })
    expect(await inviteOrgMember(orgId, orgId, { email: playerEmail, role: 'player' }))
      .toMatchObject({ member_auth0_id: playerId, role: 'player' })
    expect(await listMembershipsForUser(staffId)).toContainEqual({
      org_auth0_id: orgId,
      role: 'head_coach',
      display_name: 'Academy Owner',
    })
    expect(await listMembershipsForUser(playerId)).toContainEqual({
      org_auth0_id: orgId,
      role: 'player',
      display_name: 'Academy Owner',
    })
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
})
