import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { readAnalysisListEntries } from '@/lib/analysisSummaryList'
import { getDashboardAnalyses, getDashboardAnalysisDetail, getOrgContext } from '@/lib/serverData'
import { getSession } from '@/lib/session'
import { unstable_noStore as noStore } from 'next/cache'
import HistoryChat from '@/components/HistoryChat'
import ConversationHistorySidebar from '@/components/analysis/ConversationHistorySidebar'
import { analysisDetailCapabilities } from '@/lib/permissions'

export default async function ChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ prompt?: string }>
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  noStore()
  const [session, orgCtx] = await Promise.all([getSession(), getOrgContext()])
  if (!session) {
    redirect('/auth/login')
  }
  const { auth0Id, role } = orgCtx
  const capabilities = analysisDetailCapabilities(role)

  const [result, analyses] = await Promise.all([
    getDashboardAnalysisDetail(auth0Id, id).catch(() => null),
    getDashboardAnalyses(auth0Id).catch(() => ({ analyses: [] as Array<Record<string, unknown>> })),
  ])
  if (!result?.analysis) {
    notFound()
  }

  const recent = readAnalysisListEntries((analyses.analyses ?? []).slice(0, 30))

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <Link
          href={`/dashboard/analysis/${id}`}
          className="text-meta font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          ← Back to Analysis
        </Link>
        <h1 className="text-lead font-semibold text-foreground">AI Coach Chat</h1>
      </div>
      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <ConversationHistorySidebar
          auth0Id={auth0Id}
          currentJobId={id}
          analyses={recent}
          canManageAnalysis={capabilities.canManageAnalysis}
        />
        <div className="h-[calc(100vh-220px)] min-h-[480px] rounded-[6px] border border-border bg-card overflow-hidden lg:h-[calc(100vh-140px)]">
          <HistoryChat
            auth0Id={auth0Id}
            initialAnalysis={result.analysis}
            initialPrompt={typeof sp.prompt === 'string' ? sp.prompt : undefined}
          />
        </div>
      </div>
    </div>
  )
}
