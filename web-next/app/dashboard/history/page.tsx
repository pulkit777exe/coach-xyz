import type { Metadata } from 'next'
import { loadPage } from '../_shell'
import { getDashboardAnalyses } from '@/lib/serverData'
import Link from 'next/link'
import AccessDenied from '@/components/AccessDenied'
import PageHeader from '@/components/org/PageHeader'
import EmptyState from '@/components/org/EmptyState'
import StatusPill from '@/components/org/StatusPill'
import { Button } from '@/components/9ui/ui/button'
import { HISTORY_NAV_ROLES } from '@/lib/nav'
import { formatDateMed } from '@/lib/date'
import { summaryNumber } from '@/lib/analysis'
import { formatFormScore, historyConfirmedEventsLabel } from '@/lib/analysisDisplay'

export const metadata: Metadata = {
  title: 'History | CoachXYZ',
  description: 'Browse all your past video analyses.',
}

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; q?: string; status?: string }>
}) {
  const { auth0Id, role } = await loadPage('org')
  if (!HISTORY_NAV_ROLES.includes(role)) {
    return <AccessDenied page="History" allowedRoles={HISTORY_NAV_ROLES} />
  }
  const params = await searchParams
  const rawPage = Number(params.page)
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1
  const q = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : ''
  const status =
    params.status === 'complete' || params.status === 'failed' || params.status === 'active'
      ? params.status
      : undefined
  const perPage = 20
  const offset = (page - 1) * perPage

  const filterParams = new URLSearchParams()
  if (q) filterParams.set('q', q)
  if (status) filterParams.set('status', status)
  const filterQuery = filterParams.toString()
  const withFilters = (nextPage: number) => {
    const next = new URLSearchParams(filterQuery)
    next.set('page', String(nextPage))
    return `/dashboard/history?${next.toString()}`
  }

  // Fetch one extra to detect whether a next page exists without a separate count query
  let analyses: Awaited<ReturnType<typeof getDashboardAnalyses>>['analyses'] = []
  let hasNextPage = false
  let error = null

  try {
    const res = await getDashboardAnalyses(auth0Id, perPage + 1, offset, {
      q: q || undefined,
      status,
    })
    hasNextPage = res.analyses.length > perPage
    analyses = res.analyses.slice(0, perPage)
  } catch (err) {
    console.error('Failed to load history:', err)
    error = err instanceof Error ? err.message : 'Failed to load history'
  }

  return (
    <div className="bg-grid relative mx-auto max-w-[1080px] px-6 py-6 lg:px-8">
      <PageHeader
        trail={['Home', 'History']}
        title="All Analyses"
        description="Browse all your past video analyses."
      />

      <form
        className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end"
        method="get"
        action="/dashboard/history"
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-meta text-muted-foreground">
          <span>Search</span>
          <input
            name="q"
            defaultValue={q}
            placeholder="Search by name, file, or job ID"
            className="h-9 rounded-[6px] border border-border bg-background px-3 text-body text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          />
        </label>
        <label className="flex flex-col gap-1 text-meta text-muted-foreground sm:w-40">
          <span>Status</span>
          <select
            name="status"
            defaultValue={status ?? ''}
            className="h-9 rounded-[6px] border border-border bg-background px-3 text-body text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <option value="">All</option>
            <option value="complete">Done</option>
            <option value="active">Running</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <div className="flex gap-2">
          <Button type="submit" variant="outline">
            Filter
          </Button>
          {q || status ? (
            <Button
              variant="ghost"
              nativeButton={false}
              render={<Link href="/dashboard/history" />}
            >
              Clear
            </Button>
          ) : null}
        </div>
      </form>

      {/* Mutually exclusive on purpose. These two used to render together: on a failed
          read `analyses` is still `[]`, so a coach saw a red banner AND a "No analyses
          found — Upload a video" card with a live Start button. The state that invites a
          DUPLICATE upload was the prominent one. `error` is assigned nowhere else, so
          it can gate the list outright rather than being a banner above it. */}
      {error ? (
        <div className="rounded-[6px] border border-destructive/20 bg-destructive/10 px-4 py-3 text-body text-destructive">
          Failed to load history. Please try again later.
        </div>
      ) : analyses.length === 0 ? (
        <div className="rounded-[6px] border border-border bg-card">
          <EmptyState
            title={q || status ? 'No matching analyses' : 'No analyses found'}
            description={
              q || status
                ? 'Try adjusting your search or filters.'
                : 'Upload a video to run your first analysis.'
            }
            action={
              q || status ? (
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<Link href="/dashboard/history" />}
                >
                  Clear filters
                </Button>
              ) : (
                <Button nativeButton={false} render={<Link href="/dashboard/new-analysis" />}>
                  Start Your First Analysis
                </Button>
              )
            }
          />
        </div>
      ) : (
        <>
          <div className="rounded-[6px] border border-border bg-card">
            {analyses.map((a) => (
              <Link
                key={a.server_job_id}
                href={`/dashboard/analysis/${a.server_job_id}`}
                className="flex h-[72px] items-center justify-between gap-4 border-b border-border px-4 transition-colors duration-150 last:border-b-0 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [content-visibility:auto] [contain-intrinsic-size:auto_72px]"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium leading-[1.4] text-foreground">
                    {a.display_name || a.file_name || 'Untitled'}
                    {a.player_index !== null && ` — Player ${a.player_index}`}
                  </p>
                  <div className="mt-0.5 flex items-center gap-3 text-meta text-muted-foreground">
                    <span>{formatDateMed(a.requested_at)}</span>
                    <span>{a.model}</span>
                    {a.file_size_bytes ? (
                      <span className="tabular-nums">
                        {(a.file_size_bytes / (1024 * 1024)).toFixed(1)} MB
                      </span>
                    ) : null}
                    {a.download_count > 0 ? (
                      <span className="tabular-nums">
                        {a.download_count} download{a.download_count > 1 ? 's' : ''}
                      </span>
                    ) : null}
                    {historyConfirmedEventsLabel(a) ? (
                      <span className="tabular-nums">{historyConfirmedEventsLabel(a)}</span>
                    ) : null}
                  </div>
                </div>
                <div className="ml-4 flex shrink-0 items-center gap-3">
                  {summaryNumber(a.summary_json, 'form_score') !== null ? (
                    <div className="text-right">
                      <p className="text-[18px] font-semibold leading-none tabular-nums text-foreground">
                        {formatFormScore(summaryNumber(a.summary_json, 'form_score'))}
                      </p>
                      <p className="mt-1 text-label font-medium uppercase leading-none tracking-[0.08em] text-muted-foreground">
                        Exp. score
                      </p>
                    </div>
                  ) : null}
                  <StatusPill tone={a.complete ? 'green' : a.error_code ? 'red' : 'amber'}>
                    {a.complete ? 'Done' : a.error_code ? 'Failed' : 'Running'}
                  </StatusPill>
                </div>
              </Link>
            ))}
          </div>

          {(page > 1 || hasNextPage) && (
            <div className="mt-6 flex justify-center gap-2">
              {page > 1 ? (
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<Link href={withFilters(page - 1)} />}
                >
                  Previous
                </Button>
              ) : null}
              {hasNextPage ? (
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<Link href={withFilters(page + 1)} />}
                >
                  Next
                </Button>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  )
}
