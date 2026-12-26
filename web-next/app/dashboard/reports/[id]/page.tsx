import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/session'
import { getOrgContext, orgReport } from '@/lib/serverData'
import { unstable_noStore as noStore } from 'next/cache'
import { REPORT_TYPE_LABELS } from '@/lib/org/types'
import type { ReportType } from '@/lib/org/types'
import { formatDateMed } from '@/lib/date'
import ReportBody from '@/components/org/ReportBody'
import PrintReportButton from '@/components/org/PrintReportButton'
import PageHeader from '@/components/org/PageHeader'

export function generateMetadata(): Metadata {
  return { title: 'Report | CoachXYZ', description: 'Generated coach report.' }
}

export default async function ReportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  noStore()
  const [session, orgCtx] = await Promise.all([getSession(), getOrgContext()])
  if (!session) redirect('/auth/login')
  const { id } = await params
  if (orgCtx.role === 'player') redirect(`/player/reports/${encodeURIComponent(id)}`)
  const { auth0Id } = orgCtx

  const { report } = await orgReport(auth0Id, id).catch(() => ({ report: null }))
  if (!report) notFound()

  return (
    <div className="mx-auto max-w-[800px] px-6 py-6 lg:px-8">
      <PageHeader
        trail={['Reports', report.title || 'Untitled']}
        title={report.title || 'Untitled'}
        description={`${report.full_name || 'Organization'} · ${
          REPORT_TYPE_LABELS[report.report_type as ReportType] ?? report.report_type
        } · ${
          report.period_start
            ? `${formatDateMed(report.period_start)} → ${formatDateMed(report.period_end ?? report.period_start)}`
            : 'All time'
        }`}
        actions={<PrintReportButton />}
      />

      <div className="mt-6">
        <ReportBody report={report} showGenerated />
      </div>

      <style>{`@media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }`}</style>
    </div>
  )
}
