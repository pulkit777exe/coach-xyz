import { describe, expect, it } from 'vitest'
import { provenanceDiff } from '../compareBeta'
import type { AnalysisSummaryProvenance } from '../analysisSummary'

const base: AnalysisSummaryProvenance = {
  engine: 'gemini-2.5',
  model: 'gemini-2.5-pro',
  analysisPrompt: 'v5',
  analyzedAt: '2026-12-01T10:00:00Z',
  sport: 'basketball',
  sportPackVersion: 3,
}

describe('provenanceDiff', () => {
  it('marks identical provenance as unchanged', () => {
    const rows = provenanceDiff(base, { ...base })
    expect(rows).toHaveLength(6)
    expect(rows.every((row) => !row.changed)).toBe(true)
    expect(rows.find((row) => row.label === 'Sport pack')?.a).toBe('v3')
  })

  it('flags changed and missing fields without inventing values', () => {
    const rows = provenanceDiff(base, {
      ...base,
      model: 'gemini-2.5-flash',
      sportPackVersion: null,
    })
    expect(rows.find((row) => row.label === 'Model')).toEqual({
      label: 'Model',
      a: 'gemini-2.5-pro',
      b: 'gemini-2.5-flash',
      changed: true,
    })
    expect(rows.find((row) => row.label === 'Sport pack')?.b).toBe('—')
    expect(rows.find((row) => row.label === 'Engine')?.changed).toBe(false)
  })

  it('handles null provenance gracefully', () => {
    const rows = provenanceDiff(null, base)
    expect(rows[0]?.a).toBe('—')
    expect(rows[0]?.changed).toBe(true)
  })
})
