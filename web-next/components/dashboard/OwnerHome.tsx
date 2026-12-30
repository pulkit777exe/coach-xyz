import type { ReactNode } from 'react'
import Link from 'next/link'
import type { ReactNode as WeeklyPanel } from 'react'
import {
  CalendarDays,
  CalendarIcon,
  ClockIcon,
  FileTextIcon,
  Plus,
  UserPlus,
  Users,
  Video,
} from 'lucide-react'

import StatusPill from '@/components/org/StatusPill'
import type { DashboardAnalysis, DashboardStats } from '@/lib/library'
import { cn } from '@/lib/utils'
import { ORG_MEMBER_ROLE_LABELS, type OrgMembersResponse } from '@/lib/members'
import type { OrgOverview, ReportRecord, ScheduleEvent } from '@/lib/org/types'
import type { OrgSubscription } from '@/lib/org/subscription'
import type { DashboardQuickActions } from '@/lib/permissions'
import { initials } from '@/lib/initials'
import { formatDayWeekday } from '@/lib/date'
import { analysisScore } from '@/lib/analysis'
import { formatFormScore } from '@/lib/analysisDisplay'

export const shellClass = 'relative mx-auto max-w-[1180px] px-6 py-9 lg:px-10 lg:py-12'

const rowLinkClass =
  'flex h-9 items-center gap-2.5 rounded-[4px] px-2 transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40'

const cardClass = 'rounded-lg border border-border bg-card p-5'

const metricLabelClass = 'text-meta font-medium leading-[1.3] text-muted-foreground'

const headingClass = 'text-lead font-medium leading-[1.4] text-foreground'

const linkFocusClass =
  'transition-colors duration-150 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40'

// ── Greeting ────────────────────────────────────────────────────────────────

function greeting(now: Date): string {
  const hour = now.getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export function GreetingHeader({ firstName }: { firstName: string }) {
  const now = new Date()
  const dateLine = now.toLocaleDateString('en', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  })
  return (
    <header className="mb-8 border-b border-border pb-6">
      <h1 className="text-[32px] font-medium leading-[1.2] tracking-[-0.035em] text-foreground">
        {greeting(now)}, {firstName}.
      </h1>
      <p className="mt-1.5 text-body leading-[1.5] tabular-nums text-muted-foreground">
        {dateLine}
      </p>
    </header>
  )
}

// ── Shared dashboard building blocks (module level — never nested) ─────────

export function ErrorBanner({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <div className="mb-2 rounded-[6px] border border-destructive/20 bg-destructive/10 px-4 py-3 text-body text-destructive">
      Failed to load dashboard data. Please try again later.
    </div>
  )
}

export function SectionHeading({
  title,
  href,
  linkLabel,
}: {
  title: string
  /** When either is omitted the heading renders without its "View all"-style link. */
  href?: string
  linkLabel?: string
}) {
  return (
    <div className="mb-1 flex items-baseline justify-between gap-4">
      <h2 className={headingClass}>{title}</h2>
      {href && linkLabel ? (
        <Link href={href} className={`text-meta text-muted-foreground ${linkFocusClass}`}>
          {linkLabel}
        </Link>
      ) : null}
    </div>
  )
}

export function ListShell({ children }: { children: ReactNode }) {
  return <ul className="space-y-0.5 py-0.5">{children}</ul>
}

export function ListRow({
  href,
  icon,
  label,
  meta,
  trailing,
}: {
  href: string
  icon: ReactNode
  label: ReactNode
  meta?: ReactNode
  trailing?: ReactNode
}) {
  return (
    <li>
      <Link href={href} className={rowLinkClass}>
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate text-body leading-[1.4] text-foreground">
          {label}
        </span>
        {meta ? (
          <span className="shrink-0 text-meta tabular-nums text-muted-foreground">{meta}</span>
        ) : null}
        {trailing}
      </Link>
    </li>
  )
}

