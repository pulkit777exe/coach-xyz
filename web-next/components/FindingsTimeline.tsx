'use client'

import { useState } from 'react'
import { Button } from '@/components/9ui/ui/button'
import TimestampPill from '@/components/TimestampPill'
import { formatConfidencePercent, formatFormScore } from '@/lib/analysisDisplay'
import { errorMessageOf } from '@/lib/errors'
import type { Finding } from '@/types'

interface FindingsTimelineProps {
  findings: Finding[]
  /** Seconds to seek the video to. Omitted = read-only list. */
  onSeek?: (seconds: number) => void
  /** Coach review handler. Shown only for unreviewed findings when provided. */
  onReview?: (
    findingId: string,
    reviewState: 'approved' | 'flagged',
    correction?: string,
  ) => Promise<void>
}

const SEVERITY_STYLE: Record<string, string> = {
  high: 'text-destructive bg-destructive/10',
  medium: 'text-warning bg-warning/15',
  low: 'text-muted-foreground bg-muted',
}

const BAND_LABEL: Record<string, string> = {
  high: 'High confidence',
  moderate: 'Moderate confidence',
  needs_review: 'Needs review',
}

function compactDiagnostics(finding: Finding): string | null {
  const parts: string[] = []
  if (typeof finding.confidence === 'number' && Number.isFinite(finding.confidence)) {
    parts.push(`confidence ${formatConfidencePercent(finding.confidence)}`)
  }
  if (typeof finding.form_score === 'number' && Number.isFinite(finding.form_score)) {
    parts.push(`score ${formatFormScore(finding.form_score)}`)
  } else if (finding.form_score === null) {
    parts.push('score —')
  }
  if (Array.isArray(finding.evidence_frames) && finding.evidence_frames.length > 0) {
    const shown = finding.evidence_frames.slice(0, 3).join(', ')
    const more = finding.evidence_frames.length > 3 ? ` +${finding.evidence_frames.length - 3}` : ''
    parts.push(`evidence frames ${shown}${more}`)
  }
  if (
    typeof finding.measured_at_timestamp === 'number' &&
    Number.isFinite(finding.measured_at_timestamp)
  ) {
    parts.push(`measured ${finding.measured_at_timestamp.toFixed(1)}s`)
  }
  if (finding.model_versions && typeof finding.model_versions === 'object') {
    const entries = Object.entries(finding.model_versions)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .slice(0, 2)
      .map(([k, v]) => `${k} ${String(v)}`)
    if (entries.length > 0) parts.push(`model ${entries.join(', ')}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export default function FindingsTimeline({ findings, onSeek, onReview }: FindingsTimelineProps) {
  // Local review overrides keyed by finding id — props stay the server
  // truth; overrides apply on top so polling never clobbers a just-made
  // decision before the next fetch.
  const [reviewed, setReviewed] = useState<Record<string, 'approved' | 'flagged'>>({})
  const [corrections, setCorrections] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<Set<string>>(new Set())
  /**
   * The last review WRITE that did not happen. `onReview` is an awaited network call and
   * both call sites pass a promise straight into an `onClick`, so before this existed a
   * rejection escaped `review`'s `try`, surfaced as an unhandled promise rejection, and
   * told the coach nothing: the button simply stopped reading "Saving…" for a decision
   * that was never recorded.
   */
  const [reviewError, setReviewError] = useState<string | null>(null)
  if (!findings || findings.length === 0) return null

  const review = async (id: string, state: 'approved' | 'flagged') => {
    if (!onReview || pending.has(id)) return
    setReviewError(null)
    setPending((prev) => new Set(prev).add(id))
    try {
      await onReview(id, state, corrections[id]?.trim() || undefined)
      setReviewed((prev) => ({ ...prev, [id]: state }))
    } catch (err) {
      // `reviewed` is deliberately NOT advanced — the local override would claim a
      // decision the server never took. The `finally` only releases the spinner.
      setReviewError(errorMessageOf(err, 'Your review could not be saved. Try again.'))
    } finally {
      setPending((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  return (
    <div className="rounded-[6px] border border-border bg-card">
      <div className="px-5 pt-4 pb-2">
        <h3 className="text-meta font-medium text-muted-foreground">
          Key findings · <span className="tabular-nums">{findings.length}</span>
        </h3>
      </div>
      {reviewError && (
        <p role="alert" className="mx-5 mb-2 text-caption leading-[1.5] text-destructive">
          {reviewError}
        </p>
      )}
      <ul className="max-h-64 overflow-y-auto px-3 pb-3 space-y-1">
        {findings.map((finding) => {
          const seconds = (finding.start_ms ?? 0) / 1000
          const override = reviewed[finding.id] as 'approved' | 'flagged' | undefined
          const state: string = override ?? finding.review_state ?? 'auto'
          const severityClass = SEVERITY_STYLE[finding.severity ?? ''] ?? SEVERITY_STYLE.medium
          const isPending = pending.has(finding.id)
          const showReview = onReview && (state === 'auto' || state === 'needs_review')
          const diagnostics = compactDiagnostics(finding)
          const correction = override ? corrections[finding.id]?.trim() : finding.coach_correction
          return (
            <li key={finding.id}>
              <div
                className={`w-full text-left rounded-[4px] border border-transparent px-3 py-2.5 transition-colors ${
                  onSeek ? 'hover:bg-accent' : ''
                }`}
              >
                <button
                  type="button"
                  disabled={!onSeek}
                  onClick={() => onSeek?.(seconds)}
                  className={`w-full text-left rounded-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${onSeek ? 'cursor-pointer' : 'cursor-default'}`}
                  aria-label={`${finding.category ?? 'Finding'} at ${seconds.toFixed(1)} seconds`}
                >
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <TimestampPill seconds={seconds} />
                    <span
                      className={`text-label font-medium px-2 py-0.5 rounded-full ${severityClass}`}
                    >
                      {finding.severity ?? 'medium'}
                    </span>
                    {(BAND_LABEL[finding.confidence_band ?? ''] ?? finding.confidence_band) ? (
                      <span className="text-caption text-muted-foreground">
                        {BAND_LABEL[finding.confidence_band ?? ''] ?? finding.confidence_band}
                      </span>
                    ) : null}
                    {finding.event_state && finding.event_state !== 'confirmed' && (
                      <span className="text-caption font-medium capitalize text-warning">
                        {finding.event_state === 'candidate'
                          ? 'Unconfirmed candidate'
                          : finding.event_state}
                      </span>
                    )}
                    {state === 'needs_review' && (
                      <span className="text-caption font-medium text-warning">Needs review</span>
                    )}
                    {state === 'approved' && (
                      <span className="text-caption font-medium text-primary">Approved</span>
                    )}
                    {state === 'flagged' && (
                      <span className="text-caption font-medium text-destructive">Flagged</span>
                    )}
                  </div>
                  <p className="text-body text-foreground leading-snug capitalize">
                    {(finding.category ?? 'technique').replace(/_/g, ' ')}
                  </p>
                  {finding.observation && (
                    <p className="text-meta text-muted-foreground leading-[1.5] mt-0.5">
                      {finding.observation}
                    </p>
                  )}
                  {finding.feedback && finding.feedback !== finding.observation && (
                    <p className="text-meta text-foreground/90 leading-[1.5] mt-0.5">
                      {finding.feedback}
                    </p>
                  )}
                  {diagnostics ? (
                    <p className="text-label text-muted-foreground leading-[1.5] mt-1 tabular-nums">
                      {diagnostics}
                    </p>
                  ) : null}
                </button>
                {correction ? (
                  <p className="text-body mt-2">Coach correction: {correction}</p>
                ) : null}
                {showReview && (
                  <div className="mt-2 space-y-2">
                    <textarea
                      aria-label="Coach correction"
                      placeholder="Optional correction or review note"
                      className="w-full rounded border border-border bg-background p-2 text-body"
                      maxLength={2000}
                      value={corrections[finding.id] ?? ''}
                      onChange={(e) =>
                        setCorrections((prev) => ({ ...prev, [finding.id]: e.target.value }))
                      }
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 rounded-[6px] text-caption font-medium"
                        disabled={isPending}
                        onClick={() => review(finding.id, 'approved')}
                      >
                        {isPending ? 'Saving…' : 'Approve'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 rounded-[6px] text-caption font-medium text-destructive border-destructive/30"
                        disabled={isPending}
                        onClick={() => review(finding.id, 'flagged')}
                      >
                        {isPending ? 'Saving…' : 'Flag'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
