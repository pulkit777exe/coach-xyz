import type { Metadata } from 'next'
import { loadPage } from '../_shell'
import { orgSeasons, orgStudents, orgTeams } from '@/lib/serverData'
import TeamsClient from '@/components/org/TeamsClient'
import PageHeader from '@/components/org/PageHeader'
import { hasPermission, TEAM_DELETE_ROLES } from '@/lib/permissions'

export const metadata: Metadata = {
  title: 'Teams | CoachXYZ',
  description: 'Organize your roster into teams for scoped coaching and trends.',
}

export default async function TeamsPage() {
  const { auth0Id, role, data } = await loadPage('org', {
    // `null` rather than an empty list, for both lists that back a rendered claim.
    // `teams` drives "No teams yet"; `students` populates the Teams→Players picker,
    // where an empty list silently removes every player from the add-member control.
    teams: (ctx) => orgTeams(ctx.auth0Id).catch(() => null),
    students: (ctx) => orgStudents(ctx.auth0Id).catch(() => null),
    // Seasons only back the inline "No seasons yet." label rather than an EmptyState,
    // but a rejected read is still not the same fact as an org with no seasons.
    seasons: (ctx) => orgSeasons(ctx.auth0Id).catch(() => null),
  })

  return (
    <div className="relative mx-auto max-w-[1180px] px-6 py-9 lg:px-10">
      <PageHeader
        trail={['Home', 'Teams']}
        title="Teams"
        description="Organize your roster into teams for scoped coaching and trends."
      />

      <div className="mt-6">
        <TeamsClient
          auth0Id={auth0Id}
          initialTeams={data.teams?.teams ?? []}
          teamsFailed={data.teams === null}
          initialSeasons={data.seasons?.seasons ?? []}
          seasonsFailed={data.seasons === null}
          students={data.students?.students ?? []}
          studentsFailed={data.students === null}
          canManage={hasPermission(role, 'team.manage')}
          canCreateTeam={hasPermission(role, 'team.create')}
          canDeleteTeam={TEAM_DELETE_ROLES.includes(role)}
        />
      </div>
    </div>
  )
}
