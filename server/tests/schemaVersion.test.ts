import { describe, expect, test } from 'bun:test'

import { SCHEMA_VERSION, schemaVersionVerdict } from '../src/lib/dbSchema'

describe('schemaVersionVerdict', () => {
  test('a database with no recorded version is fresh', () => {
    expect(schemaVersionVerdict(null)).toBe('fresh')
    expect(schemaVersionVerdict(undefined)).toBe('fresh')
  })

  test('the same version is current', () => {
    expect(schemaVersionVerdict(SCHEMA_VERSION)).toBe('current')
  })

  test('an older database is upgraded by this build', () => {
    expect(schemaVersionVerdict(SCHEMA_VERSION - 1)).toBe('upgrade')
  })

  test('a newer database refuses to run (rollback guard)', () => {
    expect(schemaVersionVerdict(SCHEMA_VERSION + 1)).toBe('too-new')
  })

  test('the code version is a positive integer', () => {
    expect(Number.isInteger(SCHEMA_VERSION)).toBe(true)
    expect(SCHEMA_VERSION).toBeGreaterThan(0)
  })
})
