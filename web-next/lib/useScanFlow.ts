'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { scanVideoWithProgress, streamScanProgress } from '@/lib/scan'
import type { CoachAIError } from '@/types'
import { clientError, engineError, toCoachAIError } from '@/lib/errors'
import type { ScanResult, UploadProgress } from '@/types'
import type { AnalysisSelection } from './analysisRoles'
import { ANON_MAX_FILE_SIZE_BYTES, MAX_FILE_SIZE_BYTES } from '@/lib/uploadLimits'

// ── Shared scan flow ─────────────────────────────────────────────────────────
// The scan phase (validate → upload → SSE progress → player select → angle
// management) previously lived twice: once in usePipeline (coach flow) and
// once inline in PlayerHub's AnalyzeVideoCard (player flow). Fixes to one
// (attribution headers, angle passthrough, abort handling) had to be
// replayed in the other. This module owns the scan-phase state machine;
// callers own what happens after player selection via onAnalyze (coach:
// startAnalysis + poll + navigate; player: meStartAnalysis + poll + toast).

export type ScanPhase = 'idle' | 'uploading' | 'scanning' | 'selecting' | 'analyzing' | 'error'

export interface ScanFlowOptions {
  auth0Id: string | null
  requireSelection?: boolean
  /** Kick off analysis for a scanned perspective + player. Rejections are
   * reported back to this module (error state) AND rethrown so callers can
   * react (their own error/toast handling). */
  onAnalyze: (scan: ScanResult, playerIndex: number) => void | Promise<void>
}

export interface ScanFlow {
  phase: ScanPhase
  uploadProgress: UploadProgress | null
  scanResult: ScanResult | null
  angleScans: ScanResult[]
  activeAngle: string
  selectedPlayerIndex: number | null
  errorStatus: CoachAIError | null
  handleFileSelected: (file: File) => void
  handleAddAngle: (file: File, angle: string) => void
  handleAngleChange: (angle: string) => void
  handlePlayerSelected: (playerIndex: number, selection?: AnalysisSelection) => void
  handlePlayersSelected: (playerIndices: number[], selection?: AnalysisSelection) => void
  reset: () => void
  revive: () => void
}

const invalidTypeError = (): CoachAIError =>
  clientError('INVALID_TYPE', 'Please select a valid video file.')

const tooLargeError = (maxBytes: number): CoachAIError =>
  clientError(
    'FILE_TOO_LARGE',
    `File size must be less than ${Math.round(maxBytes / (1024 * 1024))}MB.`,
  )

