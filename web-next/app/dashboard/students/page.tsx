import type { Metadata } from 'next'
import { loadPage } from '../_shell'
import { orgStudents, orgStudentsSports, orgTeams } from '@/lib/serverData'
import StudentsClient from '@/components/org/StudentsClient'
import PageHeader from '@/components/org/PageHeader'
import { hasPermission } from '@/lib/permissions'

export const metadata: Metadata = {
  title: 'Students | CoachXYZ',
  description: 'Manage your roster, attendance, and notes.',
}

export default async function StudentsPage() {
  const { auth0Id, role, data } = await loadPage('org', {
    // `null` rather than `{ students: [] }`. The roster read and the "there is no
    // roster" answer are different facts, and collapsing them here made a coach with
    // thirty players read "No students yet" — with a live Add button — on a failed
    // fetch. `sports`/`teams` only populate the filter dropdowns, so an empty list
    // there costs a filter, not a claim about the org.
    students: (ctx) => orgStudents(ctx.auth0Id).catch(() => null),
    sports: (ctx) => orgStudentsSports(ctx.auth0Id).catch(() => ({ sports: [] as string[] })),
    teams: (ctx) =>
      orgTeams(ctx.auth0Id).catch(() => ({
        teams: [] as Awaited<ReturnType<typeof orgTeams>>['teams'],
      })),
  })

  return (
    <div className="mx-auto max-w-[1080px] px-6 py-6 lg:px-8">
      <PageHeader
        trail={['Home', 'Students']}
        title="Students"
        description="Manage your roster, attendance, and notes."
      />

      <div className="mt-6">
        <StudentsClient
          auth0Id={auth0Id}
          initialStudents={data.students?.students ?? []}
          rosterFailed={data.students === null}
          sports={data.sports.sports}
          teams={data.teams.teams}
          canManage={hasPermission(role, 'player.manage')}
          canInvite={hasPermission(role, 'org.invite')}
        />
      </div>
    </div>
  )
}
