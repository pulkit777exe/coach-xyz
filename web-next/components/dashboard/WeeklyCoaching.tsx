import Link from 'next/link'
import type { DashboardAnalysis } from '@/lib/library'
import type { ScheduleEvent, Student } from '@/lib/org/types'
import type { TrainingObjective } from '@/lib/org/objectives'
import { readAnalysisSummary } from '@/lib/analysisSummary'

export default function WeeklyCoaching({
  objectives,
  roster,
  analyses,
  events,
}: {
  objectives: { objectives: TrainingObjective[] } | null
  roster: { students: Student[] } | null
  analyses: DashboardAnalysis[] | null
  events: ScheduleEvent[] | null
}) {
  const now = new Date()
  const weekAgo = now.getTime() - 7 * 86_400_000
  const names = new Map(roster?.students.map((student) => [student.id, student.full_name]))
  const name = (id: string | null) => (id ? (names.get(id) ?? 'Roster athlete') : 'Unlinked clip')
  const flagged = analyses?.filter(
    (analysis) =>
      analysis.complete &&
      !analysis.error_code &&
      (analysis.unreviewed_findings === undefined
        ? readAnalysisSummary(analysis.summary_json).needsReview
        : analysis.unreviewed_findings > 0),
  )
  const completed = objectives?.objectives.filter(
    (objective) =>
      objective.status === 'done' && new Date(objective.updated_at).getTime() >= weekAgo,
  )
  const due = objectives?.objectives.filter(
    (objective) =>
      objective.status === 'active' &&
      objective.due_on &&
      new Date(`${objective.due_on}T23:59:59`).getTime() <= now.getTime() + 7 * 86_400_000,
  )
  const submitted = objectives?.objectives.filter(
    (objective) => objective.status === 'active' && objective.followup_analysis_job_id,
  )
  const next = events?.[0]

  return (
    <section className="mt-6" aria-labelledby="weekly-coaching-heading">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="weekly-coaching-heading" className="text-[20px] font-medium">
          Coaching this week
        </h2>
        <Link
          href="/dashboard/schedule"
          className="text-meta font-medium text-link hover:underline"
        >
          Schedule
        </Link>
      </div>
      <div className="grid overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-3">
        <div className="border-b border-border p-4 last:border-b-0 lg:border-r lg:border-b-0 lg:last:border-r-0">
          <h3 className="text-title font-medium">Clips flagged for review</h3>
          <p className="mt-1 text-meta text-muted-foreground">From your recent analyses</p>
          {submitted && submitted.length > 0 ? (
            <ul className="mt-3 space-y-2 border-b border-border pb-3">
              {submitted.slice(0, 4).map((objective) => (
                <li key={objective.id} className="text-meta">
                  <Link
                    href={`/dashboard/analysis/${objective.followup_analysis_job_id}`}
                    className="font-medium text-link hover:underline"
                  >
                    Review follow-up · {name(objective.student_id)}
                  </Link>
                  <p className="text-muted-foreground">{objective.title}</p>
                </li>
              ))}
            </ul>
          ) : null}
          {flagged === undefined ? (
            <p className="mt-3 text-meta">Review information unavailable.</p>
          ) : flagged.length === 0 ? (
            <p className="mt-3 text-meta">No recent clips flagged.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {flagged.slice(0, 4).map((analysis) => (
                <li key={analysis.server_job_id}>
                  <Link
                    href={`/dashboard/analysis/${analysis.server_job_id}`}
                    className="block text-body font-medium text-link hover:underline"
                  >
                    {name(analysis.student_id)}
                  </Link>
                  <p className="text-meta text-muted-foreground">
                    {analysis.display_name || analysis.file_name || 'Training clip'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-b border-border p-4 last:border-b-0 lg:border-r lg:border-b-0 lg:last:border-r-0">
          <h3 className="text-title font-medium">Completed objectives</h3>
          <p className="mt-1 text-meta text-muted-foreground">Updated in the last seven days</p>
          {completed === undefined ? (
            <p className="mt-3 text-meta">Objectives unavailable.</p>
          ) : completed.length === 0 ? (
            <p className="mt-3 text-meta">No completed objectives recorded this week.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {completed.slice(0, 4).map((objective) => (
                <li key={objective.id}>
                  {objective.student_id ? (
                    <Link
                      href={`/dashboard/students/${objective.student_id}`}
                      className="text-body font-medium text-link hover:underline"
                    >
                      {name(objective.student_id)}
                    </Link>
                  ) : (
                    <p className="text-body font-medium">Team objective</p>
                  )}
                  <p className="text-meta text-muted-foreground">{objective.title}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-b border-border p-4 last:border-b-0 lg:border-r lg:border-b-0 lg:last:border-r-0">
          <h3 className="text-title font-medium">Prepare for the next session</h3>
          <p className="mt-1 text-meta text-muted-foreground">
            {next ? next.title : events === null ? 'Schedule unavailable' : 'No upcoming session'}
          </p>
          <p className="mt-3 text-meta font-medium">Overdue or due in seven days</p>
          {due === undefined ? (
            <p className="mt-2 text-meta text-muted-foreground">Objectives unavailable.</p>
          ) : due.length === 0 ? (
            <p className="mt-2 text-meta text-muted-foreground">No upcoming deadlines.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {due.slice(0, 4).map((objective) => (
                <li key={objective.id} className="text-meta">
                  {objective.student_id ? (
                    <Link
                      href={`/dashboard/students/${objective.student_id}`}
                      className="font-medium text-link hover:underline"
                    >
                      {name(objective.student_id)}
                    </Link>
                  ) : (
                    'Team objective'
                  )}{' '}
                  · {objective.title}
                  <p className="text-muted-foreground">Due {objective.due_on}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}
