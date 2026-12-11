import { describe, expect, test } from 'bun:test'
import type { SQL } from 'bun'

import {
  setAttendanceBatch,
  setAttendanceBatchInTx,
  type AttendanceBatchEntry,
  type AttendanceRecord,
} from '../src/lib/orgAttendance'

type SqlCall = { sql: string; values: unknown[] }

function fakeTx(opts: { failOn?: number } = {}) {
  const calls: SqlCall[] = []
  let i = 0
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?').replace(/\s+/g, ' ').trim()
    calls.push({ sql, values })
    i += 1
    if (opts.failOn === i) return Promise.reject(new Error('boom'))
    const sessionDate =
      typeof values.find((v) => typeof v === 'string' && /\d{4}-\d{2}-\d{2}/.test(v)) === 'string'
        ? (values.find((v) => typeof v === 'string' && /\d{4}-\d{2}-\d{2}/.test(v)) as string)
        : '2026-12-11'
    const record: AttendanceRecord = {
      id: `a-${i}`,
      auth0_id: typeof values[0] === 'string' ? values[0] : 'auth0|org',
      student_id: typeof values[1] === 'string' ? values[1] : 's-1',
      session_date: sessionDate,
      status: 'present',
      note: null,
      created_at: '2026-12-11T00:00:00Z',
      updated_at: '2026-12-11T00:00:00Z',
    }
    return Promise.resolve([record])
  }
  return { tx: fn as unknown as SQL, calls }
}

describe('setAttendanceBatch', () => {
  test('returns [] for an empty batch without requiring a transaction', async () => {
    const result = await setAttendanceBatch('auth0|org', [])
    expect(result).toEqual([])
  })

  test('setAttendanceBatchInTx applies all rows on one provided transaction', async () => {
    const { tx, calls } = fakeTx()
    const entries: AttendanceBatchEntry[] = [
      { studentId: 's-1', sessionDate: '2026-12-11', status: 'present' },
      { studentId: 's-2', sessionDate: '2026-12-11', status: 'absent', note: 'x' },
    ]

    const result = await setAttendanceBatchInTx(tx, 'auth0|org', entries)

    expect(result.length).toBe(2)
    expect(calls.length).toBe(2)
    expect(calls.every((c) => c.sql.toLowerCase().includes('insert into attendance'))).toBe(true)
    expect(calls[0].values[0]).toBe('auth0|org')
  })

  test('a mid-batch failure rejects (caller transaction must roll back earlier rows)', async () => {
    const { tx } = fakeTx({ failOn: 2 })
    const entries: AttendanceBatchEntry[] = [
      { studentId: 's-1', sessionDate: '2026-12-11', status: 'present' },
      { studentId: 's-2', sessionDate: '2026-12-11', status: 'present' },
      { studentId: 's-3', sessionDate: '2026-12-11', status: 'present' },
    ]

    await expect(setAttendanceBatchInTx(tx, 'auth0|org', entries)).rejects.toThrow('boom')
  })
})
