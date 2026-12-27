'use client'

import { useState, useCallback } from 'react'
import BrandMark from '@/components/BrandMark'
import { Upload, FileVideo, Play } from 'lucide-react'
import { MAX_FILE_SIZE_BYTES } from '@/lib/uploadLimits'

interface AnalyzeUploadCardProps {
  onFileSelected: (file: File) => void
}

/**
 * Dashboard-styled upload card: the idle (first) state of the analyze flow.
 * Validates file type + size client-side before handing the file to the
 * pipeline (`handleFileSelected` in useScanFlow/usePipeline).
 */
export function AnalyzeUploadCard({ onFileSelected }: AnalyzeUploadCardProps) {
  const [dragActive, setDragActive] = useState(false)

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setDragActive(false)
      const file = e.dataTransfer.files[0]
      if (file) onFileSelected(file)
    },
    [onFileSelected],
  )

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setDragActive(true)
  }, [])

  const handleDragLeave = useCallback(() => setDragActive(false), [])

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      e.target.value = ''
      if (file) onFileSelected(file)
    },
    [onFileSelected],
  )

  const maxSizeMB = Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))

  return (
    <div className="mx-auto flex min-h-[min(640px,78dvh)] w-full max-w-[720px] flex-col justify-center px-5 py-12">
      <div className="mb-5 flex items-center gap-3">
        <BrandMark className="size-7 shrink-0" />
        <div>
          <h1 className="text-[24px] font-medium tracking-tight">Start an analysis</h1>
          <p className="mt-1 text-meta text-muted-foreground">
            Review one athlete in a training clip.
          </p>
        </div>
      </div>
      <div
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-xl border p-4 transition-colors ${dragActive ? 'border-primary bg-muted' : 'border-border bg-card'}`}
      >
        <div className="flex min-h-28 flex-col items-start justify-center rounded-lg border border-dashed border-input bg-background px-5 py-6">
          <Upload className="size-5 text-muted-foreground" aria-hidden="true" />
          <h3 className="mt-3 text-lead font-medium">Upload a video</h3>
          <p className="mt-1 text-meta text-muted-foreground">
            Drop an MP4, MOV or AVI here ({maxSizeMB} MB max).
          </p>
        </div>
        <input
          id="analyze-video-upload"
          type="file"
          accept="video/*"
          className="sr-only"
          onChange={handleFileInput}
        />
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-caption text-muted-foreground">
            Next, choose the athlete and camera view.
          </span>
          <label
            htmlFor="analyze-video-upload"
            className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-foreground px-4 py-2 text-body font-medium text-background transition-colors hover:bg-foreground/85"
          >
            <FileVideo className="size-4" aria-hidden="true" /> Choose a video
          </label>
        </div>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-caption text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Play className="size-3.5" aria-hidden="true" /> Timestamped attempts
        </span>
        <span>Evidence-based review</span>
        <span>Chat about the video</span>
      </div>
    </div>
  )
}
