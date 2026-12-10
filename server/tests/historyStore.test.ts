import { describe, expect, test } from 'bun:test'

import { isSchemaMissingError } from '../src/lib/historyStore'

describe('isSchemaMissingError', () => {
  test('matches missing relation/table/column errors', () => {
    expect(isSchemaMissingError(new Error('relation "server_jobs" does not exist'))).toBe(true)
    expect(isSchemaMissingError(new Error('column "student_id" does not exist'))).toBe(true)
    expect(isSchemaMissingError(new Error('table sessions does not exist'))).toBe(true)
  })

  test('matches Postgres codes in wrapped messages', () => {
    expect(isSchemaMissingError({ code: '42P01', message: 'boom' })).toBe(true)
    expect(isSchemaMissingError(new Error('PostgresError: 42703'))).toBe(true)
  })

  test('does not match connection or unrelated failures', () => {
    expect(isSchemaMissingError(new Error('Failed to connect'))).toBe(false)
    expect(isSchemaMissingError(new Error('Connection closed'))).toBe(false)
    expect(isSchemaMissingError(new Error('duplicate key value violates unique constraint'))).toBe(
      false,
    )
  })
})
