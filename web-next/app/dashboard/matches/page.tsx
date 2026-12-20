import { loadPage } from '../_shell'
import { redirect } from 'next/navigation'
import { orgMatches, orgTeams } from '@/lib/serverData'
import { hasPermission } from '@/lib/permissions'
import PageHeader from '@/components/org/PageHeader'
import MatchCenter from '@/components/matches/MatchCenter'

export const metadata = { title: 'Match Center | CoachXYZ' }

export default async function MatchCenterPage() {
  const { role, auth0Id } = await loadPage('org')
  if (role === 'player') redirect('/dashboard')
  const [matchResult, teamResult] = await Promise.all([
    orgMatches(auth0Id).catch(() => null),
    orgTeams(auth0Id).catch(() => null),
  ])
  const footballTeams =
    teamResult?.teams.filter((team) =>
      ['football', 'soccer'].includes(team.sport?.trim().toLowerCase() ?? ''),
    ) ?? []
  const teamIds = new Set(footballTeams.map((team) => team.id))
  return (
    <div className="mx-auto max-w-[1200px] px-6 py-6 lg:px-8">
      <PageHeader
        trail={['Home', 'Match Center']}
        title="Football Match Center"
        description="Explore match-event reception patterns and compare two players using a synthetic demonstration fixture."
      />
      {matchResult && teamResult ? (
        <MatchCenter
          key={auth0Id}
          auth0Id={auth0Id}
          matches={matchResult.matches.filter(
            (match) => match.team_id && teamIds.has(match.team_id),
          )}
          teams={footballTeams}
          canManage={hasPermission(role, 'team.manage')}
        />
      ) : (
        <p role="alert" className="rounded-md border border-border p-4 text-meta text-destructive">
          Could not load matches or teams. Refresh this page to retry.
        </p>
      )}
    </div>
  )
}
