import type { AnalysisSummaryProvenance } from './analysisSummary'

export type ProvenanceDiffRow = {
  label: string
  a: string
  b: string
  changed: boolean
}

const FIELDS: Array<{
  key: keyof AnalysisSummaryProvenance
  label: string
  format: (value: AnalysisSummaryProvenance[keyof AnalysisSummaryProvenance]) => string
}> = [
  { key: 'engine', label: 'Engine', format: (v) => (v ? String(v) : '—') },
  { key: 'model', label: 'Model', format: (v) => (v ? String(v) : '—') },
  { key: 'analysisPrompt', label: 'Prompt', format: (v) => (v ? String(v) : '—') },
  { key: 'analyzedAt', label: 'Analyzed at', format: (v) => (v ? String(v) : '—') },
  { key: 'sport', label: 'Sport', format: (v) => (v ? String(v) : '—') },
  {
    key: 'sportPackVersion',
    label: 'Sport pack',
    format: (v) => (v === null || v === undefined ? '—' : `v${String(v)}`),
  },
]

/**
 * Additive beta comparison helper: describes provenance differences between
 * two analyses without judging whether a score comparison is valid. Rows are
 * stable and only include fields the read model knows about.
 */
export function provenanceDiff(
  a: AnalysisSummaryProvenance | null | undefined,
  b: AnalysisSummaryProvenance | null | undefined,
): ProvenanceDiffRow[] {
  return FIELDS.map(({ key, label, format }) => {
    const aText = a ? format(a[key]) : '—'
    const bText = b ? format(b[key]) : '—'
    return { label, a: aText, b: bText, changed: aText !== bText }
  })
}
