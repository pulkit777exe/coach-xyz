import Link from 'next/link'
import { redirect } from 'next/navigation'
import { unstable_noStore as noStore } from 'next/cache'
import { getDashboardAnalyses, getDashboardAnalysisDetail, getOrgContext } from '@/lib/serverData'
import { getSession } from '@/lib/session'
import { readAnalysisSummary } from '@/lib/analysisSummary'
import { formatProvenanceDetail } from '@/lib/analysisSummaryCompat'
import { CopyButton } from '@/components/interior/copy-button'

function fmt(v: string | number | null) {
  return v ?? '—'
}
function delta(a: number | null, b: number | null, suffix = '') {
  if (a === null || b === null) return null
  const d = b - a
  if (d === 0) return `no change${suffix}`
  const sign = d > 0 ? '+' : ''
  return `${sign}${Number.isInteger(d) ? d : d.toFixed(1)}${suffix}`
}

function analysisKindLabel(kind: unknown): string {
  return kind === 'reanalyze' ? 'Reanalysis' : 'Standard'
}

function severityCounts(findings: Array<{ severity?: string }>): string {
  if (findings.length === 0) return '—'
  const counts = { high: 0, medium: 0, low: 0, other: 0 }
  for (const f of findings) {
    const sev = typeof f.severity === 'string' ? f.severity.toLowerCase() : ''
    if (sev === 'high') counts.high += 1
    else if (sev === 'medium' || sev === 'med') counts.medium += 1
    else if (sev === 'low') counts.low += 1
    else if (sev) counts.other += 1
  }
  const parts: string[] = []
  if (counts.high) parts.push(`high ${counts.high}`)
  if (counts.medium) parts.push(`med ${counts.medium}`)
  if (counts.low) parts.push(`low ${counts.low}`)
  if (counts.other) parts.push(`other ${counts.other}`)
  return parts.length > 0 ? parts.join(' / ') : 'none labeled'
}

function Stat({
  label,
  a,
  b,
  d,
}: {
  label: string
  a: string | number | null
  b: string | number | null
  d?: string | null
}) {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-border py-3 text-body">
      <div className="text-right tabular-nums text-foreground">{fmt(a)}</div>
      <div className="text-center">
        <div className="text-meta uppercase tracking-[0.08em] text-muted-foreground">{label}</div>
        {d ? <div className="text-meta text-muted-foreground">{d}</div> : null}
      </div>
      <div className="text-left tabular-nums text-foreground">{fmt(b)}</div>
    </div>
  )
}

