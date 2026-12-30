'use client'

import { Button } from '@/components/9ui/ui/button'
import { ProgressBar } from '@/components/interior/progress-bar'
import BrandMark from '@/components/BrandMark'

export default function UploadProgress({
  state,
  percent,
  onCancel,
}: {
  state: 'uploading' | 'scanning'
  percent: number
  onCancel?: () => void
}) {
  const isUploading = state === 'uploading'
  return (
    <div className="mx-auto flex min-h-[min(38rem,75dvh)] w-full max-w-md flex-col justify-center px-5 py-10">
      <BrandMark className="mb-5 size-8" loading />
      <h1 className="text-[26px] font-semibold tracking-tight">
        {isUploading ? 'Uploading your video' : 'Finding athletes'}
      </h1>
      <p className="mt-2 text-body leading-6 text-muted-foreground">
        {isUploading
          ? 'Keep this page open while your video uploads.'
          : 'We are detecting athletes so you can select who to analyze.'}
      </p>
      <section className="mt-6 rounded-xl border border-border bg-card p-5">
        <ProgressBar
          value={percent > 0 ? Math.min(isUploading ? 100 : 99, percent) : null}
          label={isUploading ? 'Video upload' : 'Player detection'}
          pendingLabel={isUploading ? 'Starting' : 'Scanning'}
          completeLabel={isUploading ? 'Upload complete' : 'Scan complete'}
        />
        {onCancel ? (
          <div className="mt-5 flex justify-end">
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  )
}
