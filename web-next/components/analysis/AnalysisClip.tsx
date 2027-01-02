'use client'

import { useId, useImperativeHandle, useRef, type Ref } from 'react'
import { VideoPlayer, type VideoPlayerHandle } from '@/components/VideoPlayer'
import type { ShotEvent } from '@/types'

export type AnalysisClipHandle = {
  seekTo: (seconds: number) => void
}

export default function AnalysisClip({
  ref,
  jobId,
  shotEvents,
  annotatedReady = true,
  exportAvailable = false,
}: {
  ref?: Ref<AnalysisClipHandle>
  jobId: string
  shotEvents: ShotEvent[]
  annotatedReady?: boolean
  exportAvailable?: boolean
}) {
  const headingId = useId()
  const sectionRef = useRef<HTMLElement>(null)
  const playerRef = useRef<VideoPlayerHandle>(null)

  useImperativeHandle(
    ref,
    () => ({
      seekTo(seconds) {
        if (!Number.isFinite(seconds)) return
        playerRef.current?.seekTo(seconds, false)
        sectionRef.current?.focus({ preventScroll: true })
        sectionRef.current?.scrollIntoView({ block: 'start' })
      },
    }),
    [],
  )

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      tabIndex={-1}
      className="min-w-0 scroll-mt-20 rounded-lg border border-border bg-card p-4 focus-visible:outline-2 focus-visible:outline-ring sm:p-6"
    >
      <h2 id={headingId} className="mb-3 text-lead font-semibold text-foreground">
        Review the clip
      </h2>
      <VideoPlayer
        ref={playerRef}
        jobId={jobId}
        shotEvents={shotEvents}
        initialView={annotatedReady ? 'annotated' : 'source'}
        exportAvailable={exportAvailable}
      />
    </section>
  )
}
