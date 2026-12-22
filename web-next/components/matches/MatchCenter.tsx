'use client'

import { useState } from 'react'
import Link from 'next/link'
import ReceptionComparison from './ReceptionComparison'
import { DEMO_FIXTURE_ID } from '@/lib/matchEvents'
import { orgLinkDemoFixture, type Match } from '@/lib/org/compete'
import { Button } from '@/components/9ui/ui/button'
import { formatDateShort } from '@/lib/date'
import type { Team } from '@/lib/teams'

export default function MatchCenter({
  auth0Id,
  matches,
  teams,
  canManage,
}: {
  auth0Id: string
  matches: Match[]
  teams: Team[]
  canManage: boolean
}) {
  const [records, setRecords] = useState(matches)
  const [selected, setSelected] = useState(matches[0]?.id ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const record = records.find((item) => item.id === selected)
  const team = teams.find((item) => item.id === record?.team_id)
  const linked = record?.demo_fixture_id === DEMO_FIXTURE_ID

  async function updateLink() {
    if (!record) return
    setPending(true)
    setError(null)
    try {
      const { match } = await orgLinkDemoFixture(
        auth0Id,
        record.id,
        linked ? null : DEMO_FIXTURE_ID,
      )
      setRecords((current) => current.map((item) => (item.id === match.id ? match : item)))
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not update this match link.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-card p-4">
        {matches.length ? (
          <>
            <label htmlFor="match-record" className="block text-body font-semibold">
              Football match record
            </label>
            <select
              id="match-record"
              value={selected}
              disabled={pending}
              onChange={(event) => {
                setSelected(event.target.value)
                setError(null)
              }}
              className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-body"
            >
              {records.map((match) => (
                <option key={match.id} value={match.id}>
                  {teams.find((team) => team.id === match.team_id)?.name} ·{' '}
                  {match.opponent || 'Unknown opponent'} ·{' '}
                  {match.match_on ? formatDateShort(match.match_on) : 'Date pending'}
                </option>
              ))}
            </select>
            <p className="mt-3 text-meta text-muted-foreground">
              {team?.name} · {linked ? 'Demo fixture linked' : 'No reception dataset linked'}
            </p>
            {canManage && record ? (
              <Button className="mt-3" disabled={pending} variant="outline" onClick={updateLink}>
                {pending
                  ? 'Saving…'
                  : linked
                    ? 'Unlink synthetic fixture'
                    : 'Link synthetic fixture'}
              </Button>
            ) : null}
            {error ? (
              <p role="alert" className="mt-2 text-meta text-destructive">
                {error}
              </p>
            ) : null}
            <p className="mt-3 text-meta text-muted-foreground">
              A demo link is saved to the match record for shared practice with the visualization.
              The synthetic events do not represent this academy match.
            </p>
          </>
        ) : (
          <>
            <p className="font-semibold">No accessible football matches</p>
            <p className="mt-1 text-meta text-muted-foreground">
              Create a football team and record its match to connect a demonstration fixture.
            </p>
            <Link
              href="/dashboard/teams"
              className="mt-3 inline-block text-body text-primary underline"
            >
              Open teams
            </Link>
          </>
        )}
      </div>
      {linked ? (
        <ReceptionComparison />
      ) : (
        <Link href="/match-demo" className="inline-block text-primary underline">
          Explore the public synthetic demo
        </Link>
      )}
    </div>
  )
}
