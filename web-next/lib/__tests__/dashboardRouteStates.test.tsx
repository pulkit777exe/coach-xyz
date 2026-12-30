import { beforeEach, describe, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getOrgContext: vi.fn(),
  orgReports: vi.fn(),
  orgStudents: vi.fn(),
  orgStudentsSports: vi.fn(),
  orgTeams: vi.fn(),
  orgSeasons: vi.fn(),
  noStore: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`)
  }),
}))

vi.mock('next/cache', () => ({ unstable_noStore: mocks.noStore }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/lib/session', () => ({ getSession: mocks.getSession }))
vi.mock('@/lib/serverData', () => ({
  getOrgContext: mocks.getOrgContext,
  getUserProfile: vi.fn(),
  orgReports: mocks.orgReports,
  orgStudents: mocks.orgStudents,
  orgStudentsSports: mocks.orgStudentsSports,
  orgTeams: mocks.orgTeams,
  orgSeasons: mocks.orgSeasons,
}))
vi.mock('@/components/org/PageHeader', () => ({ default: () => null }))
vi.mock('@/components/org/ReportsClient', () => ({
  default: ({
    initialLoadFailed,
    initialReports,
    canWrite,
  }: {
    initialLoadFailed: boolean
    initialReports: unknown[]
    canWrite: boolean
  }) => (
    <div
      data-reports-failed={initialLoadFailed}
      data-report-count={initialReports.length}
      data-can-write={canWrite}
    />
  ),
}))
vi.mock('@/components/org/StudentsClient', () => ({
  default: ({
    rosterFailed,
    initialStudents,
    canManage,
  }: {
    rosterFailed: boolean
    initialStudents: unknown[]
    canManage: boolean
  }) => (
    <div
      data-roster-failed={rosterFailed}
      data-student-count={initialStudents.length}
      data-can-manage={canManage}
    />
  ),
}))
vi.mock('@/components/org/TeamsClient', () => ({
  default: ({
    teamsFailed,
    studentsFailed,
    seasonsFailed,
  }: {
    teamsFailed: boolean
    studentsFailed: boolean
    seasonsFailed: boolean
  }) => (
    <div
      data-teams-failed={teamsFailed}
      data-students-failed={studentsFailed}
      data-seasons-failed={seasonsFailed}
    />
  ),
}))

import ReportsPage from '@/app/dashboard/reports/page'
import StudentsPage from '@/app/dashboard/students/page'
import TeamsPage from '@/app/dashboard/teams/page'

// Await the route functions directly and render their returned client boundary
// props. Next's actual RSC transport is exercised by the separate browser suite.
describe('authenticated dashboard route data and failed-read states', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getSession.mockResolvedValue({ user: { sub: 'fixture|coach' } })
    mocks.getOrgContext.mockResolvedValue({ auth0Id: 'fixture|org', role: 'owner' })
    mocks.orgReports.mockResolvedValue({ reports: [] })
    mocks.orgStudents.mockResolvedValue({ students: [] })
    mocks.orgStudentsSports.mockResolvedValue({ sports: [] })
    mocks.orgTeams.mockResolvedValue({ teams: [] })
    mocks.orgSeasons.mockResolvedValue({ seasons: [] })
  })

  test('successful empty report and roster reads are distinct from service failures', async () => {
    expect(renderToStaticMarkup(await ReportsPage())).toContain('data-reports-failed="false"')
    expect(renderToStaticMarkup(await StudentsPage())).toContain('data-roster-failed="false"')
    mocks.orgReports.mockRejectedValue(new Error('unavailable'))
    mocks.orgStudents.mockRejectedValue(new Error('unavailable'))
    expect(renderToStaticMarkup(await ReportsPage())).toContain('data-reports-failed="true"')
    expect(renderToStaticMarkup(await StudentsPage())).toContain('data-roster-failed="true"')
    expect(mocks.orgReports).toHaveBeenCalledWith('fixture|org')
    expect(mocks.orgStudents).toHaveBeenCalledWith('fixture|org')
    expect(mocks.noStore).toHaveBeenCalled()
  })

  test('team, student and season failures remain independently visible', async () => {
    mocks.orgSeasons.mockRejectedValue(new Error('unavailable'))
    const html = renderToStaticMarkup(await TeamsPage())
    expect(html).toContain('data-teams-failed="false"')
    expect(html).toContain('data-students-failed="false"')
    expect(html).toContain('data-seasons-failed="true"')
  })

  test('unauthenticated and player callers redirect before any organization reads', async () => {
    mocks.getSession.mockResolvedValueOnce(null)
    await expect(ReportsPage()).rejects.toThrow('redirect:/auth/login')
    mocks.getOrgContext.mockResolvedValueOnce({ auth0Id: 'fixture|org', role: 'player' })
    await expect(StudentsPage()).rejects.toThrow('redirect:/dashboard')
    expect(mocks.orgReports).not.toHaveBeenCalled()
    expect(mocks.orgStudents).not.toHaveBeenCalled()
  })
})

test('analysis progress identifies the current step and keeps recovery controls available', async () => {
  const { default: AnalysisProgress } = await import('@/components/AnalysisProgress')
  const html = renderToStaticMarkup(
    <AnalysisProgress
      status={{
        job_id: 'fixture',
        state: 'rendering',
        stage: 5,
        stage_name: 'Rendering video',
        progress: 88,
        complete: false,
        summary: null,
        video_ready: false,
        error: null,
        error_code: null,
        retryable: true,
      }}
      onCancel={() => {}}
      onRefresh={() => {}}
      notice="Connection issue. Retrying."
    />,
  )
  expect(html).toContain('aria-current="step"')
  expect(html).toContain('Refresh status')
  expect(html).toContain('Cancel analysis')
  expect(html).toContain('Connection issue. Retrying.')
})
