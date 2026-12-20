import type { Metadata } from 'next'
import { loadPage } from '../_shell'
import { orgReports, orgStudents } from '@/lib/serverData'
import ReportsClient from '@/components/org/ReportsClient'
import PageHeader from '@/components/org/PageHeader'
import { hasPermission } from '@/lib/permissions'

export const metadata: Metadata = {
  title: 'Reports | CoachXYZ',
  description: 'AI-assisted player evaluation reports.',
}

export default async function ReportsPage() {
  const { auth0Id, role, data } = await loadPage('org', {
    reports: (ctx) => orgReports(ctx.auth0Id).catch(() => null),
    students: (ctx) => orgStudents(ctx.auth0Id).catch(() => ({ students: [] })),
  })

  return (
    <div className="bg-grid relative mx-auto max-w-[1080px] px-6 py-6 lg:px-8">
      <PageHeader
        trail={['Home', 'Reports']}
        title="Reports"
        description="AI-assisted player evaluations and exports."
      />
      <div className="mt-6">
        <ReportsClient
          auth0Id={auth0Id}
          initialReports={data.reports?.reports ?? []}
          students={data.students.students}
          canWrite={hasPermission(role, 'report.create')}
          canSend={hasPermission(role, 'report.export')}
          canDelete={hasPermission(role, 'report.delete')}
          initialLoadFailed={data.reports === null}
        />
      </div>
    </div>
  )
}