export function StatTiles({
  tiles,
}: {
  tiles: { label: string; value: number | string; meta?: string }[]
}) {
  return (
    <div className="mt-7 grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-4">
      {tiles.map((stat) => (
        <div
          key={stat.label}
          className="border-b border-r border-border px-5 py-4 [&:nth-child(2n)]:border-r-0 [&:nth-last-child(-n+2)]:border-b-0 lg:border-b-0 lg:[&:nth-child(2n)]:border-r lg:last:border-r-0"
        >
          <p className={metricLabelClass}>{stat.label}</p>
          <p className="mt-1.5 text-[28px] font-mono font-medium leading-[1.1] tracking-[-0.01em] tabular-nums text-foreground">
            {stat.value}
          </p>
          {stat.meta ? (
            <p className="mt-1 text-caption text-muted-foreground">{stat.meta}</p>
          ) : null}
        </div>
      ))}
    </div>
  )
}

export function EmptyCard({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-[6px] border border-border bg-card px-4 py-6 text-center text-meta text-muted-foreground">
      {children}
    </p>
  )
}

export function FirstRunCard({
  canInvite = false,
  canManageStudents = true,
}: {
  canInvite?: boolean
  canManageStudents?: boolean
}) {
  const steps = [
    ...(canManageStudents
      ? [
          {
            href: '/dashboard/students',
            label: 'Add your first student',
            detail: 'Build your roster so analyses and reports have context.',
          },
        ]
      : []),
    {
      href: '/dashboard/new-analysis',
      label: 'Run your first analysis',
      detail: 'Upload a video to get AI form scoring and coaching feedback.',
    },
    ...(canInvite
      ? [
          {
            href: '/dashboard/members',
            label: 'Invite your staff',
            detail: 'Bring coaches into the workspace with role-based access.',
          },
        ]
      : []),
  ]
  return (
    <div className="rounded-[6px] border border-border bg-card p-5">
      <p className="text-body font-medium text-foreground">Set up your workspace</p>
      <p className="mt-1 text-meta text-muted-foreground">
        A few quick steps to get your coaching workflow ready.
      </p>
      <ul className="mt-4 space-y-3">
        {steps.map((step, i) => (
          <li key={step.href} className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium text-muted-foreground">
              {i + 1}
            </span>
            <div className="min-w-0">
              <Link
                href={step.href}
                className="text-body font-medium text-foreground hover:underline"
              >
                {step.label}
              </Link>
              <p className="text-meta text-muted-foreground">{step.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ActionTile({
  href,
  icon: Icon,
  label,
}: {
  href: string
  icon: React.ElementType
  label: string
}) {
  const primary = href === '/dashboard/new-analysis'
  return (
    <Link
      href={href}
      className={cn(
        'inline-flex min-h-9 items-center gap-2 rounded-md px-3 py-2 text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
        primary
          ? 'bg-foreground text-background hover:bg-foreground/85'
          : 'border border-border bg-card text-foreground hover:bg-accent',
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {label}
    </Link>
  )
}

export function QuickActions({ analyze, manageStudents, schedule, invite }: DashboardQuickActions) {
  const tiles = [
    ...(analyze ? [{ href: '/dashboard/new-analysis', icon: Plus, label: 'New analysis' }] : []),
    ...(manageStudents ? [{ href: '/dashboard/students', icon: Users, label: 'Add student' }] : []),
    ...(schedule
      ? [{ href: '/dashboard/schedule', icon: CalendarDays, label: 'Schedule event' }]
      : []),
    ...(invite ? [{ href: '/dashboard/members', icon: UserPlus, label: 'Invite member' }] : []),
  ]
  if (tiles.length === 0) return null
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {tiles.map((tile) => (
        <ActionTile key={tile.href} {...tile} />
      ))}
    </div>
  )
}

// ── Shared feed rows (defined once, reused by CoachHome) ────────────────────

export function RecentList({
  analyses,
  limit,
  showHistoryLink,
}: {
  analyses: DashboardAnalysis[] | null
  limit: number
  /** False for roles outside HISTORY_NAV_ROLES (no analysis.read → no History link). */
  showHistoryLink: boolean
}) {
  // null = the page skipped the fetch (role may not read analyses — medical)
  // or it failed (the error banner shows): no section at all, rather than an
  // empty card pointing at an analysis tile the role doesn't have.
  if (analyses === null) return null
  const rows = analyses.slice(0, limit)
  return (
    <section className="mt-8">
      <SectionHeading
        title="Recents"
        href={showHistoryLink ? '/dashboard/history' : undefined}
        linkLabel={showHistoryLink ? 'View all' : undefined}
      />
      {analyses.length === 0 ? (
        <EmptyCard>No analyses yet — run your first one above.</EmptyCard>
      ) : (
        <ListShell>
          {rows.map((a) => {
            const score = analysisScore(a)
            return (
              <ListRow
                key={a.server_job_id}
                href={`/dashboard/analysis/${a.server_job_id}`}
                icon={<Video className="size-4" />}
                label={
                  <>
                    {a.display_name || a.file_name || 'Untitled video'}
                    {a.player_index !== null ? (
                      <span className="text-muted-foreground">{` — Player ${a.player_index}`}</span>
                    ) : null}
                  </>
                }
                meta={score !== null ? formatFormScore(score) : undefined}
                trailing={
                  <StatusPill tone={a.complete ? 'green' : a.error_code ? 'red' : 'gray'}>
                    {a.complete ? 'Done' : a.error_code ? 'Failed' : 'Running'}
                  </StatusPill>
                }
              />
            )
          })}
        </ListShell>
      )}
    </section>
  )
}

export function UpcomingList({ events }: { events: ScheduleEvent[] | null }) {
  return (
    <section className="mt-8">
      <SectionHeading title="Upcoming events" href="/dashboard/schedule" linkLabel="Schedule" />
      {events === null || events.length === 0 ? (
        <EmptyCard>
          {events === null ? 'Events failed to load.' : 'No upcoming events in the next 30 days.'}
        </EmptyCard>
      ) : (
        <ListShell>
          {events.map((e) => (
            <ListRow
              key={e.id}
              href="/dashboard/schedule"
              icon={<CalendarIcon className="size-4" />}
              label={e.title}
              meta={
                <span className="inline-flex items-center gap-1">
                  <ClockIcon className="size-3" />
                  {formatDayWeekday(e.starts_at)}
                </span>
              }
            />
          ))}
        </ListShell>
      )}
    </section>
  )
}

export function ReportsList({ reports, limit }: { reports: ReportRecord[] | null; limit: number }) {
  const rows = (reports ?? []).slice(0, limit)
  return (
    <section className="mt-8">
      <SectionHeading title="Recent reports" href="/dashboard/reports" linkLabel="All reports" />
      {reports === null || reports.length === 0 ? (
        // `null` is a failed read (the page's shared catch), not an empty org: the
        // old copy told a club with 20 reports it had none. Same shape as
        // UpcomingList above — "no reports" and "could not read the reports" call
        // for different next actions, so they must not share a sentence.
        <EmptyCard>
          {reports === null ? 'Reports failed to load.' : 'No reports generated yet.'}
        </EmptyCard>
      ) : (
        <ListShell>
          {rows.map((r) => (
            <ListRow
              key={r.id}
              href={`/dashboard/reports/${r.id}`}
              icon={<FileTextIcon className="size-4" />}
              label={r.title}
              meta={r.full_name || 'Organization'}
            />
          ))}
        </ListShell>
      )}
    </section>
  )
}

// ── Owner-only cards ────────────────────────────────────────────────────────

function healthMetrics(overview: OrgOverview, staffCount: number | null) {
  return [
    { label: 'Students', value: overview.student_count },
    {
      label: 'Attendance',
      value:
        overview.avg_attendance_rate !== null
          ? `${Math.round(overview.avg_attendance_rate)}%`
          : '—',
    },
    { label: 'Upcoming events', value: overview.upcoming_events },
    { label: 'Sessions this month', value: overview.sessions_this_month },
    { label: 'Staff', value: staffCount !== null ? staffCount : '—' },
  ]
}

function HealthCard({
  overview,
  staffCount,
}: {
  overview: OrgOverview | null
  staffCount: number | null
}) {
  const metrics = overview !== null ? healthMetrics(overview, staffCount) : []
  return (
    <section className={cardClass}>
      <h2 className={headingClass}>Organization health</h2>
      {metrics.length > 0 ? (
        <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
          {metrics.map((metric) => (
            <div key={metric.label}>
              <p className={metricLabelClass}>{metric.label}</p>
              <p className="mt-1 text-[20px] font-mono font-medium leading-[1.2] tabular-nums text-foreground">
                {metric.value}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-3">
          <FirstRunCard canInvite />
        </div>
      )}
    </section>
  )
}

function PlanCard({
  subscription,
  subscriptionFailed,
}: {
  subscription: OrgSubscription | null
  /**
   * True only when the page's own `orgSubscription` call rejected. `subscription ===
   * null` cannot say which it is — the same value covers "this role may not read
   * the plan" and "the read failed" — and the second case used to answer an owner
   * whose read 500'd with "Plan details are visible to owners", a false statement
   * about the person reading it. The page is the only place that knows.
   */
  subscriptionFailed: boolean
}) {
  // `subscription` is an async response, so a partial one (or a shape change) must
  // not throw here — `OrgSubscription` types both of these as required, so nothing
  // but an explicit guard catches it. The same two dereferences were unguarded in
  // components/org/settings/buildSettingsSections.tsx, where one missing counter
  // blanked the whole panel.
  const tier = subscription?.subscription?.tier
  const usage = subscription?.usage_today
  // Absent `usage_today` is UNKNOWN; an empty one is a real zero. The distinction is
  // load-bearing: the server builds `usage_today` from the usage rows it found
  // (`getTodayUsage`), so an org that has run nothing today gets `{}` and must read
  // as 0 — while a partial payload must not print a confident "0 analyses today".
  const used = usage === undefined ? undefined : (usage['analysis'] ?? 0)
  const limit = subscription?.daily_analysis_limit
  const percent =
    used !== undefined && limit !== undefined && limit > 0
      ? Math.min(100, Math.round((used / limit) * 100))
      : 0
  return (
    <section className={cardClass}>
      <div className="flex items-center justify-between gap-3">
        <h2 className={headingClass}>Plan &amp; usage</h2>
        {subscription !== null ? <StatusPill tone="primary">{tier ?? '—'}</StatusPill> : null}
      </div>
      {subscription !== null ? (
        <>
          <p className={`mt-4 ${metricLabelClass}`}>Analyses today</p>
          <p className="mt-1 text-[20px] font-mono font-medium leading-[1.2] tabular-nums text-foreground">
            {/* An unreadable half reads `—`, never `0`: "0 / 0" would assert a plan that
                permits no analyses at all, and "0 / 20" would assert no usage was made —
                both numbers the response does not carry. */}
            {used ?? '—'} / {limit ?? '—'}
          </p>
          <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
        </>
      ) : subscriptionFailed ? (
        // Reads as a failure, because that is what it is: the page fetched this and
        // the fetch rejected.
        <p className="mt-4 text-meta text-muted-foreground">Plan details failed to load.</p>
      ) : (
        // The remaining null: the role is not entitled to read the plan, or a sibling
        // fetch in the same Promise.all rejected before this one was assigned. Either
        // way the page cannot see why, so it says nothing about the viewer's role.
        <p className="mt-4 text-meta text-muted-foreground">Plan details are unavailable.</p>
      )}
    </section>
  )
}

function StaffPreview({ members }: { members: OrgMembersResponse | null }) {
  const rows = members !== null ? members.members.slice(0, 5) : []
  return (
    <section className="mt-8">
      <SectionHeading title="Staff" href="/dashboard/members" linkLabel="Manage members →" />
      {/* Same shape as TeamsCard in CoachHome: `null` is a failed read (the page
          passes `.catch(() => null)` on orgMembers), and "No staff members yet"
          told an owner of a full roster that they had none. OwnerHome only renders
          for owner/admin — the two roles the fetch is gated on — so `null` here has
          no third meaning. */}
      {members === null ? (
        <EmptyCard>Staff failed to load.</EmptyCard>
      ) : rows.length > 0 ? (
        <ListShell>
          {rows.map((member) => {
            const name = member.display_name ?? member.member_email ?? 'Member'
            const email = member.member_email
            return (
              <li key={member.id} className="flex h-9 items-center gap-2.5 px-2">
                <span className="grid size-8 shrink-0 place-items-center rounded-[4px] bg-muted text-label font-medium text-muted-foreground">
                  {initials(name, '?')}
                </span>
                <span className="min-w-0 flex-1 truncate text-body leading-[1.4] text-foreground">
                  {name}
                </span>
                {email ? (
                  <span
                    className="hidden w-[220px] shrink-0 truncate text-meta text-muted-foreground sm:block"
                    title={email}
                  >
                    {email}
                  </span>
                ) : null}
                <StatusPill>{ORG_MEMBER_ROLE_LABELS[member.role]}</StatusPill>
              </li>
            )
          })}
        </ListShell>
      ) : (
        <EmptyCard>No staff members yet.</EmptyCard>
      )}
    </section>
  )
}

// ── Owner home — org health focus ───────────────────────────────────────────

export default function OwnerHome({
  firstName,
  weekly,
  error,
  stats,
  analyses,
  events,
  reports,
  overview,
  members,
  subscription,
  subscriptionFailed,
  showHistoryLink,
  quickActions,
  showWorkspaceSetup = false,
}: {
  firstName: string
  weekly?: WeeklyPanel
  error: string | null
  stats: DashboardStats | null
  analyses: DashboardAnalysis[] | null
  events: ScheduleEvent[] | null
  reports: ReportRecord[] | null
  overview: OrgOverview | null
  members: OrgMembersResponse | null
  subscription: OrgSubscription | null
  /** Whether the page's own subscription read rejected — see PlanCard. */
  subscriptionFailed: boolean
  showHistoryLink: boolean
  quickActions: DashboardQuickActions
  showWorkspaceSetup?: boolean
}) {
  const statCards =
    stats !== null
      ? [
          { label: 'Total Analyses', value: stats.total_analyses },
          { label: 'Completed', value: stats.completed_analyses },
          { label: 'In Progress', value: stats.in_progress_analyses },
          { label: 'Downloads', value: stats.total_downloads },
        ]
      : []

  const staffCount = members !== null ? members.members.length : null

  return (
    <div className={shellClass}>
      <GreetingHeader firstName={firstName} />
      <ErrorBanner show={error !== null} />

      {showWorkspaceSetup ? (
        <section
          className="mb-6 rounded-lg border border-border bg-card p-5"
          aria-label="Academy setup"
        >
          <h2 className="text-lead font-medium text-foreground">Set up your academy</h2>
          <p className="mt-2 text-body text-muted-foreground">
            Name your workspace, organize teams by sport, build your roster and invite coaching
            staff.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              className="text-body font-medium text-primary hover:underline"
              href="/dashboard/org"
            >
              Name workspace
            </Link>
            <Link
              className="text-body font-medium text-primary hover:underline"
              href="/dashboard/teams"
            >
              Create teams
            </Link>
            <Link
              className="text-body font-medium text-primary hover:underline"
              href="/dashboard/students"
            >
              Add or import players
            </Link>
            <Link
              className="text-body font-medium text-primary hover:underline"
              href="/dashboard/members"
            >
              Invite staff
            </Link>
          </div>
        </section>
      ) : null}
      <QuickActions {...quickActions} />
      {weekly}
      {statCards.length > 0 ? <StatTiles tiles={statCards} /> : null}

      {/* Organization health and plan usage. */}
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <HealthCard overview={overview} staffCount={staffCount} />
        <PlanCard subscription={subscription} subscriptionFailed={subscriptionFailed} />
      </div>

      <div className="grid gap-x-8 xl:grid-cols-[1.3fr_1fr]">
        <div>
          <RecentList analyses={analyses} limit={6} showHistoryLink={showHistoryLink} />
          <ReportsList reports={reports} limit={4} />
        </div>
        <div>
          <UpcomingList events={events} />
          <StaffPreview members={members} />
        </div>
      </div>
    </div>
  )
}
