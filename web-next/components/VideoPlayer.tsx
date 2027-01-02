'use client'

import {
  useRef,
  useEffect,
  forwardRef,
  useImperativeHandle,
  useState,
  useCallback,
  useMemo,
  useId,
} from 'react'
import BrandMark from '@/components/BrandMark'
import { getDownloadUrl } from '@/lib/scan'
import type { AnalysisSummary, ShotEvent } from '@/types'

interface VideoPlayerProps {
  jobId: string
  summary?: AnalysisSummary | null
  shotEvents?: ShotEvent[]
  initialView?: 'annotated' | 'source'
  exportAvailable?: boolean
}

export interface VideoPlayerHandle {
  seekTo: (time: number, play?: boolean) => void
}

const SEEK_STEP_S = 5
const SEEK_PAGE_S = 10
const NO_EVENTS: ShotEvent[] = []

export function eventMarkerClass(event: ShotEvent): string {
  if (event.event_state === 'candidate' || event.event_state === 'uncertain') return 'bg-warning'
  if (event.form_score == null) return 'bg-muted-foreground'
  if (event.form_score >= 8) return 'bg-success'
  if (event.form_score >= 5) return 'bg-warning'
  return 'bg-danger'
}

function eventLabel(event: ShotEvent): string {
  if (event.event_state === 'candidate') return 'Unreviewed candidate'
  if (event.event_state === 'uncertain') return 'Uncertain action'
  return eventTypeLabel(event.event_type)
}

function eventScore(event: ShotEvent): number | null {
  return event.event_state === 'candidate' || event.event_state === 'uncertain'
    ? null
    : (event.form_score ?? null)
}

function eventTypeLabel(eventType: unknown): string {
  if (typeof eventType !== 'string' || !eventType) return 'Action'
  const map: Record<string, string> = {
    made: 'Made',
    missed: 'Missed',
    ace: 'Ace',
    fault: 'Fault',
    goal: 'Goal',
    save: 'Save',
    strike: 'Strike',
    ball: 'Ball',
    single: 'Single',
    double: 'Double',
    six: 'Six',
    wicket: 'Wicket',
  }
  return map[eventType] || eventType.replace(/_/g, ' ')
}

