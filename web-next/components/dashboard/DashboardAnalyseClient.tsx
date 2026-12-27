'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { postJob } from '@/lib/data/client'
import { orgUrl } from '@/lib/data/transport'
import { useEffect, useState } from 'react'
import { usePipeline } from '@/lib/usePipeline'
import AnalysisProgress from '@/components/AnalysisProgress'
import PlayerSelector from '@/components/PlayerSelector'
import ErrorScreen from '@/components/ErrorScreen'
import ChatLayout from '@/components/ChatLayout'
import dynamic from 'next/dynamic'
import { AnalyzeUploadCard } from '@/components/dashboard/AnalyzeUploadCard'
import { Button } from '@/components/9ui/ui/button'
import type { JobStatus } from '@/types'

const ResultsSummary = dynamic(() => import('@/components/ResultsSummary'), {
  ssr: false,
  loading: () => (
    <div className="flex min-h-[400px] items-center justify-center pt-20">
      <div className="text-meta text-muted-foreground">Preparing results…</div>
    </div>
  ),
})

/** Upload / scan progress panel shown while bytes move and the engine scans. */
function UploadProgressView({
  state,
  percent,
  onCancel,
}: {
  state: 'uploading' | 'scanning'
  percent: number
  onCancel?: () => void
}) {
  const messages =
    state === 'uploading'
      ? ['Uploading video…', 'Preparing upload…', 'Almost there…']
      : [
          'Finding players…',
          'Detecting movement patterns…',
          'Analyzing form…',
          'Identifying key moments…',
        ]

  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setIndex((i) => (i + 1) % messages.length), 2500)
    return () => clearInterval(timer)
  }, [messages.length])

  return (
    <div className="flex min-h-[560px] flex-col items-center justify-center bg-background">
      <div className="max-w-[360px]">
        <p className="text-lead font-semibold text-foreground text-center mb-1">
          {state === 'uploading' ? 'Uploading your video' : 'Scanning for players'}
        </p>
        <p className="text-meta text-muted-foreground text-center mb-6">
          {state === 'uploading'
            ? 'Hang tight while the clip reaches the analysis pipeline.'
            : 'MediaPipe is detecting athletes; Gemini will score the form next.'}
        </p>
        <div className="rounded-[6px] bg-muted px-4 py-3 text-center">
          <span className="text-body font-medium text-foreground">
            {percent > 0 ? percent : 0}%
          </span>
        </div>
        <div className="mt-4 text-caption text-muted-foreground text-center leading-5">
          {messages[index]}
        </div>
        {onCancel && (
          <div className="mt-6 flex justify-center">
            <Button variant="outline" size="sm" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

/** Completed state: results summary with a path into the chat interface. */
function AnalysisCompleteView({
  status,
  jobId,
  onReset,
  onStartChat,
}: {
  status: JobStatus
  jobId: string
  onReset: () => void
  onStartChat: () => void
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <div className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-8 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lead font-semibold text-foreground">Analysis complete</h1>
            <p className="text-meta text-muted-foreground">
              Review the annotated video, scores and findings — then chat with the AI coach.
            </p>
          </div>
          <Button onClick={onReset} variant="outline">
            Upload another
          </Button>
        </div>
        <ResultsSummary status={status} jobId={jobId} onReset={onReset} onStartChat={onStartChat} />
      </div>
    </div>
  )
}

export default function DashboardAnalyzeClient({
  auth0Id,
  students,
}: {
  auth0Id: string | null
  students?: { id: string; full_name: string }[]
}) {
  const [studentId, setStudentId] = useState('')
  const router = useRouter()
  const {
    pipelineState,
    scanResult,
    angleScans,
    activeAngle,
    jobId,
    jobStatus,
    errorStatus,
    uploadProgress,
    handleFileSelected,
    handlePlayerSelected,
    handlePlayersSelected,
    handleAddAngle,
    handleAngleChange,
    handleRetry,
    handleReset,
    handleStartChat,
    handleBackToResults,
  } = usePipeline(
    auth0Id,
    null,
    auth0Id && students
      ? {
          startAnalysisImpl: (scan, index) =>
            postJob(
              orgUrl(auth0Id, '/analyze'),
              {
                session_token: scan.session_token,
                player_index: index,
                video_key: scan.video_key,
                angle: scan.angle,
                sport: scan.sport,
                analysis_role: scan.analysis_role,
                student_id: studentId,
              },
              {
                idempotencyKey: scan.analysis_group_id
                  ? `${scan.analysis_group_id}:${index}`
                  : undefined,
              },
            ),
          navigate: (jobId) => router.push(`/dashboard/analysis/${encodeURIComponent(jobId)}`),
        }
      : undefined,
  )

  const activeScan = angleScans.find((s) => (s.angle ?? 'primary') === activeAngle) ?? scanResult
  const angleLabels = angleScans.map((s) => s.angle ?? 'primary')

  switch (pipelineState) {
    case 'idle':
      return (
        <div className="space-y-4">
          {students ? (
            <div className="p-4">
              <label className="block text-body font-medium">
                Roster athlete
                <select
                  className="mt-2 block rounded border border-border bg-background p-2"
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                >
                  <option value="">Choose athlete</option>
                  {students.map((student) => (
                    <option key={student.id} value={student.id}>
                      {student.full_name}
                    </option>
                  ))}
                </select>
              </label>
              {!studentId ? (
                <p className="mt-2 text-muted-foreground">
                  {students.length ? (
                    'Select the athlete before uploading their clip.'
                  ) : (
                    <>
                      No athletes available.{' '}
                      <Link className="text-link underline" href="/dashboard/students">
                        Open the roster
                      </Link>{' '}
                      to add or request access to an athlete.
                    </>
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
          {!students || studentId ? (
            <AnalyzeUploadCard onFileSelected={handleFileSelected} />
          ) : null}
        </div>
      )

    case 'uploading':
    case 'scanning':
      return (
        <UploadProgressView
          state={pipelineState}
          percent={uploadProgress?.percent ?? 0}
          onCancel={handleReset}
        />
      )

    case 'selecting':
      if (!activeScan) {
        return <AnalyzeUploadCard onFileSelected={handleFileSelected} />
      }
      return (
        <PlayerSelector
          players={activeScan.players}
          angles={angleLabels}
          activeAngle={activeAngle}
          onAngleChange={handleAngleChange}
          onAddAngle={handleAddAngle}
          onSelect={handlePlayerSelected}
          onSelectMany={students ? undefined : handlePlayersSelected}
        />
      )

    case 'analyzing':
    case 'rendering':
      return <AnalysisProgress status={jobStatus} />

    case 'completed':
      if (!jobStatus || !jobId) {
        return <AnalyzeUploadCard onFileSelected={handleFileSelected} />
      }
      return (
        <AnalysisCompleteView
          status={jobStatus}
          jobId={jobId}
          onReset={handleReset}
          onStartChat={handleStartChat}
        />
      )

    case 'chatting':
      if (!jobId) {
        return <AnalyzeUploadCard onFileSelected={handleFileSelected} />
      }
      return (
        <ChatLayout
          auth0Id={auth0Id}
          jobId={jobId}
          jobStatus={jobStatus}
          onBackToResults={handleBackToResults}
        />
      )

    case 'error':
      if (!errorStatus) {
        return <AnalyzeUploadCard onFileSelected={handleFileSelected} />
      }
      return <ErrorScreen error={errorStatus} onRetry={handleRetry} />

    default:
      return <AnalyzeUploadCard onFileSelected={handleFileSelected} />
  }
}
