import type { Metadata } from 'next'
import { cache } from 'react'
import { unstable_noStore as noStore } from 'next/cache'
import { ClockIcon, LinkIcon } from 'lucide-react'
import { resolveShareToken } from '@/lib/aiReports'
import type { SharedAnalysis } from '@/lib/aiReports'
import FindingsTimeline from '@/components/FindingsTimeline'
import ProStatsPanel from '@/components/analysis/ProStatsPanel'
import type { CoachAIError } from '@/types'
import { formatDateLong } from '@/lib/date'
import { readAnalysisSummary } from '@/lib/analysisSummary'
import { formatFailureNoteDetail, formatProvenanceShare } from '@/lib/analysisSummaryCompat'
import { readSummaryRecord } from '@/lib/analysis'
import {
  eventStateBadgeLabel,
  formatConfidencePercent,
  formatCoveragePercent,
  formatFormScore,
  formatMetric,
} from '@/lib/analysisDisplay'

// Public share page for players/coaches who receive a share link. No login is
// required: the backend resolves the token out-of-band and returns a read-only
// slice of the analysis. Lives under /share/<token> (outside the coach-only
// dashboard layout).

// generateMetadata and the page body both need the token resolution; React's
// per-request cache turns that into one backend call instead of two (each call
// would otherwise wake a sleeping API twice). Never a cross-request cache:
// share links are token-scoped and private.
const resolveShare = cache(resolveShareToken)

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>
}): Promise<Metadata> {
  const { token } = await params
  try {
    const res = await resolveShare(token)
    const label = res.analysis.display_name || res.server_job_id.slice(0, 8)
    return {
      title: `${label} | CoachXYZ`,
      description: 'Shared analysis from CoachXYZ.',
    }
  } catch {
    return { title: 'Shared analysis | CoachXYZ' }
  }
}

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  noStore()
  const { token } = await params

  let data: SharedAnalysis | null = null
  let problem: { expired: boolean; message: string } | null = null
  try {
    data = await resolveShare(token)
  } catch (err) {
    const e = err as CoachAIError
    problem = {
      expired: e.code === 'SHARE_EXPIRED',
      message: e.message ?? 'This share link is no longer available.',
    }
  }

  if (problem || !data) {
    return (
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center px-6 py-16 text-center"
      >
        <div className="border-border bg-card w-full rounded-[6px] border p-10">
          <div className="text-muted-foreground mx-auto mb-4 flex size-14 items-center justify-center rounded-full border border-border">
            {problem?.expired ? <ClockIcon className="size-6" /> : <LinkIcon className="size-6" />}
          </div>
          <h1 className="text-foreground mt-4 text-[26px] font-bold tracking-[-0.015em]">
            {problem?.expired ? 'Share link expired' : 'Link not found'}
          </h1>
          <p className="text-muted-foreground mt-2 text-body">{problem?.message}</p>
          <p className="text-muted-foreground mt-1 text-meta">
            Ask the coach who shared it to create a new link.
          </p>
        </div>
      </main>
    )
  }

  const view = readAnalysisSummary(data.analysis.summary_json)
  const hasSummary = readSummaryRecord(data.analysis.summary_json) !== null
  const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
  const toRecord = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  const findings = view.findings
  const shotEvents = view.shotEvents
  const tips = view.focusAreas
  const strengths = view.strengths
  const keyInsights = view.keyInsights
  const narrative = view.narrative.length > 0 ? view.narrative : null
  const tactical = view.tacticalSummary
  const scopeNote = view.scopeNote
  const needsReview = view.needsReview
  const qualityIssues = view.qualityIssues
  const failureDetails = view.failures.map(formatFailureNoteDetail).filter(Boolean)
  const confidence = view.confidence
  const confidenceDetail = view.confidenceDetail
  const compositeContext = view.composite
    ? [
        view.composite.scoredEvents !== null && view.composite.consideredEvents !== null
          ? `${view.composite.scoredEvents} scored / ${view.composite.consideredEvents} considered`
          : null,
        view.composite.coverage !== null
          ? `coverage ${formatCoveragePercent(view.composite.coverage)}`
          : null,
        view.composite.minimumCoverage !== null
          ? `minimum ${formatCoveragePercent(view.composite.minimumCoverage)}`
          : null,
        view.composite.method ? `method ${view.composite.method}` : null,
        view.composite.status ? `status ${view.composite.status}` : null,
        view.composite.reason ? `reason: ${view.composite.reason}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  const eventDetectionSummary = view.eventDetection
    ? [
        view.eventDetection.method ? `method ${view.eventDetection.method}` : null,
        view.eventDetection.validationStatus
          ? `validation ${view.eventDetection.validationStatus}`
          : null,
        view.eventDetection.rejected !== null ? `rejected ${view.eventDetection.rejected}` : null,
        view.eventDetection.note ? view.eventDetection.note : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  const eventCounts = view.eventCounts
  const confirmedEvents = eventCounts.confirmed
  const candidateEvents = eventCounts.candidate
  const uncertainEvents = eventCounts.uncertain
  const sessionMetrics = view.sessionMetrics
  const proStats = view.proStats
  const angle = view.angle
  const angleSource = view.angleSource
  const recommendedAngles = view.recommendedAngles
  const provenanceParts = formatProvenanceShare(view.provenance, {
    fallbackModel: data.analysis.model ?? null,
    fallbackSport: view.sport,
    fallbackSportPackVersion: view.sportPackVersionRaw,
    formatDate: formatDateLong,
  })
    ? formatProvenanceShare(view.provenance, {
        fallbackModel: data.analysis.model ?? null,
        fallbackSport: view.sport,
        fallbackSportPackVersion: view.sportPackVersionRaw,
        formatDate: formatDateLong,
      }).split(' · ')
    : []
  const criteriaRegistry = view.criteriaRegistry
  const truncateText = (value: string, max = 180) =>
    value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value
  const listSummary = (items: string[], empty = '—') => {
    if (items.length === 0) return empty
    if (items.length <= 3) return items.join(', ')
    return `${items.slice(0, 3).join(', ')} +${items.length - 3} more`
  }
  const countOrList = (items: string[], noun: string) => {
    if (items.length === 0) return `0 ${noun}`
    return `${items.length} ${noun}: ${listSummary(items)}`
  }
  const shownMoments = 10
  const label = data.analysis.display_name || data.server_job_id.slice(0, 8)

  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-5xl px-6 py-10 lg:px-8">
      {/* Header */}
      <div className="mb-10">
        <p className="text-muted-foreground mb-3 text-label font-medium uppercase tracking-[0.08em]">
          Shared Analysis
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-foreground text-[30px] font-bold tracking-[-0.015em]">{label}</h1>
          {needsReview ? (
            <span className="rounded-[4px] border border-warning/40 bg-warning/10 px-2 py-0.5 text-meta font-medium text-warning">
              Needs review
            </span>
          ) : null}
        </div>
        <div className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta tabular-nums">
          <span>{formatDateLong(data.analysis.requested_at)}</span>
          {data.analysis.model && <span>{data.analysis.model}</span>}
          {angle ? (
            <span>
              Angle: {angle}
              {angleSource ? ` (${angleSource})` : ''}
            </span>
          ) : null}
        </div>
      </div>

      {/* Stats */}
      {hasSummary ? (
        <div className="mb-8">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              {
                label: 'Experimental Score',
                value: formatFormScore(view.formScore),
                note: compositeContext || null,
              },
              {
                label: 'Confidence',
                value: formatConfidencePercent(confidence),
                note: confidenceDetail,
              },
              {
                label: 'Confirmed Events',
                value: confirmedEvents === null ? '—' : String(confirmedEvents),
                note: null,
              },
              {
                label: 'Link access',
                value: 'Summary only',
                note: null,
              },
            ].map((card) => (
              <div key={card.label} className="border-border bg-card rounded-[6px] border p-5">
                <p className="text-muted-foreground text-label font-medium uppercase tracking-[0.08em]">
                  {card.label}
                </p>
                <p className="text-foreground mt-2 text-[28px] font-semibold leading-none tabular-nums">
                  {card.value}
                </p>
                {card.note ? (
                  <p className="mt-1 text-label text-muted-foreground">{card.note}</p>
                ) : null}
              </div>
            ))}
          </div>
          {candidateEvents > 0 || uncertainEvents > 0 || eventDetectionSummary ? (
            <div className="text-muted-foreground mt-3 space-y-1 text-meta">
              {candidateEvents > 0 || uncertainEvents > 0 ? (
                <p>
                  {candidateEvents > 0 ? (
                    <>
                      <span className="tabular-nums">{candidateEvents}</span> unconfirmed candidate
                      {candidateEvents === 1 ? '' : 's'}
                    </>
                  ) : null}
                  {candidateEvents > 0 && uncertainEvents > 0 ? ' · ' : null}
                  {uncertainEvents > 0 ? (
                    <>
                      <span className="tabular-nums">{uncertainEvents}</span> uncertain
                    </>
                  ) : null}{' '}
                  not included in confirmed performance counts.
                </p>
              ) : null}
              {eventDetectionSummary ? <p>Event detection: {eventDetectionSummary}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {narrative || tactical || scopeNote ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border">
          <div className="border-b border-border px-5 py-3.5">
            <p className="text-lead font-semibold text-foreground">Session summary</p>
          </div>
          <div className="space-y-3 p-5 text-body leading-[1.7] text-foreground">
            {narrative ? <p>{narrative}</p> : null}
            {tactical && tactical !== narrative ? <p>{tactical}</p> : null}
            {scopeNote ? (
              <p className="text-meta text-muted-foreground">Scope: {scopeNote}</p>
            ) : null}
            {qualityIssues.length > 0 ? (
              <p className="text-meta text-muted-foreground">
                Quality notes: {qualityIssues.join('; ')}
              </p>
            ) : null}
            {failureDetails.length > 0 ? (
              <div className="space-y-1">
                {failureDetails.map((note, i) => (
                  <p key={i} className="text-meta text-muted-foreground">
                    {note}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {recommendedAngles.length > 0 ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border">
          <div className="border-b border-border px-5 py-3.5">
            <p className="text-lead font-semibold text-foreground">Recommended angles</p>
          </div>
          <ul className="space-y-2 p-5">
            {recommendedAngles.map((item, i) => (
              <li key={i} className="text-body text-foreground">
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Tips, strengths, drill */}
      {hasSummary && (tips.length > 0 || strengths.length > 0) && (
        <div className="mb-8 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {tips.length > 0 && (
            <div className="border-border bg-card rounded-[6px] border">
              <div className="border-b border-border px-5 py-3.5">
                <p className="text-lead font-semibold text-foreground">Priority Focus</p>
              </div>
              <ul className="space-y-2 p-5">
                {tips.map((tip, i) => (
                  <li key={i} className="text-foreground flex items-start gap-2 text-body">
                    <span className="text-muted-foreground shrink-0 tabular-nums">{i + 1}.</span>
                    {tip}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {strengths.length > 0 && (
            <div className="border-border bg-card rounded-[6px] border">
              <div className="border-b border-border px-5 py-3.5">
                <p className="text-lead font-semibold text-foreground">Strengths</p>
              </div>
              <ul className="space-y-2 p-5">
                {strengths.map((s, i) => (
                  <li key={i} className="text-foreground flex items-start gap-2 text-body">
                    <span className="text-success shrink-0">✓</span>
                    {s}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {view.drillCards.length > 0 ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border">
          <div className="border-b border-border px-5 py-3.5">
            <p className="text-lead font-semibold text-foreground">Drill cards</p>
          </div>
          <div className="grid gap-3 p-5 sm:grid-cols-2">
            {view.drillCards.slice(0, 4).map((card, idx) => (
              <div
                key={`${card.title}-${idx}`}
                className="rounded-[6px] border border-border bg-background p-4"
              >
                <p className="text-body font-medium text-foreground">{card.title}</p>
                {card.why ? (
                  <p className="mt-1 text-meta text-muted-foreground">
                    <span className="font-medium text-foreground">Why:</span> {card.why}
                  </p>
                ) : null}
                {card.cue ? (
                  <p className="mt-1 text-meta text-muted-foreground">
                    <span className="font-medium text-foreground">Cue:</span> {card.cue}
                  </p>
                ) : null}
                {card.reps ? (
                  <p className="mt-1 text-meta text-muted-foreground">
                    <span className="font-medium text-foreground">Reps:</span> {card.reps}
                  </p>
                ) : null}
                {card.successCriteria ? (
                  <p className="mt-1 text-meta text-muted-foreground">
                    <span className="font-medium text-foreground">Success:</span>{' '}
                    {card.successCriteria}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {findings.length > 0 ? (
        <section className="mb-8">
          <FindingsTimeline findings={findings} />
        </section>
      ) : null}

      {/* Shot events / key moments */}
      {shotEvents.length > 0 ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border">
          <div className="border-b border-border px-5 py-3.5">
            <p className="text-lead font-semibold text-foreground">Key moments</p>
            <p className="text-muted-foreground mt-1 text-meta">
              Showing {Math.min(shownMoments, shotEvents.length)} of {shotEvents.length} timeline
              events. Unconfirmed candidates are not confirmed performance.
            </p>
          </div>
          <ul className="p-5 pt-4">
            {shotEvents.slice(0, shownMoments).map((event, i) => {
              const e = event as Record<string, unknown>
              const matchup = toRecord(e.matchup)
              const primary = toRecord(matchup?.primary)
              return (
                <li
                  key={i}
                  className={`flex items-start gap-4 py-3 ${
                    i < Math.min(shownMoments, shotEvents.length) - 1
                      ? 'border-border border-b'
                      : ''
                  }`}
                >
                  {typeof e.timestamp === 'number' && (
                    <span className="text-muted-foreground font-mono text-meta tabular-nums w-16 shrink-0">
                      {mmss(e.timestamp)}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-foreground text-body">{str(e.event_type) ?? 'Event'}</p>
                      {eventStateBadgeLabel(e.event_state) ? (
                        <span className="rounded-full bg-warning/15 px-2 text-label font-medium leading-[18px] text-warning">
                          {eventStateBadgeLabel(e.event_state)}
                        </span>
                      ) : null}
                      {typeof e.form_score === 'number' && Number.isFinite(e.form_score) ? (
                        <span
                          className={`rounded-full px-2 text-label font-medium leading-[18px] tabular-nums ${
                            e.form_score >= 8
                              ? 'text-success bg-success/15'
                              : e.form_score >= 5
                                ? 'text-warning bg-warning/15'
                                : 'text-destructive bg-destructive/10'
                          }`}
                        >
                          {formatFormScore(e.form_score)}
                        </span>
                      ) : e.form_score === null ? (
                        <span className="rounded-full bg-accent px-2 text-label font-medium leading-[18px] text-muted-foreground">
                          Score: —
                        </span>
                      ) : null}
                      {typeof e.confidence === 'number' && Number.isFinite(e.confidence) ? (
                        <span className="text-label text-muted-foreground tabular-nums">
                          confidence {formatConfidencePercent(e.confidence)}
                        </span>
                      ) : null}
                    </div>
                    {str(e.feedback) && (
                      <p className="text-muted-foreground mt-1 text-meta">{str(e.feedback)}</p>
                    )}
                    {str(e.key_observation) && (
                      <p className="text-muted-foreground mt-0.5 text-meta">
                        {str(e.key_observation)}
                      </p>
                    )}
                    {primary?.tracked === false ? (
                      <p className="text-muted-foreground mt-1 text-meta">
                        Primary athlete not reliably tracked for this matchup; values may be
                        limited.
                      </p>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : hasSummary ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border p-5">
          <p className="text-muted-foreground text-body">
            No key moments were detected in this clip.
          </p>
        </div>
      ) : null}

      {sessionMetrics.length > 0 || proStats || keyInsights.length > 0 || tactical ? (
        <section className="border-border bg-card mb-8 rounded-[6px] border p-6 space-y-6">
          <div className="-mx-6 -mt-6 border-b border-border px-6 py-3.5">
            <p className="text-lead font-semibold text-foreground">
              Measured performance & professional stats
            </p>
          </div>
          {sessionMetrics.length > 0 ? (
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
              {sessionMetrics.map((metric) => {
                const value = metric.value
                const unit = metric.unit ?? ''
                const best = typeof metric.best === 'number' ? metric.best : null
                return (
                  <div
                    key={String(metric.key)}
                    className="rounded-[6px] border border-border bg-background px-4 py-3"
                  >
                    <p className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                      {String(metric.label ?? metric.key)}
                    </p>
                    <p className="mt-1 font-semibold text-[24px] leading-none tabular-nums text-foreground">
                      {formatMetric(value, unit)}
                    </p>
                    {best !== null ? (
                      <p className="mt-1 text-meta text-muted-foreground">
                        best {formatMetric(best, unit)}
                      </p>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
          {proStats || keyInsights.length > 0 || tactical ? (
            <ProStatsPanel
              stats={proStats}
              tacticalSummary={tactical}
              keyInsights={keyInsights}
              title="Professional breakdown"
            />
          ) : null}
        </section>
      ) : null}

      {hasSummary &&
      (qualityIssues.length > 0 || failureDetails.length > 0) &&
      !(narrative || tactical || scopeNote) ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border p-5 space-y-1">
          {qualityIssues.length > 0 ? (
            <p className="text-meta text-muted-foreground">
              Quality notes: {qualityIssues.join('; ')}
            </p>
          ) : null}
          {failureDetails.map((note, i) => (
            <p key={i} className="text-meta text-muted-foreground">
              {note}
            </p>
          ))}
        </div>
      ) : null}

      {criteriaRegistry.length > 0 ? (
        <section className="border-border bg-card mb-8 rounded-[6px] border">
          <div className="border-b border-border px-5 py-3.5">
            <p className="text-lead font-semibold text-foreground">Criteria registry</p>
            <p className="mt-1 text-meta text-muted-foreground">
              Research context: implementation and validation status for assessed criteria. Registry
              entries describe support, not validated performance.
            </p>
          </div>
          <div className="space-y-3 p-5">
            {criteriaRegistry.map((entry, i) => {
              const criterionId = entry.criterionId
              const label = entry.label
              const summaryLine = [
                criterionId ? `ID ${criterionId}` : null,
                entry.engineKey ? `engine ${entry.engineKey}` : null,
                entry.evidenceType ? `evidence ${entry.evidenceType}` : null,
                entry.validationStatus ? `validation ${entry.validationStatus}` : null,
                entry.implementation ? `implementation ${entry.implementation}` : null,
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <details
                  key={criterionId ?? `${label}-${i}`}
                  className="rounded-[6px] border border-border bg-background p-4"
                >
                  <summary className="cursor-pointer list-none">
                    <p className="text-body font-medium text-foreground">{label}</p>
                    {summaryLine ? (
                      <p className="mt-1 text-meta text-muted-foreground break-words">
                        {summaryLine}
                      </p>
                    ) : null}
                  </summary>
                  <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-meta sm:grid-cols-2">
                    {entry.measurementType ? (
                      <div>
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Measurement
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words">
                          {entry.measurementType}
                        </dd>
                      </div>
                    ) : null}
                    {entry.calibration ? (
                      <div>
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Calibration
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words">{entry.calibration}</dd>
                      </div>
                    ) : null}
                    {entry.allowedViews.length > 0 ? (
                      <div>
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Allowed views
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words">
                          {listSummary(entry.allowedViews)}
                        </dd>
                      </div>
                    ) : null}
                    {entry.phaseScope.length > 0 ? (
                      <div>
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Phase scope
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words">
                          {listSummary(entry.phaseScope)}
                        </dd>
                      </div>
                    ) : null}
                    {entry.requiredLandmarks.length > 0 || entry.requiredObjects.length > 0 ? (
                      <div className="sm:col-span-2">
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Requirements
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words">
                          {[
                            entry.requiredLandmarks.length > 0
                              ? countOrList(entry.requiredLandmarks, 'landmarks')
                              : null,
                            entry.requiredObjects.length > 0
                              ? countOrList(entry.requiredObjects, 'objects')
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </dd>
                      </div>
                    ) : null}
                    {entry.qualityGate ? (
                      <div className="sm:col-span-2">
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Quality gate
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words">{entry.qualityGate}</dd>
                      </div>
                    ) : null}
                    {entry.paperDefinition ? (
                      <div className="sm:col-span-2">
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Paper definition
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words leading-[1.6]">
                          {truncateText(entry.paperDefinition)}
                        </dd>
                      </div>
                    ) : null}
                    {entry.implementationNote ? (
                      <div className="sm:col-span-2">
                        <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Implementation note
                        </dt>
                        <dd className="text-foreground mt-0.5 break-words leading-[1.6]">
                          {truncateText(entry.implementationNote)}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </details>
              )
            })}
          </div>
        </section>
      ) : null}

      {provenanceParts.length > 0 ? (
        <div className="border-border bg-card mb-8 rounded-[6px] border p-5">
          <p className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Provenance
          </p>
          <p className="mt-2 text-meta text-foreground leading-[1.6]">
            {provenanceParts.join(' · ')}
          </p>
        </div>
      ) : null}

      {!hasSummary ? (
        <div className="border-border bg-card rounded-[6px] border p-6 text-body">
          <p className="text-muted-foreground">This analysis has no summary to display.</p>
        </div>
      ) : null}

      <p className="text-muted-foreground text-center text-meta tabular-nums">
        Shared via CoachXYZ · expires {formatDateLong(data.expires_at)}
      </p>
    </main>
  )
}

// ── Local helpers ────────────────────────────────────────────────────────────

function mmss(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = String(Math.round(seconds % 60)).padStart(2, '0')
  return `${m}:${s}`
}
