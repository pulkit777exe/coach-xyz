'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { mutateJson } from '@/lib/data/client'
import { orgUrl } from '@/lib/data/transport'
import { useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import BrandMark from '@/components/BrandMark'
import { toast } from 'sonner'
import AnalysisTitle from '@/components/AnalysisTitle'
import TimestampPill from '@/components/TimestampPill'
import AnalysisProgress from '@/components/AnalysisProgress'
import ErrorScreen from '@/components/ErrorScreen'
import AnalysisClip, { type AnalysisClipHandle } from '@/components/analysis/AnalysisClip'
import AnalysisQuality from '@/components/analysis/AnalysisQuality'
import DrillCards from '@/components/analysis/DrillCards'
import ProStatsPanel from '@/components/analysis/ProStatsPanel'
import MovementMap from '@/components/analysis/MovementMap'
import FindingsTimeline from '@/components/FindingsTimeline'

const ResultsSummary = dynamic(() => import('@/components/ResultsSummary'), {
  ssr: false,
  loading: () => (
    <div className="flex min-h-screen items-center justify-center pt-20">
      <BrandMark className="size-8" loading />
    </div>
  ),
})
import HistoryChat from '@/components/HistoryChat'
import { readSummaryRecord } from '@/lib/analysis'
import { readAnalysisSummary } from '@/lib/analysisSummary'
import { formatFailureNoteSummary, formatProvenanceDetail } from '@/lib/analysisSummaryCompat'
import {
  eventStateBadgeLabel,
  formatConfidencePercent,
  formatFormScore,
  formatMetric,
  formatRatePercent,
} from '@/lib/analysisDisplay'
import { useAnalysisDetailState } from '@/lib/useAnalysisDetailState'
import type { Matchup, PerformanceMetric } from '@/types'
import {
  cancelAnalysis,
  deleteAnalysis,
  reanalyzeAnalysis,
  type DashboardAnalysis,
} from '@/lib/library'
import AnalysisLinkControl from '@/components/org/AnalysisLinkControl'
import StatusPill from '@/components/org/StatusPill'
import { Button } from '@/components/9ui/ui/button'
import { CopyButton } from '@/components/interior/copy-button'
import { HoldToConfirm } from '@/components/interior/hold-to-confirm'
import { Modal } from '@/components/interior/modal'
import { Drawer } from '@/components/interior/drawer'
import { LoadingButton } from '@/components/interior/loading-button'
import { formatDateTime } from '@/lib/date'

/** Card heading: 16px/600 over a hairline rule that bleeds to the card edges. */
function CardHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-6 -mt-6 mb-4 border-b border-border px-6 py-3.5">
      <h2 className="text-lead font-semibold leading-[1.4] tracking-[-0.01em] text-foreground">
        {children}
      </h2>
    </div>
  )
}

const CHIP_CLASS =
  'inline-flex items-center rounded-[6px] border border-border px-3 py-1.5 text-meta font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer'

function eventMetrics(event: Record<string, unknown>): PerformanceMetric[] {
  return Array.isArray(event.metrics) ? (event.metrics as PerformanceMetric[]) : []
}

function eventMatchup(event: Record<string, unknown>): Matchup | null {
  const raw = event.matchup
  return raw && typeof raw === 'object' ? (raw as Matchup) : null
}

interface AnalysisDetailClientProps {
  auth0Id: string
  jobId: string
  initialData: DashboardAnalysis | null
  initialLoadFailed?: boolean
  canShareTokens?: boolean
  canLinkToStudent?: boolean
  canManageAnalysis?: boolean
  canDeleteAnalysis?: boolean
}

