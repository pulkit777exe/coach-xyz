'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  CalendarIcon,
  TrendingUpIcon,
  ClipboardListIcon,
  ActivityIcon,
  SparklesIcon,
  VideoIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import PlayerObjectiveFollowup from './PlayerObjectiveFollowup'
import AnalysisRolePicker from '@/components/AnalysisRolePicker'
import type { AnalysisSelection } from '@/lib/analysisRoles'
import { Spinner } from '@/components/org/Spinner'
import { Skeleton } from '@/components/9ui/ui/skeleton'
import { ProgressBar } from '@/components/interior/progress-bar'
import PageHeader from '@/components/org/PageHeader'
import StatusPill, { type StatusTone } from '@/components/org/StatusPill'
import { Button } from '@/components/9ui/ui/button'
import type { CoachAIError } from '@/lib/data/errors'
import { meStartAnalysis } from '@/lib/playerUpload'
import { usePipeline } from '@/lib/usePipeline'
import type { ScanResult } from '@/types'
import {
  cancelMyAnalysis,
  getMyProfile,
  getMyAttendance,
  getMySchedule,
  getMyPerformance,
  getMyAnalyses,
  getMyReports,
  getMyObjectives,
  type MyProfile,
  type MyAttendance,
  type MySchedule,
  type MyPerformance,
  type MyAnalyses,
  type MyReports,
  type MyObjectives,
} from '@/lib/meApi'
import {
  ATTENDANCE_STATUS_LABELS,
  EVENT_STATUS_LABELS,
  EVENT_TYPE_LABELS,
  REPORT_TYPE_LABELS,
  STUDENT_STATUS_LABELS,
} from '@/lib/org/types'
import { formatDateMed, formatDateShort } from '@/lib/date'
import { analysisScore } from '@/lib/analysis'
import { formatConfidencePercent, formatFormScore } from '@/lib/analysisDisplay'

type LoadState =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: HubData }

type HubData = {
  profile: MyProfile
  attendance: MyAttendance
  schedule: MySchedule
  performance: MyPerformance
  analyses: MyAnalyses
  reports: MyReports
  objectives: MyObjectives
}

