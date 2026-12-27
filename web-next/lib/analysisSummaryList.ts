/** Shared projection for analysis lists/sidebars. */
import { readSummaryRecord } from '@/lib/analysis'

export type AnalysisListEntry = {
  server_job_id: string
  display_name: string | null
  file_name: string | null
  requested_at: string | null
  complete: boolean
  stage_name: string | null
  sport: string | null
}

export function readAnalysisListEntry(row: unknown): AnalysisListEntry | null {
  const rec = row && typeof row === 'object' ? (row as Record<string, unknown>) : null
  if (!rec) return null

  const summary = readSummaryRecord(rec.summary_json)
  const serverJobId = typeof rec.server_job_id === 'string' ? rec.server_job_id : ''
  if (!serverJobId) return null

  return {
    server_job_id: serverJobId,
    display_name: typeof rec.display_name === 'string' ? rec.display_name : null,
    file_name: typeof rec.file_name === 'string' ? rec.file_name : null,
    requested_at: typeof rec.requested_at === 'string' ? rec.requested_at : null,
    complete: Boolean(rec.complete),
    stage_name: typeof rec.stage_name === 'string' ? rec.stage_name : null,
    sport:
      typeof summary?.sport === 'string'
        ? summary.sport
        : typeof rec.sport === 'string'
          ? rec.sport
          : null,
  }
}

export function readAnalysisListEntries(
  rows: readonly unknown[] | null | undefined,
): AnalysisListEntry[] {
  return (rows ?? []).map(readAnalysisListEntry).filter((a): a is AnalysisListEntry => a !== null)
}
