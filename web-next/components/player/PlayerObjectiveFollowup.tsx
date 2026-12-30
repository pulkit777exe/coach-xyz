'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/9ui/ui/button'
import { submitMyObjectiveFollowup, type MyObjectives, type MyAnalyses } from '@/lib/meApi'

export default function PlayerObjectiveFollowup({
  objective,
  analyses,
}: {
  objective: MyObjectives['objectives'][number]
  analyses: MyAnalyses['analyses']
}) {
  const [jobId, setJobId] = useState('')
  const [submitted, setSubmitted] = useState(objective.followup_analysis_job_id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!objective.analysis_job_id) return null
  if (submitted)
    return (
      <Link
        className="text-link text-meta hover:underline"
        href={`/player/analyses/${encodeURIComponent(submitted)}`}
      >
        Follow-up submitted
      </Link>
    )
  if (objective.status !== 'active') return null
  const options = analyses.filter(
    (a) =>
      a.complete &&
      !a.error_code &&
      a.summary_json &&
      a.server_job_id !== objective.analysis_job_id &&
      a.requested_at >= objective.created_at,
  )
  return (
    <div className="mt-2 space-y-2">
      <Link
        className="text-link text-meta hover:underline"
        href={`/player/analyses/${encodeURIComponent(objective.analysis_job_id)}`}
      >
        Review original analysis
      </Link>
      {options.length ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (!jobId || busy) return
            setBusy(true)
            setError('')
            try {
              const result = await submitMyObjectiveFollowup(objective.id, jobId)
              if (!result.objective) throw new Error('Assignment no longer available.')
              setSubmitted(jobId)
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not submit follow-up.')
            } finally {
              setBusy(false)
            }
          }}
        >
          <select
            required
            aria-label="Follow-up clip"
            className="rounded border border-border bg-background p-2"
            value={jobId}
            onChange={(e) => setJobId(e.target.value)}
          >
            <option value="">Choose follow-up clip</option>
            {options.map((a) => (
              <option key={a.server_job_id} value={a.server_job_id}>
                {a.display_name || 'Video analysis'} — {a.requested_at.slice(0, 10)}
              </option>
            ))}
          </select>
          <Button size="sm" disabled={!jobId || busy}>
            Submit follow-up
          </Button>
        </form>
      ) : (
        <p className="text-meta text-muted-foreground">
          Upload a new practice video above and return here after analysis completes.
        </p>
      )}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
