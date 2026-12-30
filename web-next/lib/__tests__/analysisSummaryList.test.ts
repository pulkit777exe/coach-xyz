import { describe, expect, test } from 'vitest'

import { readAnalysisListEntry, readAnalysisListEntries } from '../analysisSummaryList'

describe('analysis list projection', () => {
  test('projects a row and reads sport from summary_json or row fallback', () => {
    expect(
      readAnalysisListEntry({
        server_job_id: 'job-1',
        display_name: 'Swing',
        summary_json: { sport: 'baseball' },
        complete: true,
      }),
    ).toMatchObject({
      server_job_id: 'job-1',
      display_name: 'Swing',
      sport: 'baseball',
      complete: true,
    })

    expect(readAnalysisListEntry({ server_job_id: 'job-2', sport: 'tennis' })?.sport).toBe('tennis')
  })

  test('accepts string summary_json, rejects unusable rows, drops invalid entries', () => {
    expect(
      readAnalysisListEntry({ server_job_id: 'job-1', summary_json: '{"sport":"hockey"}' })?.sport,
    ).toBe('hockey')
    expect(readAnalysisListEntry({ display_name: 'x' })).toBeNull()
    expect(readAnalysisListEntry(null)).toBeNull()
    expect(
      readAnalysisListEntries([{ server_job_id: 'job-1' }, { summary_json: {} }, null]),
    ).toHaveLength(1)
  })
})
