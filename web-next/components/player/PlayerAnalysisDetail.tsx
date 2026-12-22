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
          {analysis.video_ready ? (
            <AnalysisClip ref={clip} jobId={analysis.server_job_id} shotEvents={view.shotEvents} />
          ) : (
            <p className="text-muted-foreground">
              Video unavailable. Saved feedback is shown below.
            </p>
          )}
          <AnalysisQuality view={view} />
          <section className="rounded-lg border border-border bg-card p-4">
            <h2 className="mb-3 font-semibold">Evidence and findings</h2>
            {view.findings.length ? (
              <FindingsTimeline
                findings={view.findings}
                onSeek={
                  analysis.video_ready ? (seconds) => clip.current?.seekTo(seconds) : undefined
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
