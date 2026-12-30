import { describe, expect, test } from 'bun:test'
import type { SQL } from 'bun'

import { withTransaction } from '../src/lib/historyStore'
import { acceptInvite } from '../src/lib/invites'
import { inviteOrgMember } from '../src/lib/orgMembers'
import { persistFindings } from '../src/lib/findings'
import { persistPlayerEvents } from '../src/lib/registry'
import { getAnalysisOwner } from '../src/lib/analyses'

type SqlCall = { sql: string; values: unknown[] }

function fakeDb(responses: Array<unknown[] | ((sql: string, values: unknown[]) => unknown[])>) {
  const calls: SqlCall[] = []
  let i = 0
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?').replace(/\s+/g, ' ').trim()
    calls.push({ sql, values })
    const resp = responses[Math.min(i, responses.length - 1)]
    i += 1
    const out = typeof resp === 'function' ? resp(sql, values) : resp
    return Promise.resolve(out ?? [])
  }
  fn.begin = async (cb: (tx: SQL) => Promise<unknown>) => cb(fn as unknown as SQL)
  fn.unsafe = async (_sql: string, _params: unknown[]) => {
    calls.push({ sql: _sql, values: _params })
    const resp = responses[Math.min(i, responses.length - 1)]
    i += 1
    const out = typeof resp === 'function' ? resp(_sql, _params) : resp
    return out ?? []
  }
  return { db: fn as unknown as SQL, calls }
}

describe('atomicity/transaction helpers', () => {
  test('withTransaction is exported as a function', () => {
    expect(typeof withTransaction).toBe('function')
  })

  test('acceptInvite rejects missing token without touching DB', async () => {
    const res = await acceptInvite('', 'auth0|u1')
    expect(res).toEqual({ ok: false, error: 'Invalid or expired invitation' })
  })

  test('acceptInvite maps DB-unavailable errors to service unavailable', async () => {
    // In test env DATABASE_URL is typically unset, so the throwing store path
    // surfaces as a controlled "service unavailable" result (not a thrown leak).
    const res = await acceptInvite('a'.repeat(64), 'auth0|u1')
    // Either service unavailable (no DB) or invalid/expired if a DB is wired.
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(['Invitation service unavailable', 'Invalid or expired invitation']).toContain(
        res.error,
      )
    }
  })

  test('inviteOrgMember uses provided tx and does not require global store', async () => {
    // Responses in order: select coach_users, select existing member, insert returning, loadMemberById select
    const { db, calls } = fakeDb([
      [{ auth0_id: 'auth0|member' }], // coach_users lookup
      [], // existing member lookup
      [{ id: 'm-1' }], // insert returning id
      [
        {
          id: 'm-1',
          member_auth0_id: 'auth0|member',
          member_email: 'm@example.com',
          role: 'head_coach',
          grants: [],
          status: 'active',
          display_name: 'M',
          picture: null,
          created_at: '2026-01-01T00:00:00Z',
        },
      ], // loadMemberById
    ])

    const member = await inviteOrgMember(
      'auth0|org',
      'auth0|inviter',
      { email: 'M@Example.com', role: 'head_coach' },
      db,
    )

    expect(member?.id).toBe('m-1')
    expect(member?.role).toBe('head_coach')
    // Ensure we actually used the provided tx (queries ran).
    const sqls = calls.map((c) => c.sql.toLowerCase())
    expect(calls[0].sql.toLowerCase()).toContain(
      'select auth0_id from coach_users where lower(trim(email))',
    )
    expect(calls[0].sql.toLowerCase()).toContain('email_verified = true')
    expect(calls[0].values).toEqual(['m@example.com'])
    expect(sqls.some((s) => s.includes('insert into org_members'))).toBe(true)
    expect(sqls.some((s) => s.includes('from org_members'))).toBe(true)
  })

  test('inviteOrgMember refuses to invite the org owner identity', async () => {
    const { db, calls } = fakeDb([
      [{ auth0_id: 'auth0|org' }], // resolves to org owner
    ])
    const member = await inviteOrgMember(
      'auth0|org',
      'auth0|inviter',
      { email: 'owner@example.com', role: 'head_coach' },
      db,
    )
    expect(member).toBeNull()
    // Only the lookup should run.
    expect(calls.length).toBe(1)
  })

  test('inviteOrgMember returns null for empty email', async () => {
    const { db, calls } = fakeDb([])
    const member = await inviteOrgMember(
      'auth0|org',
      'auth0|inviter',
      { email: '   ', role: 'head_coach' },
      db,
    )
    expect(member).toBeNull()
    expect(calls.length).toBe(0)
  })

  test('persistFindings uses provided tx for atomic replace (delete then inserts)', async () => {
    const { db, calls } = fakeDb([[], [], []])
    await persistFindings(
      'job-1',
      [
        { id: 'f1', category: 'footwork', confidence: 0.9 },
        { id: 'f2', category: 'balance', confidence: 0.8 },
      ],
      db,
    )

    expect(calls.length).toBe(3) // 1 delete + 2 inserts
    expect(calls[0].sql.toLowerCase()).toContain('delete from findings')
    expect(calls[0].values).toEqual(['job-1'])
    expect(calls[1].sql.toLowerCase()).toContain('insert into findings')
    expect(calls[2].sql.toLowerCase()).toContain('insert into findings')
  })

  test('persistFindings with provided tx filters invalid rows', async () => {
    const { db, calls } = fakeDb([[]])
    await persistFindings(
      'job-1',
      [{ id: '' }, null, { nope: true }] as unknown as Parameters<typeof persistFindings>[1],
      db,
    )
    // Only delete should run when nothing valid remains.
    expect(calls.length).toBe(1)
    expect(calls[0].sql.toLowerCase()).toContain('delete from findings')
  })

  test('persistPlayerEvents uses provided tx for atomic replace', async () => {
    const { db, calls } = fakeDb([[], [], []])
    await persistPlayerEvents(
      'job-1',
      'auth0|org',
      '11111111-1111-1111-1111-111111111111',
      [
        { event_type: 'jump', timestamp: 1.2, form_score: 7 },
        { event_type: 'landing', timestamp: 2.0, form_score: 6 },
      ],
      db,
    )
    expect(calls.length).toBe(3) // delete + 2 inserts
    expect(calls[0].sql.toLowerCase()).toContain('delete from player_events')
    expect(calls[1].sql.toLowerCase()).toContain('insert into player_events')
  })

  test('getAnalysisOwner uses provided tx without global store', async () => {
    const { db, calls } = fakeDb([
      [{ auth0_id: 'auth0|org', requested_by: 'auth0|u1', student_id: 's1' }],
    ])
    const owner = await getAnalysisOwner('job-1', db)
    expect(owner).toEqual({ auth0_id: 'auth0|org', requested_by: 'auth0|u1', student_id: 's1' })
    expect(calls.length).toBe(1)
    expect(calls[0].sql.toLowerCase()).toContain('select auth0_id, requested_by, student_id')
  })
})
