'use client'

import { Check, Circle, LoaderCircle, RotateCw } from 'lucide-react'
import { ProgressBar } from '@/components/interior/progress-bar'
import { Button } from '@/components/9ui/ui/button'
import type { JobStatus } from '@/types'

interface AnalysisProgressProps {
  status: JobStatus | null
  onCancel?: () => void
  cancelLabel?: string
  isCancelling?: boolean
  notice?: string | null
  onRefresh?: () => void
}

const STAGES = ['Queued', 'Detecting players', 'Analyzing technique', 'Rendering video', 'Complete']

function activeStage(status: JobStatus | null): number {
  if (!status) return 0
  if (status.complete && !status.error) return 4
  const label = status.stage_name.toLowerCase()
  if (label.includes('queue') || label.includes('upload')) return 0
  if (label.includes('detect') || label.includes('scan')) return 1
  if (label.includes('analy') || label.includes('quota')) return 2
  if (label.includes('render')) return 3
  return Math.max(0, Math.min(3, status.stage))
}

export default function AnalysisProgress({
  status,
  onCancel,
  cancelLabel = 'Cancel analysis',
  isCancelling = false,
  notice,
  onRefresh,
}: AnalysisProgressProps) {
  const stage = activeStage(status)
  const complete = status?.complete && !status.error
  const progress = Math.max(0, Math.min(complete ? 100 : 99, status?.progress ?? 0))
  const waitingForQuota = status?.stage_name.toLowerCase().includes('waiting for ai quota')
  const description = waitingForQuota
    ? 'AI capacity is temporarily busy. Your analysis will retry automatically.'
    : stage === 0
      ? 'Your video is queued. Analysis will begin when a worker is available.'
      : 'We will update your progress as the athlete is tracked and your report is prepared.'

  return (
    <div className="mx-auto flex min-h-[min(38rem,75dvh)] w-full max-w-2xl flex-col justify-center px-4 py-10 sm:px-6">
      <header className="mb-6">
        <p className="mb-2 text-label font-medium text-muted-foreground">Video analysis</p>
        <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-foreground sm:text-[30px]">
          {complete ? 'Analysis complete' : 'Analyzing your video'}
        </h1>
        {!complete && (
          <p className="mt-2 text-body leading-6 text-muted-foreground">{description}</p>
        )}
      </header>

      <section
        className="overflow-hidden rounded-xl border border-border bg-card"
        aria-label="Analysis progress"
      >
        <div className="border-b border-border p-5 sm:p-6">
          <ProgressBar
            value={progress > 0 || complete ? progress : null}
            label={status?.stage_name ?? 'Queued'}
            pendingLabel="Waiting"
            completeLabel="Analysis complete"
          />
        </div>
        <ol className="divide-y divide-border px-5 sm:px-6" aria-label="Analysis steps">
          {STAGES.map((name, index) => {
            const done = index < stage || Boolean(complete)
            const current = index === stage && !complete
            return (
              <li
                key={name}
                aria-current={current ? 'step' : undefined}
                className="flex items-center gap-3 py-3.5"
              >
                <span
                  className={`flex size-8 shrink-0 items-center justify-center rounded-md border ${current ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
                >
                  {done ? (
                    <Check className="size-4" aria-hidden />
                  ) : current ? (
                    <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
                  ) : (
                    <Circle className="size-3" aria-hidden />
                  )}
                </span>
                <span
                  className={`flex-1 text-body ${current ? 'font-medium text-foreground' : 'text-muted-foreground'}`}
                >
                  {name}
                </span>
                <span className="text-caption text-muted-foreground">
                  {done ? 'Done' : current ? 'In progress' : 'Pending'}
                </span>
              </li>
            )
          })}
        </ol>
        {notice && (
          <p
            role="status"
            className="border-t border-border bg-muted px-5 py-3 text-meta leading-5 text-foreground sm:px-6"
          >
            {notice}
          </p>
        )}
        {(onCancel || onRefresh) && !complete ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4 sm:px-6">
            {onRefresh && (
              <Button type="button" variant="outline" onClick={onRefresh}>
                <RotateCw className="size-4" aria-hidden /> Refresh status
              </Button>
            )}
            {onCancel && (
              <Button type="button" variant="ghost" disabled={isCancelling} onClick={onCancel}>
                {isCancelling ? 'Cancelling…' : cancelLabel}
              </Button>
            )}
          </div>
        ) : null}
      </section>
    </div>
  )
}
