// ── Analysis detail state ──────────────────────────────────────────────────
// One home for AnalysisDetailClient's async orchestration: job-status
// polling (status/loading/expired/poll-error/stuck states), share-link
// minting with its race guard, and the authorized media URL. The component
// keeps view states (active view, dialogs, drawers), branch JSX, and nav
// glue (router pushes after cancel/delete).

import { useCallback, useEffect, useRef, useState } from 'react'

import { getJobStatus } from './scan'
import { createShareToken } from './aiReports'
import { COLD_START_MAX_FAILURES, startJobPolling, type JobPollingController } from './jobPolling'
import { subscribeReconnect } from './reconnect'
import { useAuthorizedMediaUrl } from './useAuthorizedMediaUrl'
import type { CoachAIError } from '@/lib/data/errors'
import type { JobStatus } from '@/types'
import type { DashboardAnalysis } from './library'

const POLL_TIMEOUT_MS = 12 * 60 * 1000
const STUCK_WARNING_MS = 5 * 60 * 1000
const FALLBACK_POLL_ATTEMPTS = 4

export function useAnalysisDetailState(opts: {
  auth0Id: string
  jobId: string
  initialData: DashboardAnalysis | null
  shareOpen: boolean
}) {
  const { auth0Id, jobId, initialData, shareOpen } = opts
  const [status, setStatus] = useState<JobStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [expiredMessage, setExpiredMessage] = useState<string | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [stuckWarning, setStuckWarning] = useState(false)
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const [shareLoading, setShareLoading] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  const [shareExpires, setShareExpires] = useState<string | null>(null)
  const shareLoadIdRef = useRef(0)
  const pollControllerRef = useRef<JobPollingController | null>(null)
  const downloadUrl = useAuthorizedMediaUrl(jobId)

  useEffect(() => {
    let cancelled = false

    const controller = startJobPolling({
      jobId,
      fetchStatus: getJobStatus,
      isComplete: (s) => s.complete,
      timeoutMs: POLL_TIMEOUT_MS,
      warnAfterMs: STUCK_WARNING_MS,
      maxFailures: COLD_START_MAX_FAILURES,
      onStatus: (s) => {
        if (cancelled) return
        setStatus(s)
        setLoading(false)
        setPollError(null)
      },
      onComplete: (s) => {
        if (cancelled) return
        setStatus(s)
        setLoading(false)
        if (s.error_code === 'JOB_NOT_FOUND' && !initialData) {
          setExpiredMessage(s.error ?? 'Analysis not found or expired.')
        }
      },
      onTransient: (failure) => {
        if (cancelled) return
        setLoading(false)
        setPollError(
          `Connection issue. Retrying... (${failure.attempts}/${FALLBACK_POLL_ATTEMPTS})`,
        )
      },
      onError: (failure) => {
        if (cancelled) return
        setLoading(false)
        if (!failure.hadSucceeded) {
          if (!initialData) {
            setExpiredMessage('Analysis not found or expired.')
          }
        } else {
          setPollError('Unable to update status. Please refresh the page.')
        }
      },
      onWarn: () => {
        if (cancelled) return
        setStuckWarning(true)
      },
    })
    pollControllerRef.current = controller

    return () => {
      cancelled = true
      controller.stop()
    }
  }, [jobId, initialData])

  const loadShare = useCallback(
    (loadId: number, serverJobId: string) => {
      createShareToken(auth0Id, serverJobId)
        .then((res) => {
          if (loadId !== shareLoadIdRef.current) return
          const origin = typeof window !== 'undefined' ? window.location.origin : ''
          setShareUrl(`${origin}${res.url}`)
          setShareExpires(res.expires_at)
        })
        .catch((err) => {
          if (loadId !== shareLoadIdRef.current) return
          setShareError((err as CoachAIError).message ?? 'Failed to create share link')
        })
        .finally(() => {
          if (loadId === shareLoadIdRef.current) setShareLoading(false)
        })
    },
    [auth0Id],
  )

  // Create the share token once the share modal opens; the link is minted per
  // analysis and expires after a fixed window (72h on the server).
  useEffect(() => {
    if (!shareOpen || !initialData) return
    const loadId = ++shareLoadIdRef.current
    loadShare(loadId, initialData.server_job_id)
  }, [shareOpen, initialData, loadShare])

  const dismissStuckWarning = useCallback(() => {
    setStuckWarning(false)
    pollControllerRef.current?.refresh()
  }, [])

  const refreshStatus = useCallback(() => {
    pollControllerRef.current?.refresh()
  }, [])

  // Re-check as soon as the tab is visible / connectivity returns instead of
  // waiting out the next backoff tick. refresh() is a no-op after the poll
  // loop is stopped by completion.
  useEffect(() => subscribeReconnect(refreshStatus), [refreshStatus])

  /** Reset share state and mark a load in flight (called with the modal open). */
  const beginShare = useCallback(() => {
    setShareUrl(null)
    setShareError(null)
    setShareExpires(null)
    setShareLoading(true)
  }, [])

  const retryShare = useCallback(() => {
    if (!initialData) return
    setShareUrl(null)
    setShareError(null)
    setShareExpires(null)
    setShareLoading(true)
    const loadId = ++shareLoadIdRef.current
    loadShare(loadId, initialData.server_job_id)
  }, [initialData, loadShare])

  return {
    status,
    loading,
    expiredMessage,
    pollError,
    stuckWarning,
    dismissStuckWarning,
    refreshStatus,
    downloadUrl,
    shareUrl,
    shareLoading,
    shareError,
    shareExpires,
    beginShare,
    retryShare,
  }
}