export default function AnalysisDetailClient({
  auth0Id,
  jobId,
  initialData,
  initialLoadFailed = false,
  canShareTokens = true,
  canLinkToStudent = true,
  canManageAnalysis = true,
  canDeleteAnalysis = true,
}: AnalysisDetailClientProps) {
  const router = useRouter()
  const clipRef = useRef<AnalysisClipHandle>(null)
  const [showShareModal, setShowShareModal] = useState(false)
  const [showMetadataDrawer, setShowMetadataDrawer] = useState(false)
  const [reanalyzePending, setReanalyzePending] = useState(false)
  const [reanalyzeConfirm, setReanalyzeConfirm] = useState(false)
  const [cancelPending, setCancelPending] = useState(false)

  const {
    status,
    loading,
    expiredMessage,
    pollError,
    stuckWarning,
    refreshStatus,
    downloadUrl,
    shareUrl,
    shareLoading,
    shareError,
    shareExpires,
    beginShare,
    retryShare,
  } = useAnalysisDetailState({
    auth0Id,
    jobId,
    initialData,
    shareOpen: showShareModal,
  })

  // A route opened while a job is running has an older RSC snapshot. Refresh
  // the persisted metadata once after completion while rendering live results
  // immediately from the authorized terminal status.
  const refreshedJobRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      status?.complete &&
      initialData &&
      !initialData.complete &&
      refreshedJobRef.current !== jobId
    ) {
      refreshedJobRef.current = jobId
      router.refresh()
    }
  }, [status?.complete, initialData, jobId, router])

  const handleReanalyze = async () => {
    if (reanalyzePending) return
    if (!reanalyzeConfirm) {
      setReanalyzeConfirm(true)
      return
    }
    setReanalyzePending(true)
    try {
      const res = await reanalyzeAnalysis(auth0Id, jobId)
      toast.success('Reanalysis queued.')
      setReanalyzeConfirm(false)
      router.push(`/dashboard/analysis/${encodeURIComponent(res.job_id)}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start reanalysis.')
    } finally {
      setReanalyzePending(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center">
        <BrandMark className="size-12 mb-4 text-muted-foreground" loading />
        <p className="text-muted-foreground text-body">Loading analysis...</p>
      </div>
    )
  }

  if (expiredMessage) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
        <div className="max-w-md w-full text-center">
          <svg
            className="size-16 mx-auto mb-6 text-muted-foreground"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
          <h1 className="text-[30px] font-bold tracking-[-0.015em] text-foreground mb-3">
            Analysis Expired
          </h1>
          <p className="text-muted-foreground text-body mb-6">{expiredMessage}</p>
          <Link
            href="/"
            className="inline-block px-4 py-2 rounded-[6px] border border-border text-body font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Start New Analysis
          </Link>
        </div>
      </div>
    )
  }

  if (
    (status && !status.complete) ||
    (pollError && !status && (!initialData || !initialData.complete))
  ) {
    return (
      <AnalysisProgress
        status={status}
        notice={
          pollError ??
          (stuckWarning
            ? 'This analysis is taking longer than usual. You can refresh its status.'
            : null)
        }
        onRefresh={refreshStatus}
        isCancelling={cancelPending}
        onCancel={
          canManageAnalysis && (initialData || status?.job_id)
            ? async () => {
                if (cancelPending) return
                setCancelPending(true)
                try {
                  await cancelAnalysis(auth0Id, jobId)
                  toast.success('Analysis cancelled.')
                  refreshStatus()
                  router.refresh()
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Failed to cancel analysis.')
                } finally {
                  setCancelPending(false)
                }
              }
            : undefined
        }
      />
    )
  }

  if (!initialData && status?.complete && status.error) {
    return (
      <ErrorScreen
        error={{
          code: status.error_code ?? 'ANALYSIS_FAILED',
          message: status.error,
          layer: 'engine',
          retryable: status.retryable,
        }}
        onRetry={() => router.push('/')}
      />
    )
  }

  if (!initialData && status?.complete && status.summary) {
    return <ResultsSummary status={status} jobId={jobId} onReset={() => router.push('/')} />
  }

  if (!initialData) {
    if (initialLoadFailed) {
      return (
        <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
          <div className="max-w-md w-full text-center">
            <h1 className="text-[30px] font-bold tracking-[-0.015em] text-foreground mb-3">
              Couldn&apos;t Load This Analysis
            </h1>
            <p className="text-muted-foreground text-body mb-6">
              The analysis may still be here — we just couldn&apos;t read it. Try again, and check
              your connection if it keeps failing.
            </p>
            <button
              type="button"
              onClick={() => router.refresh()}
              className="inline-block px-4 py-2 rounded-[6px] border border-border text-body font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              Try Again
            </button>
          </div>
        </div>
      )
    }
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
        <div className="max-w-md w-full text-center">
          <h1 className="text-[30px] font-bold tracking-[-0.015em] text-foreground mb-3">
            Analysis Expired
          </h1>
          <p className="text-muted-foreground text-body mb-6">Analysis not found or expired.</p>
          <Link
            href="/"
            className="inline-block px-4 py-2 rounded-[6px] border border-border text-body font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Start New Analysis
          </Link>
        </div>
      </div>
    )
  }

  const data =
    !initialData.complete && status?.complete
      ? {
          ...initialData,
          stage: status.stage,
          stage_name: status.stage_name,
          progress: status.progress,
          complete: true,
          video_ready: status.video_ready,
          summary_json: status.summary,
          error_code: status.error_code ?? null,
          error_message: status.error ?? null,
        }
      : initialData
  const ec: string | null = data.error_code
  const em: string | null = data.error_message

  const summary = readSummaryRecord(data.summary_json)
  const view = readAnalysisSummary(summary)
  const shotEvents = view.shotEvents
  const findings = view.findings
  const focusAreas = view.focusAreas
  const strengths = view.strengths
  const narrative = view.narrative
  const sessionMetrics = view.sessionMetrics
  const proStats = view.proStats
  const tacticalSummary = view.tacticalSummary
  const keyInsights = view.keyInsights
  const eventCounts = view.eventCounts
  const confirmedEvents = eventCounts.confirmed
  const candidateEvents = eventCounts.candidate
  const uncertainEvents = eventCounts.uncertain
  const needsReview = view.needsReview
  const qualityIssues = view.qualityIssues
  const failureNotes = view.failures.map(formatFailureNoteSummary).filter(Boolean)
  const criteriaRegistry = view.criteriaRegistry
  const formScore = view.formScore
  const confidence = view.confidence
  const confidenceDetail = view.confidenceDetail
  const successRate = view.successRate
  const compositeScored = view.composite?.scoredEvents ?? null
  const compositeConsidered = view.composite?.consideredEvents ?? null
  const compositeReason = view.composite?.reason ?? null
  const compositeStatus = view.composite?.status ?? null
  const compositeMethod = view.composite?.method ?? null
  const angle = view.angle
  const angleSource = view.angleSource
  const scopeNote = view.scopeNote
  const recommendedAngles = view.recommendedAngles
  const movementMap = view.movementMap
  const onSeek =
    data.video_ready || view.videoExportAvailable
      ? (seconds: number) => clipRef.current?.seekTo(seconds)
      : undefined
  const chatHref = `/dashboard/analysis/${encodeURIComponent(jobId)}/chat`

  const truncateText = (value: string, max = 180) =>
    value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value
  const listSummary = (items: string[] | undefined, empty = '—') => {
    if (!items || items.length === 0) return empty
    if (items.length <= 3) return items.join(', ')
    return `${items.slice(0, 3).join(', ')} +${items.length - 3} more`
  }
  const countOrList = (items: string[] | undefined, noun: string) => {
    if (!items || items.length === 0) return `0 ${noun}`
    return `${items.length} ${noun}: ${listSummary(items)}`
  }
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
  const provenanceSummary = formatProvenanceDetail(view.provenance)
  const hasProStats = Boolean(proStats || tacticalSummary || keyInsights.length > 0)

  return (
    <div className="mx-auto max-w-[1200px] px-4 sm:px-6 py-6 lg:px-8">
      <nav aria-label="Breadcrumb" className="my-6 pt-4">
        <ol className="flex items-center gap-1.5 text-meta text-muted-foreground">
          <li>
            <Link
              href="/dashboard/history"
              className="hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-[2px]"
            >
              History
            </Link>
          </li>
          <li aria-hidden="true" className="text-muted-foreground/60">
            /
          </li>
          <li aria-current="page" className="text-foreground truncate max-w-[60ch]">
            {data.display_name || data.file_name || 'Untitled'}
          </li>
        </ol>
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div className="min-w-0">
          <AnalysisTitle
            auth0Id={auth0Id}
            jobId={jobId}
            displayName={data.display_name}
            fileName={data.file_name}
            canRename={canManageAnalysis}
          />
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground">
            <span className="tabular-nums">{formatDateTime(data.requested_at)}</span>
            {data.model ? <span>{data.model}</span> : null}
            {data.player_count ? (
              <span className="tabular-nums">
                {data.player_count} player{data.player_count > 1 ? 's' : ''}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={ec ? 'red' : data.complete ? 'green' : 'blue'}>
            {ec ? 'Failed' : data.complete ? 'Complete' : 'In progress'}
          </StatusPill>
          {needsReview ? (
            <span className="rounded-[4px] border border-warning/40 bg-warning/10 px-2 py-0.5 text-meta font-medium text-warning">
              Needs review
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-8">
        {!data.complete && !ec && canManageAnalysis ? (
          <HoldToConfirm
            onConfirm={async () => {
              try {
                await cancelAnalysis(auth0Id, data.server_job_id)
                router.refresh()
              } catch (err) {
                toast.error(err instanceof Error ? err.message : 'Failed to cancel analysis.')
              }
            }}
            confirmLabel="Analysis cancelled"
            aria-label={`Cancel analysis ${data.display_name || data.file_name || 'in progress'}`}
            className="[&_*]:!text-foreground"
          >
            <span className={CHIP_CLASS}>Cancel</span>
          </HoldToConfirm>
        ) : null}
        {data.complete && data.video_ready ? (
          <LoadingButton
            onAction={async () => {
              try {
                const res = await fetch(downloadUrl, { method: 'GET' })
                if (!res.ok) {
                  let message = 'Download failed. Please try again.'
                  try {
                    const body = (await res.json()) as { message?: string; error?: string }
                    message = body.message || body.error || message
                  } catch {
                    // ignore parse failure
                  }
                  await res.body?.cancel().catch(() => undefined)
                  toast.error(message)
                  throw new Error(message)
                }
                await res.body?.cancel().catch(() => undefined)
              } catch (err) {
                if (err instanceof Error && err.message) {
                  throw err
                }
                toast.error('Download failed. Please try again.')
                throw new Error('Download failed')
              }
              const a = document.createElement('a')
              a.href = downloadUrl
              a.target = '_blank'
              a.rel = 'noopener noreferrer'
              document.body.appendChild(a)
              a.click()
              a.remove()
            }}
            pendingLabel="Checking..."
            successLabel="Download started"
            className="!rounded-[6px] !border !border-border !bg-transparent !px-3 !py-1.5 !text-meta !font-medium !text-muted-foreground hover:!bg-accent hover:!text-foreground"
          >
            Download Video
          </LoadingButton>
        ) : null}
        <Button variant="outline" size="sm" onClick={() => setShowMetadataDrawer(true)}>
          View Metadata
        </Button>
        <Link
          href={`/dashboard/compare?a=${encodeURIComponent(data.server_job_id)}`}
          className="inline-flex items-center rounded-[6px] border border-border bg-transparent px-3 py-1.5 text-meta font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          Compare
        </Link>
        {data.reanalyzed_from_job_id ? (
          <Link
            href={`/dashboard/compare?a=${encodeURIComponent(data.reanalyzed_from_job_id)}&b=${encodeURIComponent(data.server_job_id)}`}
            className="inline-flex items-center rounded-[6px] border border-border bg-transparent px-3 py-1.5 text-meta font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Compare with source
          </Link>
        ) : null}
        <Link
          href="/dashboard/new-analysis"
          className="inline-flex items-center rounded-[6px] border border-border bg-transparent px-3 py-1.5 text-meta font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          New analysis
        </Link>
        {canManageAnalysis && status?.complete && !ec && !em ? (
          reanalyzeConfirm ? (
            <div className="flex items-center gap-2 rounded-[6px] border border-warning/40 bg-warning/10 px-2 py-1">
              <span className="text-meta text-foreground">
                Re-run the original clip using its saved athlete and camera view?
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleReanalyze()}
                disabled={reanalyzePending}
              >
                {reanalyzePending ? 'Queuing…' : 'Confirm'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setReanalyzeConfirm(false)}
                disabled={reanalyzePending}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleReanalyze()}
              disabled={reanalyzePending}
            >
              Re-run original clip
            </Button>
          )
        ) : null}
        <CopyButton
          value={data.engine_job_id}
          label="Copy Job ID"
          className="!rounded-[6px] !border !border-border !bg-transparent !px-3 !py-1.5 !text-meta !font-medium !text-muted-foreground hover:!bg-accent hover:!text-foreground"
        />
        {canShareTokens ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              beginShare()
              setShowShareModal(true)
            }}
          >
            Share
          </Button>
        ) : null}
        {canLinkToStudent ? (
          <AnalysisLinkControl
            auth0Id={auth0Id}
            jobId={data.server_job_id}
            initialStudentId={data.student_id}
          />
        ) : null}
        {canDeleteAnalysis ? (
          <HoldToConfirm
            onConfirm={async () => {
              try {
                await deleteAnalysis(auth0Id, data.server_job_id)
                router.push('/dashboard/history')
              } catch (err) {
                toast.error(err instanceof Error ? err.message : 'Failed to delete analysis.')
              }
            }}
            confirmLabel="Analysis deleted"
            aria-label={`Delete analysis ${data.display_name || data.file_name || 'this analysis'}`}
            className="inline-flex items-center rounded-[6px] border border-destructive/30 px-3 py-1.5 text-meta font-medium text-destructive transition-colors hover:bg-destructive/10 [&_*]:!text-foreground"
          >
            Delete
          </HoldToConfirm>
        ) : null}

        <Modal
          open={showShareModal}
          onClose={() => setShowShareModal(false)}
          title="Share Analysis"
          className="[&_*]:!text-foreground"
        >
          <div className="p-6 space-y-4">
            <p className="text-body text-muted-foreground">
              Anyone with this link can view the analysis — no login required.
            </p>
            {shareLoading ? (
              <div className="flex items-center gap-2 text-body text-muted-foreground">
                <BrandMark className="size-4 inline-block" loading />
                Creating share link…
              </div>
            ) : shareError ? (
              <div className="space-y-2">
                <p className="text-meta text-destructive">{shareError}</p>
                <Button variant="outline" size="sm" onClick={retryShare}>
                  Try again
                </Button>
              </div>
            ) : shareUrl ? (
              <>
                <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                  <label htmlFor="analysis-share-url" className="sr-only">
                    Share link
                  </label>
                  <input
                    id="analysis-share-url"
                    type="text"
                    value={shareUrl}
                    readOnly
                    className="min-w-0 flex-1 bg-background border border-border rounded-[6px] px-3 py-2 text-body text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                  <CopyButton
                    value={shareUrl}
                    label="Copy link"
                    className="!rounded-[6px] !border !border-border !bg-transparent !px-3 !py-1.5 !text-meta !font-medium"
                  />
                </div>
                {shareExpires ? (
                  <p className="text-meta text-muted-foreground tabular-nums">
                    Expires {formatDateTime(shareExpires)}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        </Modal>
      </div>

      {pollError && !status?.complete ? (
        <div className="rounded-[6px] border border-warning/30 bg-warning/10 p-4 mb-6 flex flex-wrap items-center justify-between gap-3">
          <p className="text-body text-foreground">{pollError}</p>
          <Button variant="outline" size="sm" onClick={refreshStatus}>
            Retry now
          </Button>
        </div>
      ) : null}

      {ec ? (
        <div className="rounded-[6px] border border-destructive/20 bg-destructive/10 p-5 mb-8">
          <p className="mb-2 text-meta font-medium text-destructive">Analysis error — {ec}</p>
          <p className="text-body text-muted-foreground">
            {em || 'The analysis did not complete successfully.'}
          </p>
        </div>
      ) : null}

      {data.analysis_kind === 'reanalyze' || data.reanalyzed_from_job_id ? (
        <div className="mb-6 rounded-[6px] border border-border bg-card p-4 text-meta text-muted-foreground">
          <span className="font-medium text-foreground">Reanalysis</span>
          {data.reanalyzed_from_job_id ? (
            <>
              {' · source '}
              <Link
                href={`/dashboard/analysis/${encodeURIComponent(data.reanalyzed_from_job_id)}`}
                className="underline underline-offset-2 hover:text-foreground"
              >
                {data.reanalyzed_from_job_id.slice(0, 8)}
              </Link>
            </>
          ) : null}
          {' · uses additional compute/quota; compare against source before trusting changes.'}
        </div>
      ) : null}

      {summary ? (
        <div className="space-y-8">
          <section className="rounded-[6px] border border-border bg-card p-6">
            <CardHeading>Clip overview</CardHeading>
            {narrative ? (
              <p className="text-body leading-[1.7] text-foreground">{narrative}</p>
            ) : (
              <p className="text-body text-muted-foreground">
                No session summary was produced for this analysis.
              </p>
            )}
            <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                {
                  label: 'Experimental Score',
                  value: formatFormScore(formScore),
                  note:
                    compositeScored !== null && compositeConsidered !== null
                      ? `${compositeScored} of ${compositeConsidered} actions scored`
                      : null,
                },
                {
                  label: 'Confidence',
                  value: formatConfidencePercent(confidence),
                  note: confidenceDetail,
                },
                {
                  label: 'Confirmed actions',
                  value: confirmedEvents === null ? '—' : String(confirmedEvents),
                  note: null,
                },
                { label: 'Success Rate', value: formatRatePercent(successRate), note: null },
              ].map((card) => (
                <div
                  key={card.label}
                  className="rounded-[6px] border border-border bg-background p-4"
                >
                  <p className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    {card.label}
                  </p>
                  <p className="mt-2 font-semibold text-[22px] leading-none tabular-nums text-foreground">
                    {card.value}
                  </p>
                  {card.note ? (
                    <p className="mt-1 text-label text-muted-foreground">{card.note}</p>
                  ) : null}
                </div>
              ))}
            </div>
            {candidateEvents > 0 || uncertainEvents > 0 ? (
              <p className="mt-3 text-meta text-muted-foreground">
                {[
                  candidateEvents > 0
                    ? `${candidateEvents} unconfirmed candidate${candidateEvents === 1 ? '' : 's'}`
                    : null,
                  uncertainEvents > 0 ? `${uncertainEvents} uncertain` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}
          </section>

          <AnalysisQuality view={view} />

          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {data.video_ready || view.videoExportAvailable ? (
              <AnalysisClip
                ref={clipRef}
                jobId={jobId}
                shotEvents={shotEvents}
                annotatedReady={data.video_ready}
                exportAvailable={view.videoExportAvailable}
              />
            ) : (
              <section className="rounded-[6px] border border-border bg-card p-6">
                <CardHeading>Video</CardHeading>
                <p className="text-body text-muted-foreground">
                  Annotated video is not available for this analysis.
                </p>
              </section>
            )}
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
              <div className="rounded-[6px] border border-border bg-card p-6">
                <CardHeading>Strengths</CardHeading>
                {strengths.length > 0 ? (
                  <ul className="space-y-2">
                    {strengths.map((s, i) => (
                      <li key={i} className="text-body text-foreground flex items-start gap-2">
                        <span className="text-success shrink-0">✓</span>
                        {s}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-body text-muted-foreground">
                    No strengths were identified for this analysis.
                  </p>
                )}
              </div>
              <div className="rounded-[6px] border border-border bg-card p-6">
                <CardHeading>What to practice</CardHeading>
                {focusAreas.length > 0 ? (
                  <ul className="space-y-2 mb-4">
                    {focusAreas.map((tip, i) => (
                      <li key={i} className="text-body text-foreground flex items-start gap-2">
                        <span className="text-muted-foreground shrink-0 tabular-nums">
                          {i + 1}.
                        </span>
                        {tip}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-body text-muted-foreground mb-4">
                    No specific focus areas were produced.
                  </p>
                )}
                {view.drillCards.length > 0 ? (
                  <DrillCards
                    cards={view.drillCards}
                    chatHref={chatHref}
                    assignment={
                      canLinkToStudent && data.student_id
                        ? { auth0Id, jobId, studentId: data.student_id }
                        : undefined
                    }
                  />
                ) : (
                  <p className="text-meta text-muted-foreground">
                    No drill recommendation available.
                  </p>
                )}
              </div>
            </div>
          </div>

          <section className="rounded-[6px] border border-border bg-card p-6">
            <CardHeading>Evidence & findings</CardHeading>
            {findings.length > 0 ? (
              <FindingsTimeline
                findings={findings}
                onSeek={onSeek}
                onReview={
                  canManageAnalysis
                    ? async (findingId, state, correction) => {
                        await mutateJson(
                          orgUrl(
                            auth0Id,
                            `/analyses/${encodeURIComponent(jobId)}/findings/${encodeURIComponent(findingId)}`,
                          ),
                          'PATCH',
                          { review_state: state, correction },
                        )
                      }
                    : undefined
                }
              />
            ) : (
              <p className="text-body text-muted-foreground">
                No evidence findings were produced for this analysis.
              </p>
            )}
          </section>

          <section className="rounded-[6px] border border-border bg-card p-6">
            <CardHeading>Key events</CardHeading>
            {shotEvents.length > 0 ? (
              <div className="space-y-3">
                {shotEvents.map((event, i) => {
                  const metrics = eventMetrics(event)
                  const matchup = eventMatchup(event)
                  const eventState =
                    typeof event.event_state === 'string' ? event.event_state : null
                  const stateBadge = eventStateBadgeLabel(eventState)
                  const eventScore =
                    event.event_state !== 'candidate' &&
                    event.event_state !== 'uncertain' &&
                    typeof event.form_score === 'number'
                      ? event.form_score
                      : null
                  return (
                    <div key={i} className="rounded-[6px] border border-border bg-background p-4">
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        {Number.isFinite(event.timestamp) ? (
                          <TimestampPill seconds={event.timestamp} format="clock" onSeek={onSeek} />
                        ) : null}
                        <span className="text-body font-medium text-foreground capitalize">
                          {typeof event.event_type === 'string'
                            ? event.event_type.replace(/_/g, ' ')
                            : 'Event'}
                        </span>
                        {stateBadge ? (
                          <span className="text-label font-medium px-2 py-0.5 rounded-full bg-warning/15 text-warning">
                            {stateBadge}
                          </span>
                        ) : (
                          <span className="text-label font-medium px-2 py-0.5 rounded-full bg-accent text-muted-foreground">
                            Confirmed
                          </span>
                        )}
                        {!stateBadge &&
                        typeof event.result === 'string' &&
                        event.result &&
                        event.result !== 'unknown' ? (
                          <span className="text-meta capitalize text-muted-foreground">
                            {event.result.replace(/_/g, ' ')}
                          </span>
                        ) : null}
                        {eventScore !== null ? (
                          <span className="text-label font-medium px-2 py-0.5 rounded-full bg-accent text-muted-foreground">
                            {stateBadge ? 'Pose estimate' : 'Technique'}{' '}
                            <span className="tabular-nums">{formatFormScore(eventScore)}</span>
                          </span>
                        ) : null}
                      </div>
                      {typeof event.key_observation === 'string' && event.key_observation ? (
                        <p className="text-body text-foreground mb-1">{event.key_observation}</p>
                      ) : null}
                      {typeof event.feedback === 'string' &&
                      event.feedback &&
                      event.feedback !== event.key_observation ? (
                        <p className="text-meta text-muted-foreground">{event.feedback}</p>
                      ) : null}
                      {metrics.length > 0 && !matchup?.primary?.metrics?.length ? (
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                          {metrics
                            .filter((metric) => typeof metric.value === 'number')
                            .slice(0, 3)
                            .map((metric) => (
                              <span key={metric.key} className="text-label text-muted-foreground">
                                {metric.label}{' '}
                                <span className="tabular-nums text-foreground">
                                  {formatMetric(metric.value as number, metric.unit)}
                                </span>
                              </span>
                            ))}
                        </div>
                      ) : null}
                      {matchup ? (
                        <div className="mt-3 rounded-[6px] border border-border bg-card p-3">
                          {matchup.primary?.tracked === false ? (
                            <p className="mb-2 text-label text-muted-foreground">
                              Primary athlete not reliably tracked for this matchup; matchup values
                              may be limited.
                            </p>
                          ) : null}
                          <div className="grid gap-3 sm:grid-cols-2">
                            {[
                              { key: 'primary', role: matchup.primary },
                              { key: 'opponent', role: matchup.opponent },
                            ].map(({ key, role }) =>
                              role ? (
                                <div key={key}>
                                  <p className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                                    {role.role}
                                  </p>
                                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                                    {(role.metrics ?? [])
                                      .filter((metric) => typeof metric.value === 'number')
                                      .slice(0, 3)
                                      .map((metric) => (
                                        <span
                                          key={metric.key}
                                          className="text-label text-muted-foreground"
                                        >
                                          {metric.label}{' '}
                                          <span className="tabular-nums text-foreground">
                                            {formatMetric(metric.value as number, metric.unit)}
                                          </span>
                                        </span>
                                      ))}
                                  </div>
                                </div>
                              ) : null,
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="text-body text-muted-foreground">
                No key events were detected. This can happen when events are unclear or not
                confirmed.
              </p>
            )}
          </section>

          <section className="rounded-[6px] border border-border bg-card p-6">
            <CardHeading>Measured performance & stats</CardHeading>
            {sessionMetrics.length > 0 ? (
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 mb-6">
                {sessionMetrics.map((metric) => {
                  const value = metric.value as number
                  const unit = typeof metric.unit === 'string' ? metric.unit : ''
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
            {hasProStats ? (
              <ProStatsPanel
                stats={proStats}
                tacticalSummary={tacticalSummary}
                keyInsights={keyInsights}
              />
            ) : null}
            {sessionMetrics.length === 0 && !hasProStats ? (
              <p className="text-body text-muted-foreground">
                No measured metrics or professional stats are available for this analysis.
              </p>
            ) : null}
          </section>

          {movementMap ? (
            <section className="rounded-[6px] border border-border bg-card p-6">
              <CardHeading>Frame-space activity</CardHeading>
              <MovementMap map={movementMap} />
            </section>
          ) : null}

          <details className="rounded-lg border border-border bg-card px-4 sm:px-6">
            <summary className="cursor-pointer rounded-sm py-4 text-body font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              Analysis method and limitations
            </summary>
            <div className="space-y-4 border-t border-border pb-5 pt-3">
              <div>
                {scopeNote ? (
                  <p className="mt-3 text-meta text-muted-foreground">Scope: {scopeNote}</p>
                ) : null}
                {angle ? (
                  <p className="mt-2 text-meta text-muted-foreground">
                    Angle: {angle}
                    {angleSource ? ` (${angleSource})` : ''}
                  </p>
                ) : null}
                {recommendedAngles.length > 0 ? (
                  <p className="mt-2 text-meta text-muted-foreground">
                    Recommended angles: {recommendedAngles.join(' · ')}
                  </p>
                ) : null}
                {qualityIssues.length > 0 ? (
                  <p className="mt-3 text-meta text-muted-foreground">
                    Quality notes: {qualityIssues.join('; ')}
                  </p>
                ) : null}
                {failureNotes.length > 0 ? (
                  <div className="mt-2 space-y-1">
                    {failureNotes.slice(0, 4).map((note, i) => (
                      <p key={i} className="text-meta text-muted-foreground">
                        {note}
                      </p>
                    ))}
                  </div>
                ) : null}
                {eventDetectionSummary ? (
                  <p className="mt-2 text-meta text-muted-foreground">
                    Event detection: {eventDetectionSummary}
                  </p>
                ) : null}
                {criteriaRegistry.length > 0 ? (
                  <p className="mt-2 text-meta text-muted-foreground">
                    Criteria registry:{' '}
                    <span className="tabular-nums">{criteriaRegistry.length}</span> entr
                    {criteriaRegistry.length === 1 ? 'y' : 'ies'} (research context, not validated
                    performance).
                  </p>
                ) : null}
                {compositeReason || compositeStatus || compositeMethod ? (
                  <p className="mt-2 text-meta text-muted-foreground">
                    Composite:{' '}
                    {[
                      compositeStatus ? `status ${compositeStatus}` : null,
                      compositeMethod ? `method ${compositeMethod}` : null,
                      compositeReason ? `reason ${compositeReason}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ) : null}
              </div>
              {criteriaRegistry.length > 0 ? (
                <div>
                  <h3 className="mb-2 text-body font-semibold text-foreground">
                    Criteria registry
                  </h3>
                  <p className="text-meta text-muted-foreground mb-4">
                    Research context: implementation and validation status for assessed criteria.
                    Registry entries describe support, not validated performance.
                  </p>
                  <div className="space-y-3">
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
                                <dd className="text-foreground mt-0.5 break-words">
                                  {entry.calibration}
                                </dd>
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
                            {entry.requiredLandmarks.length > 0 ||
                            entry.requiredObjects.length > 0 ? (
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
                                <dd className="text-foreground mt-0.5 break-words">
                                  {entry.qualityGate}
                                </dd>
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
                </div>
              ) : null}
            </div>
          </details>

          <section className="rounded-[6px] border border-border bg-card p-6">
            <div className="flex items-center justify-between mb-4 gap-3">
              <div>
                <h2 className="text-lead font-semibold leading-[1.4] tracking-[-0.01em] text-foreground">
                  Chat with AI Coach
                </h2>
                <p className="text-meta text-muted-foreground mt-0.5">
                  Ask questions about evidence, findings, and recommendations. Scores shown are
                  experimental.
                </p>
              </div>
              <Link
                href={`/dashboard/analysis/${jobId}/chat`}
                className="text-meta font-medium text-primary hover:underline"
              >
                Full screen →
              </Link>
            </div>
            <div
              className="rounded-[6px] border border-border bg-background overflow-hidden"
              style={{ height: 'min(500px, 60vh)' }}
            >
              <HistoryChat auth0Id={auth0Id} jobId={jobId} summary={summary} />
            </div>
          </section>
        </div>
      ) : (
        <div className="rounded-[6px] border border-border bg-card p-6">
          <p className="text-body text-muted-foreground">
            {data.complete
              ? 'This analysis completed without a readable summary.'
              : 'Summary is not available yet for this analysis.'}
          </p>
        </div>
      )}

      <Drawer
        open={showMetadataDrawer}
        onOpenChange={setShowMetadataDrawer}
        title="Analysis Metadata"
        side="right"
        className="[&_*]:!text-foreground"
      >
        <div className="p-6 space-y-4">
          <dl className="space-y-3 text-body">
            <div>
              <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                Job ID
              </dt>
              <dd className="text-foreground font-mono text-meta break-all mt-1">
                {data.engine_job_id}
              </dd>
            </div>
            {data.session_token ? (
              <div>
                <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Session Token
                </dt>
                <dd className="text-foreground font-mono text-meta break-all mt-1">
                  {data.session_token}
                </dd>
              </div>
            ) : null}
            {data.completed_at ? (
              <div>
                <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Completed
                </dt>
                <dd className="text-foreground mt-1 tabular-nums">
                  {formatDateTime(data.completed_at)}
                </dd>
              </div>
            ) : null}
            {data.download_count > 0 ? (
              <div>
                <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Downloads
                </dt>
                <dd className="text-foreground mt-1 tabular-nums">{data.download_count}</dd>
              </div>
            ) : null}
            {provenanceSummary ? (
              <div>
                <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Provenance
                </dt>
                <dd className="text-foreground mt-1 text-meta leading-[1.5]">
                  {provenanceSummary}
                </dd>
              </div>
            ) : null}
            {data.reanalyzed_from_job_id || data.analysis_kind === 'reanalyze' ? (
              <div>
                <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Reanalysis lineage
                </dt>
                <dd className="text-foreground mt-1 text-meta leading-[1.5]">
                  {data.analysis_kind === 'reanalyze' ? 'Reanalysis' : 'Analysis'}
                  {data.reanalyzed_from_job_id ? (
                    <>
                      {' · source '}
                      <Link
                        href={`/dashboard/analysis/${encodeURIComponent(data.reanalyzed_from_job_id)}`}
                        className="underline underline-offset-2"
                      >
                        {data.reanalyzed_from_job_id.slice(0, 8)}
                      </Link>
                    </>
                  ) : null}
                </dd>
              </div>
            ) : null}
            {angle || scopeNote ? (
              <div>
                <dt className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Context
                </dt>
                <dd className="text-foreground mt-1 text-meta leading-[1.5]">
                  {[
                    angle ? `Angle ${angle}${angleSource ? ` (${angleSource})` : ''}` : null,
                    scopeNote ? `Scope: ${scopeNote}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      </Drawer>
    </div>
  )
}