export function useScanFlow({
  auth0Id,
  onAnalyze,
  requireSelection = false,
}: ScanFlowOptions): ScanFlow {
  const [phase, setPhase] = useState<ScanPhase>('idle')
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)
  const [scanResult, setScanResult] = useState<ScanResult | null>(null)
  const [angleScans, setAngleScans] = useState<ScanResult[]>([])
  const [activeAngle, setActiveAngle] = useState<string>('primary')
  const [selectedPlayerIndex, setSelectedPlayerIndex] = useState<number | null>(null)
  const [errorStatus, setErrorStatus] = useState<CoachAIError | null>(null)

  const mountedRef = useRef(true)
  const activeScanRef = useRef<AbortController | null>(null)
  const scanCancelledRef = useRef(false)
  const scanGenRef = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      activeScanRef.current?.abort()
    }
  }, [])

  const fail = useCallback((e: unknown) => {
    if (!mountedRef.current || scanCancelledRef.current) return
    if (e instanceof Error && e.message === '__STALE_SCAN__') return
    if (e instanceof DOMException && e.name === 'AbortError') return
    setErrorStatus(toCoachAIError(e))
    setPhase('error')
    setUploadProgress(null)
  }, [])

  /**
   * Run one scan round (initial upload or an appended camera angle) with
   * event-driven progress: XHR upload events, then the engine SSE feed. No
   * polling — every state push arrives as an event.
   */
  const runScan = useCallback(
    async (file: File, append?: { sessionToken: string; angle: string }): Promise<ScanResult> => {
      activeScanRef.current?.abort()
      const scanAbort = new AbortController()
      const myGen = ++scanGenRef.current
      activeScanRef.current = scanAbort
      scanCancelledRef.current = false

      setPhase(append ? 'scanning' : 'uploading')
      setUploadProgress({ phase: 'uploading', percent: 0 })

      let scanTimeout = setTimeout(
        () => {
          if (myGen === scanGenRef.current) {
            scanAbort.abort(new DOMException('Scan timed out', 'TimeoutError'))
          }
        },
        10 * 60 * 1000,
      )

      try {
        const result = await scanVideoWithProgress(
          file,
          (progress) => {
            if (mountedRef.current && !scanCancelledRef.current && myGen === scanGenRef.current) {
              setUploadProgress(progress)
              if (progress.phase === 'scanning') setPhase('scanning')
            }
          },
          auth0Id,
          append
            ? { sessionToken: append.sessionToken, angle: append.angle, signal: scanAbort.signal }
            : { signal: scanAbort.signal },
        )
        if (myGen !== scanGenRef.current) throw new Error('__STALE_SCAN__')

        // Upload done — reset budget for the scan stage. Upload has its own
        // XHR timeout; scan progress has an idle watchdog in streamScanProgress.
        clearTimeout(scanTimeout)
        scanTimeout = setTimeout(
          () => {
            if (myGen === scanGenRef.current) {
              scanAbort.abort(new DOMException('Scan timed out', 'TimeoutError'))
            }
          },
          10 * 60 * 1000,
        )

        if (mountedRef.current) {
          setPhase('scanning')
          setUploadProgress({ phase: 'scanning', percent: 0 })
        }

        // Stream real scan progress from engine via SSE (per-angle slot)
        try {
          let sawComplete = false
          for await (const event of streamScanProgress(
            result.session_token,
            scanAbort.signal,
            result.angle ?? append?.angle ?? null,
          )) {
            if (myGen !== scanGenRef.current) throw new Error('__STALE_SCAN__')
            if (event.total > 0) {
              const percent = Math.round((event.current / event.total) * 100)
              if (mountedRef.current) setUploadProgress({ phase: 'scanning', percent })
            }
            if (event.complete) {
              sawComplete = true
              if (event.error) {
                throw engineError('SCAN_FAILED', event.error, true)
              }
              break
            }
          }
          if (!sawComplete && !scanAbort.signal.aborted) {
            throw engineError('SCAN_FAILED', 'Scan progress ended before completion.', true)
          }
        } catch (err: unknown) {
          const signalReason = scanAbort.signal.reason
          const signalTimeout =
            scanAbort.signal.aborted &&
            signalReason instanceof DOMException &&
            signalReason.name === 'TimeoutError'
          const isAbort = err instanceof DOMException && err.name === 'AbortError'
          const isTimeout =
            (err instanceof DOMException && err.name === 'TimeoutError') || signalTimeout
          if (isTimeout) {
            if (myGen !== scanGenRef.current) throw new Error('__STALE_SCAN__')
            throw clientError('REQUEST_TIMEOUT', 'Scan timed out. Please try again.')
          }
          // If aborted (e.g., unmount/cancel), don't throw as a user-facing failure.
          if (isAbort || scanAbort.signal.aborted) {
            if (myGen !== scanGenRef.current) throw new Error('__STALE_SCAN__')
            throw clientError('REQUEST_TIMEOUT', 'Scan cancelled.')
          }
          throw err
        }

        if (myGen !== scanGenRef.current) throw new Error('__STALE_SCAN__')
        return result
      } catch (err) {
        if (myGen !== scanGenRef.current) throw new Error('__STALE_SCAN__')
        throw err
      } finally {
        clearTimeout(scanTimeout)
        if (activeScanRef.current === scanAbort) {
          activeScanRef.current = null
        }
        scanAbort.abort()
      }
    },
    [auth0Id],
  )

  /** Enter the analyzing phase and delegate kickoff to the caller. */
  const beginAnalyze = useCallback(
    async (scan: ScanResult, playerIndex: number) => {
      const generation = scanGenRef.current
      if (mountedRef.current) {
        setSelectedPlayerIndex(playerIndex)
        setPhase('analyzing')
        setUploadProgress(null)
      }
      try {
        await onAnalyze(scan, playerIndex)
      } catch (e: unknown) {
        if (generation !== scanGenRef.current) return
        if (mountedRef.current) {
          setErrorStatus(toCoachAIError(e))
          setPhase('error')
        }
        throw e
      }
    },
    [onAnalyze],
  )

  const handleFileSelected = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('video/')) {
        fail(invalidTypeError())
        return
      }
      // Guests get the tight anonymous cap; signed-in callers the full one.
      const maxBytes = auth0Id ? MAX_FILE_SIZE_BYTES : ANON_MAX_FILE_SIZE_BYTES
      if (file.size > maxBytes) {
        fail(tooLargeError(maxBytes))
        return
      }

      try {
        const result = await runScan(file)
        if (!mountedRef.current) return

        setScanResult(result)
        setAngleScans([result])
        setActiveAngle(result.angle ?? 'primary')
        setUploadProgress(null)

        if (result.player_count === 1 && !requireSelection) {
          const playerIdx = result.players[0]?.player_index ?? 1
          await beginAnalyze(result, playerIdx)
        } else {
          setPhase('selecting')
        }
      } catch (e: unknown) {
        fail(e)
      }
    },
    [auth0Id, runScan, beginAnalyze, fail, requireSelection],
  )

  const handleAddAngle = useCallback(
    async (file: File, angle: string) => {
      if (!scanResult) return
      const maxBytes = auth0Id ? MAX_FILE_SIZE_BYTES : ANON_MAX_FILE_SIZE_BYTES
      if (!file.type.startsWith('video/') || file.size > maxBytes) {
        fail(file.type.startsWith('video/') ? tooLargeError(maxBytes) : invalidTypeError())
        return
      }

      try {
        const result = await runScan(file, {
          sessionToken: scanResult.session_token,
          angle,
        })
        if (!mountedRef.current) return
        const label = result.angle ?? angle
        setAngleScans((prev) => {
          const next = prev.filter((s) => (s.angle ?? 'primary') !== label)
          return [...next, result]
        })
        setScanResult(result)
        setActiveAngle(label)
        setUploadProgress(null)
        setPhase('selecting')
      } catch (e: unknown) {
        fail(e)
      }
    },
    [auth0Id, scanResult, runScan, fail],
  )

  const handleAngleChange = useCallback((angle: string) => {
    setActiveAngle(angle)
    setSelectedPlayerIndex(null)
  }, [])

  const handlePlayersSelected = useCallback(
    async (playerIndices: number[], selection?: AnalysisSelection) => {
      const active =
        angleScans.find((scan) => (scan.angle ?? 'primary') === activeAngle) ?? scanResult
      if (!active) return
      const valid = new Set(active.players.map((player) => player.player_index))
      const indices = [...new Set(playerIndices)].filter((index) => valid.has(index))
      if (!indices[0]) return
      try {
        const selectedScan = {
          ...active,
          ...selection,
          selected_player_indices: indices,
          analysis_group_id: crypto.randomUUID(),
        }
        setScanResult(selectedScan)
        await beginAnalyze(selectedScan, indices[0])
      } catch {
        // beginAnalyze records the error and preserves the selections for replay.
      }
    },
    [angleScans, activeAngle, scanResult, beginAnalyze],
  )

  const handlePlayerSelected = useCallback(
    (index: number, selection?: AnalysisSelection) => handlePlayersSelected([index], selection),
    [handlePlayersSelected],
  )

  const reset = useCallback(() => {
    scanCancelledRef.current = true
    scanGenRef.current += 1
    activeScanRef.current?.abort()
    activeScanRef.current = null
    setPhase('idle')
    setScanResult(null)
    setAngleScans([])
    setActiveAngle('primary')
    setSelectedPlayerIndex(null)
    setErrorStatus(null)
    setUploadProgress(null)
  }, [])

  /**
   * Return to the selecting screen after a recoverable error without
   * discarding the scans (used by retry flows). No-op unless errored.
   */
  const revive = useCallback(() => {
    setErrorStatus(null)
    setPhase((prev) => (prev === 'error' ? 'selecting' : prev))
  }, [])

  return {
    phase,
    uploadProgress,
    scanResult,
    angleScans,
    activeAngle,
    selectedPlayerIndex,
    errorStatus,
    handleFileSelected,
    handleAddAngle,
    handleAngleChange,
    handlePlayerSelected,
    handlePlayersSelected,
    reset,
    revive,
  }
}
