import { describe, expect, test } from 'bun:test'
import type { SQL } from 'bun'

import { ANALYSIS_DERIVED_TABLES, removeAnalysisDerivedRows } from '../src/lib/analysisAggregate'

function fakeTx() {
  const calls: { sql: string; values: unknown[] }[] = []
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?').replace(/\s+/g, ' ').trim()
    calls.push({ sql, values })
    return Promise.resolve([])
  }
  return { tx: fn as unknown as SQL, calls }
}

describe('removeAnalysisDerivedRows', () => {
  test('no-op on empty ids', async () => {
    const { tx, calls } = fakeTx()
    await removeAnalysisDerivedRows(tx, [])
    expect(calls).toEqual([])
  })

  test('deletes every derived table for ids, not history', async () => {
    const { tx, calls } = fakeTx()
    await removeAnalysisDerivedRows(tx, ['job-1', 'job-2', ''])

    expect(calls.length).toBe(ANALYSIS_DERIVED_TABLES.length + 2) // + training_objectives refs
    const joined = calls.map((c) => c.sql.toLowerCase()).join('\n')
    for (const table of ANALYSIS_DERIVED_TABLES) expect(joined).toContain(`delete from ${table}`)
    expect(joined).toContain('followup_analysis_job_id = null')
    expect(joined).not.toContain('delete from analysis_history')
    for (const call of calls) expect(call.values[0]).toEqual(['job-1', 'job-2'])
  })
})