export default function PlayerHub() {
  const [state, setState] = useState<LoadState>({ status: 'loading' })

  // Refresh only the analyses slice after a player-initiated upload completes,
  // so the Analyses section picks up the new job without a full page reload.
  const refreshAnalyses = useCallback(async () => {
    try {
      const analyses = await getMyAnalyses()
      setState((prev) =>
        prev.status === 'ready' ? { status: 'ready', data: { ...prev.data, analyses } } : prev,
      )
    } catch {
      toast.error('Failed to refresh your analyses.')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    Promise.all([
      getMyProfile(),
      getMyAttendance(),
      getMySchedule(),
      getMyPerformance(),
      getMyAnalyses(),
      getMyReports(),
      getMyObjectives(),
    ])
      .then(([profile, attendance, schedule, performance, analyses, reports, objectives]) => {
        if (cancelled) return
        setState({
          status: 'ready',
          data: { profile, attendance, schedule, performance, analyses, reports, objectives },
        })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        const coachErr = error as CoachAIError
        setState({
          status: 'error',
          message: coachErr?.message ?? 'Failed to load your hub.',
        })
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (state.status !== 'ready') return
    const hash = window.location.hash.slice(1)
    if (!hash) return
    const frame = requestAnimationFrame(() =>
      document.getElementById(hash)?.scrollIntoView({ block: 'start' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [state.status])

  if (state.status === 'loading') {
    return (
      <div className="p-8" aria-busy="true">
        <div className="mx-auto max-w-[1080px]">
          <div className="mb-8 space-y-3">
            <Skeleton className="h-8 w-48 max-w-full" />
            <Skeleton className="h-4 w-72 max-w-full" />
          </div>

          <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-5">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-28 w-full rounded-[6px]" />
            ))}
          </div>

          <div className="space-y-8">
            <div>
              <Skeleton className="mb-3 h-4 w-32" />
              <Skeleton className="h-24 w-full rounded-[6px]" />
            </div>
            <div>
              <Skeleton className="mb-3 h-4 w-40" />
              <Skeleton className="h-32 w-full rounded-[6px]" />
            </div>
            <div>
              <Skeleton className="mb-3 h-4 w-36" />
              <Skeleton className="h-40 w-full rounded-[6px]" />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="p-8">
        <div className="mx-auto max-w-[1080px] rounded-[6px] border border-border bg-card p-6">
          <p className="text-body font-medium text-foreground">Couldn&apos;t load your hub</p>
          <p className="mt-1 text-meta text-muted-foreground">{state.message}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => window.location.reload()}
          >
            Retry
          </Button>
        </div>
      </div>
    )
  }

  const { profile, attendance, schedule, performance, analyses, reports, objectives } = state.data

  if (!profile.student) {
    return (
      <div className="mx-auto max-w-[720px] px-6 py-6 lg:px-8">
        <PageHeader
          trail={['My Hub']}
          title={`Welcome${profile.user?.name ? `, ${profile.user.name.split(' ')[0]}` : ''}`}
        />
        <div className="rounded-[6px] border border-border bg-card p-6">
          <p className="text-body leading-6 text-muted-foreground">
            Your coach hasn&apos;t linked you to a team yet. Ask your coach to add your email (
            <span className="font-mono text-foreground">{profile.user?.email ?? 'your email'}</span>
            ) to your student profile and log in again.
          </p>
        </div>
      </div>
    )
  }

  const student = profile.student
  const attendanceRate = attendance.summary?.attendance_rate
  const upcoming = schedule.events
    .filter((e) => e.status === 'scheduled' && new Date(e.starts_at) >= new Date())
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0]

  const kpis = [
    {
      label: 'Attendance Rate',
      value: attendanceRate === null || attendanceRate === undefined ? '—' : `${attendanceRate}%`,
      detail: attendance.summary
        ? `${attendance.summary.present} present · ${attendance.summary.absent} absent`
        : 'No sessions yet',
    },
    {
      label: 'Next Event',
      value: upcoming ? EVENT_TYPE_LABELS[upcoming.event_type] : '—',
      detail: upcoming
        ? `${formatDateMed(upcoming.starts_at)} · ${upcoming.title}`
        : 'Nothing scheduled',
    },
    {
      label: 'Analyses',
      value: String(analyses.analyses.length),
      detail: analyses.analyses[0]
        ? `Latest: ${formatDateShort(analyses.analyses[0].requested_at)}`
        : 'No analyses yet',
    },
    {
      label: 'Reports',
      value: String(reports.reports.length),
      detail: reports.reports[0]
        ? `Latest: ${formatDateShort(reports.reports[0].created_at)}`
        : 'No reports yet',
    },
    {
      label: 'Objectives',
      value: String(objectives.objectives.filter((o) => o.status === 'active').length),
      detail: objectives.objectives.length
        ? `${objectives.objectives.filter((o) => o.status === 'done').length} completed`
        : 'No objectives yet',
    },
  ]

  const hubMeta = [
    student.sport,
    student.jersey_number !== null ? `#${student.jersey_number}` : null,
    student.position,
    student.status ? (STUDENT_STATUS_LABELS[student.status] ?? student.status) : null,
  ].filter((v): v is string => Boolean(v))
  const hubDescription = hubMeta.length > 0 ? hubMeta.join(' · ') : undefined

  return (
    <div className="mx-auto max-w-[1180px] px-6 py-9 lg:px-10">
      <PageHeader
        trail={['My Hub', student.full_name || 'Details']}
        title={student.full_name || 'My Hub'}
        description={hubDescription}
      />
      {/* KPI stat tiles */}
      <div className="my-8 grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-5">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="border-b border-r border-border p-5 last:border-b-0 lg:border-b-0 lg:last:border-r-0"
          >
            <p className="mb-3 text-meta font-medium text-muted-foreground">{kpi.label}</p>
            <p className="mb-1.5 truncate text-[28px] font-mono font-medium leading-none tabular-nums text-foreground">
              {kpi.value}
            </p>
            <p className="truncate text-caption text-muted-foreground">{kpi.detail}</p>
          </div>
        ))}
      </div>

      {/* Analyze my video */}
      <Section icon={<VideoIcon className="size-4" />} title="Analyze My Video" id="analyze">
        <AnalyzeVideoCard auth0Id={profile.user?.auth0_id} onCompleted={refreshAnalyses} />
      </Section>

      {/* Schedule */}
      <Section icon={<CalendarIcon className="size-4" />} title="Schedule" id="schedule">
        {schedule.events.length === 0 ? (
          <Empty>No upcoming events.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {schedule.events.slice(0, 8).map((event) => (
              <li key={event.id} className="flex items-start justify-between gap-4 py-4">
                <div>
                  <p className="text-body font-medium text-foreground">{event.title}</p>
                  <p className="mt-0.5 text-meta text-muted-foreground tabular-nums">
                    {formatDateMed(event.starts_at)} · {EVENT_TYPE_LABELS[event.event_type]}
                    {event.location ? ` · ${event.location}` : ''}
                  </p>
                </div>
                <StatusPill tone={eventTone(event.status)}>
                  {EVENT_STATUS_LABELS[event.status]}
                </StatusPill>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* Attendance */}
      <Section icon={<ClipboardListIcon className="size-4" />} title="Attendance" id="attendance">
        {attendance.records.length === 0 ? (
          <Empty>No attendance recorded yet.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {attendance.records.slice(0, 8).map((record) => (
              <li key={record.id} className="flex items-center justify-between gap-4 py-4">
                <div>
                  <p className="text-body font-medium text-foreground">
                    {formatDateMed(record.session_date)}
                  </p>
                  {record.note && (
                    <p className="mt-0.5 text-meta text-muted-foreground">{record.note}</p>
                  )}
                </div>
                <StatusPill tone={attendanceTone(record.status)}>
                  {ATTENDANCE_STATUS_LABELS[record.status] ?? record.status}
                </StatusPill>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* Performance */}
      <Section
        icon={<TrendingUpIcon className="size-4" />}
        title="Performance Trend"
        id="performance"
      >
        {performance.points.length === 0 ? (
          <Empty>No performance data yet.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {[...performance.points]
              .sort((a, b) => b.measured_at.localeCompare(a.measured_at))
              .slice(0, 8)
              .map((point, index) => (
                <li
                  key={point.source_analysis_id ?? `${point.measured_at}-${index}`}
                  className="flex items-center justify-between gap-4 py-4"
                >
                  <div>
                    <p className="text-body font-medium text-foreground">
                      {formatDateShort(point.measured_at)}
                    </p>
                    <p className="mt-0.5 text-meta text-muted-foreground">
                      {point.metric_key} ·{' '}
                      {point.source === 'analysis' ? 'from analysis' : 'manual'}
                    </p>
                  </div>
                  <span className="text-[17px] font-mono font-medium tabular-nums text-foreground">
                    {point.metric_value}
                    {point.unit ? (
                      <span className="text-meta font-normal text-muted-foreground">
                        {' '}
                        {point.unit}
                      </span>
                    ) : (
                      ''
                    )}
                  </span>
                </li>
              ))}
          </ul>
        )}
      </Section>

      {/* Analyses */}
      <Section icon={<SparklesIcon className="size-4" />} title="Analyses" id="analyses">
        {analyses.analyses.length === 0 ? (
          <Empty>No analyses yet.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {analyses.analyses.slice(0, 8).map((analysis) => (
              <li
                key={analysis.server_job_id}
                className="flex items-center justify-between gap-4 py-4"
              >
                <div className="min-w-0">
                  <Link
                    className="truncate text-body font-medium text-link hover:underline"
                    href={`/player/analyses/${encodeURIComponent(analysis.server_job_id)}`}
                  >
                    {analysis.display_name || 'Untitled video'}
                  </Link>
                  <p className="mt-0.5 text-meta text-muted-foreground tabular-nums">
                    {formatDateShort(analysis.requested_at)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {analysisScore(analysis) !== null && (
                    <span className="text-[17px] font-mono font-medium tabular-nums text-foreground">
                      {formatFormScore(analysisScore(analysis))}
                    </span>
                  )}
                  <StatusPill
                    tone={analysis.error_code ? 'gray' : analysis.complete ? 'green' : 'gray'}
                  >
                    {analysis.error_code ? 'Failed' : analysis.complete ? 'Done' : 'Processing'}
                  </StatusPill>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* Training objectives (set by your coach) */}
      <Section
        icon={<ActivityIcon className="size-4" />}
        title="Training Objectives"
        id="objectives"
      >
        {objectives.objectives.length === 0 ? (
          <Empty>No objectives yet.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {objectives.objectives.slice(0, 8).map((objective) => (
              <li key={objective.id} className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="truncate text-body font-medium text-foreground">
                    {objective.title}
                  </p>
                  <p className="mt-0.5 text-meta text-muted-foreground tabular-nums">
                    {objective.due_on ? `Due ${objective.due_on}` : 'No due date'}
                  </p>
                  {objective.description ? (
                    <p className="text-body whitespace-pre-line">{objective.description}</p>
                  ) : null}
                  <PlayerObjectiveFollowup objective={objective} analyses={analyses.analyses} />
                </div>
                <StatusPill tone={objective.status === 'done' ? 'green' : 'gray'}>
                  <span className="capitalize">{objective.status}</span>
                </StatusPill>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* Reports */}
      <Section icon={<ActivityIcon className="size-4" />} title="Reports" id="reports">
        {reports.reports.length === 0 ? (
          <Empty>No reports yet.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {reports.reports.slice(0, 8).map((report) => (
              <li key={report.id} className="flex items-center justify-between gap-4 py-4">
                <div>
                  <Link
                    href={`/player/reports/${report.id}`}
                    className="text-body font-medium text-foreground hover:underline"
                  >
                    {report.title}
                  </Link>
                  <p className="mt-0.5 text-meta text-muted-foreground tabular-nums">
                    {REPORT_TYPE_LABELS[report.report_type] ?? report.report_type} ·{' '}
                    {formatDateShort(report.created_at)}
                  </p>
                </div>
                <StatusPill tone="gray">
                  {periodLabel(report.period_start, report.period_end)}
                </StatusPill>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

function Section({
  icon,
  title,
  id,
  children,
}: {
  icon: React.ReactNode
  title: string
  id: string
  children: React.ReactNode
}) {
  return (
    <section id={id} className="mb-8 scroll-mt-28">
      <div className="mb-2 flex items-center gap-2 border-b border-border pb-3">
        <span className="text-muted-foreground">{icon}</span>
        <h2 className="text-lead font-medium text-foreground">{title}</h2>
      </div>
      {children}
    </section>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-3 text-body text-muted-foreground">{children}</p>
}

function eventTone(status: string): StatusTone {
  if (status === 'completed') return 'green'
  if (status === 'cancelled' || status === 'canceled') return 'red'
  return 'gray'
}

function attendanceTone(status: string): StatusTone {
  if (status === 'present') return 'green'
  if (status === 'absent') return 'red'
  if (status === 'late') return 'amber'
  return 'gray'
}

const STAGE_LABELS: Partial<Record<string, string>> = {
  uploading: 'Uploading video…',
  scanning: 'Scanning for players…',
  analyzing: 'Analyzing your video…',
}

/**
 * Player-side upload + analysis kickoff. Thin adapter over the deep pipeline
 * module (usePipeline → useScanFlow) that injects player services:
 * meStartAnalysis kickoff, toasts, and analyses refresh on completion. No
 * navigation — the result appears in the player's Analyses list below.
 */
function AnalyzeVideoCard({
  auth0Id,
  onCompleted,
}: {
  auth0Id?: string | null
  onCompleted: () => void
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [selection, setSelection] = useState<AnalysisSelection>({})

  const startAnalysisImpl = useCallback(
    (scan: ScanResult, playerIndex: number) =>
      meStartAnalysis({
        session_token: scan.session_token,
        player_index: playerIndex,
        video_key: scan.video_key,
        angle: scan.angle ?? null,
        sport: scan.sport,
        analysis_role: scan.analysis_role,
        idempotencyKey: scan.analysis_group_id
          ? `${scan.analysis_group_id}:${playerIndex}`
          : undefined,
      }),
    [],
  )

  const notify = useMemo(
    () => ({
      success: (message: string) => {
        toast.success(message)
      },
      error: (_code: string, message: string) => {
        toast.error(message)
      },
    }),
    [],
  )

  const { snapshot, send, isCancelling, cancelError } = usePipeline(auth0Id ?? null, null, {
    startAnalysisImpl,
    cancelAnalysisImpl: cancelMyAnalysis,
    notify,
    onCompleted,
  })
  const stage = snapshot.phase
  const shownFileName = stage === 'idle' ? null : fileName

  // Keep job-phase errors visible so the user can see what happened and retry.
  // The pipeline already toasts; inline context prevents a "nothing happened" UX.

  const reset = useCallback(() => {
    setFileName(null)
    send({ type: 'reset' })
  }, [send])

  const pick = useCallback(
    (file?: File) => {
      if (!file) return
      setFileName(file.name)
      send({ type: 'file', file })
    },
    [send],
  )

  const open = useCallback(() => fileInputRef.current?.click(), [])

  const activeScan =
    snapshot.angleScans.find((s) => (s.angle ?? 'primary') === snapshot.activeAngle) ??
    snapshot.scanResult
  const scanPlayers = activeScan?.players ?? []
  const displayPercent = snapshot.progress
  const error = stage === 'error' ? (snapshot.error?.message ?? 'Analysis failed.') : null

  if (
    stage === 'uploading' ||
    stage === 'scanning' ||
    stage === 'analyzing' ||
    stage === 'rendering'
  ) {
    return (
      <div className="flex items-center gap-3">
        <Spinner />
        <div className="min-w-0 flex-1">
          <ProgressBar
            value={displayPercent > 0 ? displayPercent : null}
            label={STAGE_LABELS[stage] ?? 'Working'}
            pendingLabel="Starting"
            completeLabel="Analysis complete"
            className="min-w-0 flex-1"
          />
          {(stage === 'analyzing' || stage === 'rendering') && (
            <p className="mt-2 text-meta text-muted-foreground">
              The result will appear under Analyses when processing finishes.
            </p>
          )}
          {cancelError && (
            <p role="status" className="mt-2 text-meta text-destructive">
              {cancelError}
            </p>
          )}
        </div>
        {(stage === 'analyzing' || stage === 'rendering') && snapshot.job.id && (
          <Button
            variant="ghost"
            size="sm"
            disabled={isCancelling}
            onClick={() => send({ type: 'cancel' })}
          >
            {isCancelling ? 'Cancelling…' : 'Cancel'}
          </Button>
        )}
      </div>
    )
  }

  if (stage === 'selecting') {
    return (
      <div>
        <p className="mb-3 text-body font-medium text-foreground">
          Select the athlete and analysis focus.
        </p>
        <div className="mb-4">
          <AnalysisRolePicker selection={selection} onChange={setSelection} />
        </div>
        <div className="flex flex-wrap gap-2">
          {scanPlayers.map((player) => (
            <Button
              key={player.player_index}
              variant="outline"
              size="sm"
              onClick={() => send({ type: 'player', index: player.player_index, selection })}
            >
              Player {player.player_index} · {formatConfidencePercent(player.confidence)}
            </Button>
          ))}
        </div>
        <div className="mt-4">
          <Button variant="ghost" size="sm" onClick={reset}>
            Start over
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div>
      {stage === 'completed' && (
        <p className="mb-3 text-body text-success">
          Analysis complete — it&apos;s in your Analyses list below and in your coach&apos;s
          history.
        </p>
      )}
      {error && (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-[6px] border border-destructive/20 bg-destructive/5 px-3 py-2">
          <p className="text-meta text-destructive">{error}</p>
          <Button variant="outline" size="sm" onClick={reset}>
            Try again
          </Button>
        </div>
      )}
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setIsDragging(true)
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          setIsDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setIsDragging(false)
          pick(e.dataTransfer.files[0])
        }}
        className={`flex min-h-[140px] flex-col items-center justify-center rounded-[6px] border-2 border-dashed p-5 text-center transition-colors ${
          isDragging
            ? 'border-primary bg-primary/10'
            : 'border-border bg-background hover:border-primary/40'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          aria-label="Choose video file"
          hidden
          onChange={(e) => {
            pick(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <div className="grid size-11 place-items-center rounded-full bg-primary/10 text-primary">
          <VideoIcon className="size-5" aria-hidden="true" />
        </div>
        <p className="mt-3 text-body font-medium text-foreground">
          {shownFileName || 'Drop a training video here'}
        </p>
        <p className="mt-1 text-meta text-muted-foreground">MP4, MOV, AVI · 150 MB max</p>
        <Button type="button" className="mt-3" onClick={open}>
          Choose a video
        </Button>
      </div>
      <p className="mt-3 text-meta text-muted-foreground">
        Your coach will see the result in their dashboard history, attributed to you.
      </p>
    </div>
  )
}

function periodLabel(from: string | null, to: string | null): string {
  if (!from && !to) return '—'
  return `${from ? formatDateShort(from) : ''}${from && to ? ' – ' : ''}${to ? formatDateShort(to) : ''}`
}