function formatSeconds(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '0.0 seconds'
  return `${seconds.toFixed(1)} seconds`
}

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    jobId,
    summary,
    shotEvents = summary?.shot_events ?? NO_EVENTS,
    initialView = 'annotated',
    exportAvailable = false,
  },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const momentsId = useId()
  const [isLoading, setIsLoading] = useState(true)
  const [hasError, setHasError] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [playbackView, setPlaybackView] = useState<'annotated' | 'source'>(initialView)
  const [forceProxy, setForceProxy] = useState(false)
  const resume = useRef<{ time: number; playing: boolean } | null>(null)
  const [exportState, setExportState] = useState(initialView === 'annotated' ? 'ready' : 'idle')
  const [exportProgress, setExportProgress] = useState(0)
  const [requestingExport, setRequestingExport] = useState(false)
  const [exportMessage, setExportMessage] = useState('')
  const exportUrl = `${getDownloadUrl(jobId).split('?')[0]}/export`
  const baseUrl = getDownloadUrl(jobId)
  const query = new URLSearchParams()
  if (playbackView === 'source') query.set('view', 'source')
  query.set('delivery', forceProxy ? 'proxy' : 'direct')
  const videoSrc = query.size ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${query}` : baseUrl
  const [videoSrcJob, setVideoSrcJob] = useState(jobId)
  if (videoSrcJob !== jobId) {
    setVideoSrcJob(jobId)
    setPlaybackView(initialView)
    setExportState(initialView === 'annotated' ? 'ready' : 'idle')
    setExportProgress(0)
    setExportMessage('')
    setForceProxy(false)
    setHasError(false)
    setIsLoading(true)
    setCurrentTime(0)
    setDuration(0)
  }
  // The media element owns playback and its native controls. The separate
  // event timeline only updates when the browser reports a time change.
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const syncTime = () => setCurrentTime(video.currentTime || 0)
    const syncDuration = () => {
      const d = video.duration
      setDuration(d && isFinite(d) ? d : 0)
    }
    video.addEventListener('timeupdate', syncTime)
    video.addEventListener('loadedmetadata', syncDuration)
    video.addEventListener('durationchange', syncDuration)
    video.addEventListener('seeked', syncTime)
    return () => {
      video.removeEventListener('timeupdate', syncTime)
      video.removeEventListener('loadedmetadata', syncDuration)
      video.removeEventListener('durationchange', syncDuration)
      video.removeEventListener('seeked', syncTime)
    }
  }, [videoSrc])

  useEffect(() => {
    if (!exportAvailable || exportState === 'ready' || exportState === 'unavailable') return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const poll = async () => {
      try {
        const response = await fetch(exportUrl, { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error('Export status unavailable')
        const status = (await response.json()) as { state: string; progress?: number }
        if (controller.signal.aborted) return
        failures = 0
        setExportMessage('')
        setExportState(status.state)
        setExportProgress(status.progress ?? 0)
        if (status.state === 'queued' || status.state === 'running') timer = setTimeout(poll, 2500)
      } catch {
        if (controller.signal.aborted) return
        failures += 1
        if (failures < 4) timer = setTimeout(poll, 2500 * failures)
        else {
          setExportState('failed')
          setExportMessage('Could not check export status. You can retry.')
        }
      }
    }
    // Check once on opening the page. Only active exports continue polling.
    if (exportState === 'queued' || exportState === 'running') timer = setTimeout(poll, 2500)
    else if (exportState === 'idle') void poll()
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [exportAvailable, exportState, exportUrl])

  const requestExport = async () => {
    setRequestingExport(true)
    setExportMessage('')
    try {
      const response = await fetch(exportUrl, { method: 'POST' })
      if (!response.ok) throw new Error('Export request failed')
      const status = (await response.json()) as { state: string; progress?: number }
      setExportState(status.state)
      setExportProgress(status.progress ?? 0)
    } catch {
      setExportMessage('Could not start video export. Try again.')
    } finally {
      setRequestingExport(false)
    }
  }

  const seekTo = useCallback(
    (time: number, play = true) => {
      const video = videoRef.current
      if (!video || hasError || !Number.isFinite(time)) return
      const max = duration || (isFinite(video.duration) ? video.duration : 0)
      const next = Math.max(0, max ? Math.min(max, time) : Math.max(0, time))
      video.currentTime = next
      setCurrentTime(next)
      if (play) {
        void video.play().catch(() => {})
      } else if (!video.paused) {
        video.pause()
      }
    },
    [duration, hasError],
  )
  useImperativeHandle(ref, () => ({ seekTo }), [seekTo])

  const handleTimelineKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (hasError) return
    const video = videoRef.current
    const max = duration || (video && isFinite(video.duration) ? video.duration : 0)
    if (!max) return
    const baseStep = e.shiftKey ? SEEK_PAGE_S : SEEK_STEP_S
    let next = currentTime
    switch (e.key) {
      case 'ArrowLeft':
        next = Math.max(0, currentTime - baseStep)
        break
      case 'ArrowRight':
        next = Math.min(max, currentTime + baseStep)
        break
      case 'PageDown':
        next = Math.max(0, currentTime - SEEK_PAGE_S)
        break
      case 'PageUp':
        next = Math.min(max, currentTime + SEEK_PAGE_S)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = max
        break
      default:
        return
    }
    e.preventDefault()
    seekTo(next, Boolean(video && !video.paused))
  }

  const timelineMax = duration > 0 && isFinite(duration) ? duration : 0
  const timelineNow = timelineMax ? Math.max(0, Math.min(timelineMax, currentTime)) : 0
  const keyMoments = useMemo(
    () =>
      shotEvents
        .map((evt, index) => ({ evt, index }))
        .filter(
          ({ evt }) =>
            evt.event_state !== 'rejected' &&
            typeof evt.timestamp === 'number' &&
            isFinite(evt.timestamp) &&
            evt.timestamp >= 0,
        )
        .sort((a, b) => a.evt.timestamp - b.evt.timestamp),
    [shotEvents],
  )

  const switchView = (next: 'annotated' | 'source') => {
    if (next === playbackView) return
    const video = videoRef.current
    resume.current = { time: video?.currentTime ?? 0, playing: Boolean(video && !video.paused) }
    setPlaybackView(next)
    setForceProxy(false)
    setHasError(false)
    setIsLoading(true)
  }

  return (
    <div className="w-full">
      <div
        className="mb-2 flex gap-1 rounded-md border border-border bg-muted/40 p-1 w-fit"
        aria-label="Video view"
      >
        {(['annotated', 'source'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            disabled={mode === 'annotated' && exportState !== 'ready'}
            aria-pressed={playbackView === mode}
            onClick={() => switchView(mode)}
            className={`rounded px-3 py-1.5 text-meta font-medium focus-visible:outline-2 focus-visible:outline-ring ${playbackView === mode ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {mode === 'annotated' ? 'Annotated' : 'Original'}
          </button>
        ))}
      </div>
      {exportAvailable && exportState !== 'ready' && exportState !== 'unavailable' ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {exportState === 'queued' || exportState === 'running' ? (
            <span className="text-meta text-muted-foreground" role="status">
              Preparing annotated video · {exportProgress}%
            </span>
          ) : (
            <button
              type="button"
              onClick={() => void requestExport()}
              disabled={requestingExport}
              className="rounded-md border border-border bg-card px-3 py-1.5 text-meta font-medium text-foreground hover:bg-accent disabled:opacity-disabled"
            >
              {requestingExport ? 'Requesting…' : 'Generate annotated video'}
            </button>
          )}
          {exportMessage ? (
            <span role="status" className="text-meta text-muted-foreground">
              {exportMessage}
            </span>
          ) : null}
        </div>
      ) : null}
      {exportAvailable && initialView === 'source' && exportState === 'ready' ? (
        <a
          href={baseUrl}
          download
          className="mb-2 inline-block text-meta font-medium text-link hover:underline"
        >
          Download annotated video
        </a>
      ) : null}
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[6px] border border-border bg-black">
        {hasError && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground"
          >
            <svg
              className="w-8 h-8 opacity-40"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.5"
                d="M15.182 15.182a4.5 4.5 0 01-6.364 0M21 12a9 9 0 11-18 0 9 9 0 0118 0zM9.75 9.75c0 .414-.168.75-.375.75S9 10.164 9 9.75 9.168 9 9.375 9s.375.336.375.75zm-.375 0h.008v.015h-.008V9.75zm5.625 0c0 .414-.168.75-.375.75s-.375-.336-.375-.75.168-.75.375-.75.375.336.375.75zm-.375 0h.008v.015h-.008V9.75z"
              />
            </svg>
            <span className="text-meta text-white/70">Video unavailable</span>
          </div>
        )}
        {isLoading && !hasError && (
          <div className="absolute inset-0 flex items-center justify-center z-10">
            <BrandMark className="size-6 text-white/85" loading />
          </div>
        )}
        <video
          ref={videoRef}
          src={videoSrc}
          controls
          playsInline
          className={`max-h-full max-w-full object-contain ${hasError ? 'hidden' : ''}`}
          preload="metadata"
          onLoadStart={() => {
            setIsLoading(true)
            setHasError(false)
          }}
          onLoadedData={() => {
            setIsLoading(false)
            setHasError(false)
            const v = videoRef.current
            if (v && isFinite(v.duration)) setDuration(v.duration)
            if (v && resume.current) {
              const previous = resume.current
              resume.current = null
              v.currentTime = Math.min(
                previous.time,
                Number.isFinite(v.duration) ? v.duration : previous.time,
              )
              if (previous.playing) void v.play().catch(() => {})
            }
            if (v) setCurrentTime(v.currentTime || 0)
          }}
          onError={() => {
            if (!forceProxy) {
              const video = videoRef.current
              resume.current ??= {
                time: video?.currentTime ?? 0,
                playing: Boolean(video && !video.paused),
              }
              setForceProxy(true)
              return
            }
            setIsLoading(false)
            setHasError(true)
          }}
        >
          Your browser does not support the video tag.
        </video>
      </div>

      {!hasError && timelineMax > 0 ? (
        <div className="mt-2 rounded-[6px] border border-border bg-card px-3 py-2">
          <div className="flex items-center justify-between text-meta tabular-nums text-muted-foreground">
            <span>{timelineNow.toFixed(1)}s</span>
            <span>{timelineMax.toFixed(1)}s</span>
          </div>
          <div className="relative mt-1 flex h-5 items-center">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-1" aria-hidden="true">
              {keyMoments
                .filter(({ evt }) => evt.timestamp <= timelineMax)
                .map(({ evt, index }) => (
                  <span
                    key={index}
                    className={`absolute h-1.5 w-1 rounded-full ${eventMarkerClass(evt)}`}
                    style={{ left: `${(evt.timestamp / timelineMax) * 100}%` }}
                  />
                ))}
            </div>
            <input
              type="range"
              min={0}
              max={timelineMax}
              step={0.1}
              value={timelineNow}
              aria-label="Video timeline"
              aria-describedby={keyMoments.length ? momentsId : undefined}
              aria-valuetext={`${formatSeconds(timelineNow)} of ${formatSeconds(timelineMax)}`}
              className="w-full cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-ring"
              onChange={(e) =>
                seekTo(
                  Number(e.currentTarget.value),
                  Boolean(videoRef.current && !videoRef.current.paused),
                )
              }
              onKeyDown={handleTimelineKeyDown}
            />
          </div>
        </div>
      ) : null}

      {keyMoments.length > 0 ? (
        <div id={momentsId} className="mt-3 rounded-[6px] border border-border bg-card p-3">
          <p className="text-label font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Key moments
          </p>
          <ul className="mt-2 flex flex-wrap gap-2" aria-label="Key moments and events">
            {keyMoments.map(({ evt, index }) => {
              const t = evt.timestamp
              const score = eventScore(evt)
              const scoreText = score == null ? 'score unavailable' : `score ${score}/10`
              const label = `${eventLabel(evt)} at ${formatSeconds(t)}, ${scoreText}`
              return (
                <li key={`${evt.event_type}-${t}-${index}`}>
                  <button
                    type="button"
                    onClick={() => seekTo(t)}
                    className="rounded-[4px] border border-border bg-background px-2.5 py-1.5 text-left text-meta text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    aria-label={`Seek to ${label}`}
                  >
                    <span className="font-medium tabular-nums">{t.toFixed(1)}s</span>{' '}
                    <span className="text-muted-foreground">
                      {eventLabel(evt)}
                      {score == null ? '' : ` · ${score}/10`}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
})
