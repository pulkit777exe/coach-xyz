'use client'

import { useRef } from 'react'
import Link from 'next/link'
import AnalysisClip, { type AnalysisClipHandle } from '@/components/analysis/AnalysisClip'
import AnalysisQuality from '@/components/analysis/AnalysisQuality'
import DrillCards from '@/components/analysis/DrillCards'
import FindingsTimeline from '@/components/FindingsTimeline'
import { readAnalysisSummary } from '@/lib/analysisSummary'
import type { MyAnalysisDetail } from '@/lib/meApi'

export default function PlayerAnalysisDetail({ analysis }: { analysis: MyAnalysisDetail }) {
  const clip = useRef<AnalysisClipHandle>(null)
  const view = readAnalysisSummary(analysis.summary_json)
  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <Link href="/player" className="text-link text-body hover:underline">
        Back to My Hub
      </Link>
      <h1 className="text-2xl font-semibold">{analysis.display_name || 'Video analysis'}</h1>
      {analysis.error_code ? (
        <p role="status" className="text-muted-foreground">
          This analysis could not finish. Contact your coach or upload a new clip.
        </p>
      ) : !analysis.complete ? (
        <div className="rounded-lg border border-border p-4">
          <p>Analysis in progress. You can close this page and return later.</p>
          <button
            className="text-link mt-2 hover:underline"
            onClick={() => window.location.reload()}
          >
            Refresh status
          </button>
        </div>
      ) : (
        <>
          {analysis.video_ready || view.videoExportAvailable ? (
            <AnalysisClip
              ref={clip}
              jobId={analysis.server_job_id}
              shotEvents={view.shotEvents}
              annotatedReady={analysis.video_ready}
              exportAvailable={view.videoExportAvailable}
            />
          ) : (
            <p className="text-muted-foreground">
              Video unavailable. Saved feedback is shown below.
            </p>
          )}
          <AnalysisQuality view={view} />
          {view.narrative || view.focusAreas.length || view.strengths.length ? (
            <section className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-5">
              <h2 className="font-semibold">Your feedback</h2>
              {view.narrative ? (
                <p className="text-body leading-relaxed">{view.narrative}</p>
              ) : null}
              {view.strengths.length ? (
                <div>
                  <h3 className="text-body font-medium text-success">Keep doing</h3>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-body">
                    {view.strengths.map((strength, index) => (
                      <li key={index}>{strength}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {view.focusAreas.length ? (
                <div>
                  <h3 className="text-body font-medium">Focus for your next session</h3>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-body">
                    {view.focusAreas.map((focus, index) => (
                      <li key={index}>{focus}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}
          <section className="rounded-lg border border-border bg-card p-4">
            <h2 className="mb-3 font-semibold">Evidence and findings</h2>
            {view.findings.length ? (
              <FindingsTimeline
                findings={view.findings}
                onSeek={
                  analysis.video_ready || view.videoExportAvailable
                    ? (seconds) => clip.current?.seekTo(seconds)
                    : undefined
                }
              />
            ) : (
              <p className="text-muted-foreground">No findings were recorded.</p>
            )}
          </section>
          {view.drillCards.length ? (
            <section className="rounded-lg border border-border bg-card p-4">
              <h2 className="mb-3 font-semibold">Suggested practice</h2>
              <DrillCards cards={view.drillCards} />
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}
