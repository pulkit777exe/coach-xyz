// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import MatchCenter from './MatchCenter'
import type { Match } from '@/lib/org/compete'
import type { Team } from '@/lib/teams'

const { linkFixture } = vi.hoisted(() => ({ linkFixture: vi.fn() }))
vi.mock('@/lib/org/compete', () => ({ orgLinkDemoFixture: linkFixture }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const match: Match = {
  id: 'match',
  org_auth0_id: 'org',
  team_id: 'team',
  season_id: null,
  opponent: 'Rivals',
  match_on: null,
  location: null,
  result: null,
  created_at: '',
}
const team: Team = {
  id: 'team',
  org_auth0_id: 'org',
  name: 'My team',
  sport: 'football',
  created_at: '',
  updated_at: '',
}
let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  linkFixture.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

async function click(label: string) {
  const button = [...container.querySelectorAll('button')].find(
    (element) => element.textContent === label,
  )
  if (!button) throw new Error(`Missing button: ${label}`)
  await act(async () => button.click())
}

test('owner or head coach can link, change the density view, and unlink demo data', async () => {
  linkFixture.mockImplementation(async (_org, _match, fixture) => ({
    match: { ...match, demo_fixture_id: fixture },
  }))
  await act(async () =>
    root.render(<MatchCenter auth0Id="org" canManage matches={[match]} teams={[team]} />),
  )
  expect(container.textContent).toContain('No reception dataset linked')
  await click('Link synthetic fixture')
  expect(linkFixture).toHaveBeenCalledWith('org', 'match', 'football-receptions-v1')
  expect(container.querySelectorAll('canvas')).toHaveLength(2)
  expect(container.textContent).toContain('26 reception events')
  await click('Per-player %')
  expect(container.textContent).toContain('normalized to 100%')
  await click('Unlink synthetic fixture')
  expect(linkFixture).toHaveBeenCalledWith('org', 'match', null)
  expect(container.querySelectorAll('canvas')).toHaveLength(0)
})

test('junior coach reads linked synthetic data without mutation actions', async () => {
  await act(async () =>
    root.render(
      <MatchCenter
        auth0Id="org"
        canManage={false}
        matches={[{ ...match, demo_fixture_id: 'football-receptions-v1' }]}
        teams={[team]}
      />,
    ),
  )
  expect(container.querySelectorAll('canvas')).toHaveLength(2)
  expect(container.textContent).not.toContain('Unlink synthetic fixture')
  expect(linkFixture).not.toHaveBeenCalled()
})