export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<{ a?: string; b?: string }>
}) {
  noStore()
  const [session, orgCtx, sp] = await Promise.all([getSession(), getOrgContext(), searchParams])
  if (!session) redirect('/auth/login')
  const { auth0Id } = orgCtx
  const list = await getDashboardAnalyses(auth0Id).catch(() => ({
    analyses: [] as Array<Record<string, unknown>>,
  }))
  const analyses = (list.analyses ?? []).slice(0, 40)
  const aId = typeof sp.a === 'string' ? sp.a : ''
  const bId = typeof sp.b === 'string' ? sp.b : ''

  const [aDetail, bDetail] = await Promise.all([
    aId ? getDashboardAnalysisDetail(auth0Id, aId).catch(() => null) : null,
    bId ? getDashboardAnalysisDetail(auth0Id, bId).catch(() => null) : null,
  ])

  const aSum = aDetail?.analysis
    ? readAnalysisSummary(aDetail.analysis.summary_json ?? aDetail.analysis)
    : null
  const bSum = bDetail?.analysis
    ? readAnalysisSummary(bDetail.analysis.summary_json ?? bDetail.analysis)
    : null

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lead font-semibold text-foreground">Compare analyses</h1>
          <p className="text-meta text-muted-foreground">
            Side-by-side comparison (beta). Pick two analyses to compare scores and findings.
          </p>
        </div>
        <Link
          href="/dashboard/history"
          className="text-meta text-muted-foreground hover:text-foreground"
        >
          History
        </Link>
      </div>

      <form className="mb-6 grid gap-3 rounded-[6px] border border-border bg-card p-4 sm:grid-cols-[1fr_1fr_auto]">
        <label className="text-meta text-muted-foreground">
          Analysis A
          <select
            name="a"
            defaultValue={aId}
            className="mt-1 w-full rounded-[6px] border border-input bg-background px-3 py-2 text-body text-foreground"
          >
            <option value="">Select analysis</option>
            {analyses.map((a) => {
              const rec = a as Record<string, unknown>
              const id = String(rec.server_job_id ?? '')
              const label =
                (typeof rec.display_name === 'string' && rec.display_name) ||
                (typeof rec.file_name === 'string' && rec.file_name) ||
                id
              return (
                <option key={id} value={id}>
                  {label}
                </option>
              )
            })}
          </select>
        </label>
        <label className="text-meta text-muted-foreground">
          Analysis B
          <select
            name="b"
            defaultValue={bId}
            className="mt-1 w-full rounded-[6px] border border-input bg-background px-3 py-2 text-body text-foreground"
          >
            <option value="">Select analysis</option>
            {analyses.map((a) => {
              const rec = a as Record<string, unknown>
              const id = String(rec.server_job_id ?? '')
              const label =
                (typeof rec.display_name === 'string' && rec.display_name) ||
                (typeof rec.file_name === 'string' && rec.file_name) ||
                id
              return (
                <option key={id} value={id}>
                  {label}
                </option>
              )
            })}
          </select>
        </label>
        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="rounded-[6px] bg-primary px-4 py-2 text-body font-medium text-primary-foreground"
          >
            Compare
          </button>
          {aId && bId ? (
            <CopyButton
              value={`/dashboard/compare?a=${encodeURIComponent(aId)}&b=${encodeURIComponent(bId)}`}
              label="Copy comparison link"
              className="!px-3 !py-2 !text-body"
            />
          ) : null}
        </div>
      </form>

      {(() => {
        const aSelected = Boolean(aId)
        const bSelected = Boolean(bId)
        const aAvailable = Boolean(aDetail?.analysis && aSum)
        const bAvailable = Boolean(bDetail?.analysis && bSum)
        const aUnavailable = aSelected && !aAvailable
        const bUnavailable = bSelected && !bAvailable

        if (aAvailable && bAvailable && aSum && bSum) {
          const aAnalysis = aDetail!.analysis as Record<string, unknown>
          const bAnalysis = bDetail!.analysis as Record<string, unknown>
          const aProv = formatProvenanceDetail(aSum.provenance)
          const bProv = formatProvenanceDetail(bSum.provenance)
          const aEd = aSum.eventDetection
          const bEd = bSum.eventDetection
          const aEdText = aEd
            ? [
                aEd.method ? `method ${aEd.method}` : null,
                aEd.validationStatus ? `validation ${aEd.validationStatus}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || '—'
            : '—'
          const bEdText = bEd
            ? [
                bEd.method ? `method ${bEd.method}` : null,
                bEd.validationStatus ? `validation ${bEd.validationStatus}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || '—'
            : '—'

          return (
            <div className="rounded-[6px] border border-border bg-card p-4">
              <div className="grid grid-cols-[1fr_auto_1fr] gap-3 pb-3 text-center text-meta font-medium text-muted-foreground">
                <div className="truncate">
                  {(typeof aAnalysis.display_name === 'string' && aAnalysis.display_name) ||
                    (typeof aAnalysis.file_name === 'string' && aAnalysis.file_name) ||
                    'Analysis A'}
                </div>
                <div>Metric</div>
                <div className="truncate">
                  {(typeof bAnalysis.display_name === 'string' && bAnalysis.display_name) ||
                    (typeof bAnalysis.file_name === 'string' && bAnalysis.file_name) ||
                    'Analysis B'}
                </div>
              </div>

              <div className="mb-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-[6px] border border-border bg-background p-3 text-meta text-muted-foreground">
                  <p className="font-medium text-foreground">Analysis A metadata</p>
                  <p>
                    Model:{' '}
                    {typeof aAnalysis.model === 'string' && aAnalysis.model ? aAnalysis.model : '—'}
                  </p>
                  <p>Kind: {analysisKindLabel(aAnalysis.analysis_kind)}</p>
                  <p>
                    Source reanalysis:{' '}
                    {aAnalysis.reanalyzed_from_job_id
                      ? `yes (${String(aAnalysis.reanalyzed_from_job_id).slice(0, 8)})`
                      : 'no'}
                  </p>
                  <p className="break-words">Provenance: {aProv || '—'}</p>
                </div>
                <div className="rounded-[6px] border border-border bg-background p-3 text-meta text-muted-foreground">
                  <p className="font-medium text-foreground">Analysis B metadata</p>
                  <p>
                    Model:{' '}
                    {typeof bAnalysis.model === 'string' && bAnalysis.model ? bAnalysis.model : '—'}
                  </p>
                  <p>Kind: {analysisKindLabel(bAnalysis.analysis_kind)}</p>
                  <p>
                    Source reanalysis:{' '}
                    {bAnalysis.reanalyzed_from_job_id
                      ? `yes (${String(bAnalysis.reanalyzed_from_job_id).slice(0, 8)})`
                      : 'no'}
                  </p>
                  <p className="break-words">Provenance: {bProv || '—'}</p>
                </div>
              </div>

              <Stat
                label="Score"
                a={aSum.formScore}
                b={bSum.formScore}
                d={delta(aSum.formScore, bSum.formScore)}
              />
              <Stat label="Rating" a={aSum.overallRating} b={bSum.overallRating} />
              <Stat
                label="Confidence"
                a={aSum.confidence !== null ? `${Math.round(aSum.confidence * 100)}%` : null}
                b={bSum.confidence !== null ? `${Math.round(bSum.confidence * 100)}%` : null}
                d={delta(
                  aSum.confidence !== null ? Math.round(aSum.confidence * 100) : null,
                  bSum.confidence !== null ? Math.round(bSum.confidence * 100) : null,
                  '%',
                )}
              />
              <Stat
                label="Confirmed events"
                a={aSum.eventCounts.confirmed}
                b={bSum.eventCounts.confirmed}
                d={delta(aSum.eventCounts.confirmed, bSum.eventCounts.confirmed)}
              />
              <Stat
                label="Severity counts"
                a={severityCounts(aSum.findings)}
                b={severityCounts(bSum.findings)}
              />
              <Stat label="Event detection" a={aEdText} b={bEdText} />
              <Stat label="Strengths count" a={aSum.strengths.length} b={bSum.strengths.length} />
              <Stat
                label="Focus areas count"
                a={aSum.focusAreas.length}
                b={bSum.focusAreas.length}
              />
              <Stat
                label="Needs review"
                a={aSum.needsReview ? 'Yes' : 'No'}
                b={bSum.needsReview ? 'Yes' : 'No'}
              />
              <div className="grid gap-4 pt-4 sm:grid-cols-2">
                <div>
                  <p className="text-meta font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    A Focus areas
                  </p>
                  <ul className="mt-2 list-disc list-inside text-body text-muted-foreground">
                    {aSum.focusAreas.slice(0, 4).map((f, i) => (
                      <li key={i}>{f}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="text-meta font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    B Focus areas
                  </p>
                  <ul className="mt-2 list-disc list-inside text-body text-muted-foreground">
                    {bSum.focusAreas.slice(0, 4).map((f, i) => (
                      <li key={i}>{f}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )
        }

        if (aUnavailable || bUnavailable) {
          const parts = [
            aUnavailable ? 'Analysis A' : null,
            bUnavailable ? 'Analysis B' : null,
          ].filter(Boolean)
          return (
            <div className="rounded-[6px] border border-dashed border-border p-8 text-center text-body text-muted-foreground">
              {parts.join(' and ')} unavailable or inaccessible.
            </div>
          )
        }

        return (
          <div className="rounded-[6px] border border-dashed border-border p-8 text-center text-body text-muted-foreground">
            Select two analyses to compare.
          </div>
        )
      })()}
    </div>
  )
}
