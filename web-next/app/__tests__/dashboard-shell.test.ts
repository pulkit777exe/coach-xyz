import { describe, expect, test, vi, beforeEach } from 'vitest'

const { noStore, redirect, getSession, getOrgContext, getUserProfile } = vi.hoisted(() => ({
  noStore: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`)
  }),
  getSession: vi.fn(),
  getOrgContext: vi.fn(),
  getUserProfile: vi.fn(),
}))

vi.mock('next/cache', () => ({ unstable_noStore: noStore }))
vi.mock('next/navigation', () => ({ redirect }))
vi.mock('@/lib/session', () => ({ getSession }))
vi.mock('@/lib/serverData', () => ({ getOrgContext, getUserProfile }))

import { loadPage } from '../dashboard/_shell'

describe('loadPage (dashboard/_shell)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('org gate: noStore + session + org context', async () => {
    const session = { user: { sub: 'auth0|u1' } }
    getSession.mockResolvedValue(session)
    getOrgContext.mockResolvedValue({ auth0Id: 'org-1', role: 'owner' })

    const ctx = await loadPage('org')

    expect(noStore).toHaveBeenCalledTimes(1)
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(getOrgContext).toHaveBeenCalledTimes(1)
    expect(ctx).toEqual({ session, auth0Id: 'org-1', role: 'owner' })
  })

  test('org gate: redirects players before any staff data fetch', async () => {
    getSession.mockResolvedValue({ user: { sub: 'auth0|p1' } })
    getOrgContext.mockResolvedValue({ auth0Id: 'academy', role: 'player' })
    const students = vi.fn(async () => [])
    await expect(loadPage('org', { students })).rejects.toThrow('REDIRECT:/dashboard')
    expect(students).not.toHaveBeenCalled()
  })

  test('org gate: redirects when no session', async () => {
    getSession.mockResolvedValue(null)

    await expect(loadPage('org')).rejects.toThrow('REDIRECT:/auth/login')
    expect(redirect).toHaveBeenCalledWith('/auth/login')
    expect(getOrgContext).not.toHaveBeenCalled()
  })

  test('org gate: runs fetchers in parallel with ctx and returns data', async () => {
    const session = { user: { sub: 'auth0|u1' } }
    getSession.mockResolvedValue(session)
    getOrgContext.mockResolvedValue({ auth0Id: 'org-1', role: 'coach' })

    const result = await loadPage('org', {
      students: (ctx: { auth0Id: string }) => Promise.resolve({ id: ctx.auth0Id }),
      teams: () => Promise.resolve([1, 2]),
    })

    expect(result.auth0Id).toBe('org-1')
    expect(result.role).toBe('coach')
    expect(result.data.students).toEqual({ id: 'org-1' })
    expect(result.data.teams).toEqual([1, 2])
  })

  test('org gate: fallback resolves per-fetcher rejection', async () => {
    const session = { user: { sub: 'auth0|u1' } }
    getSession.mockResolvedValue(session)
    getOrgContext.mockResolvedValue({ auth0Id: 'org-1', role: 'coach' })

    const result = await loadPage(
      'org',
      {
        students: () => Promise.reject(new Error('boom')),
        teams: () => Promise.resolve({ teams: [{ id: 't1' }] }),
      },
      { students: null },
    )

    expect(result.data.students).toBeNull()
    expect(result.data.teams).toEqual({ teams: [{ id: 't1' }] })
  })

  test('org gate: rejection without fallback throws', async () => {
    const session = { user: { sub: 'auth0|u1' } }
    getSession.mockResolvedValue(session)
    getOrgContext.mockResolvedValue({ auth0Id: 'org-1', role: 'coach' })

    await expect(
      loadPage('org', {
        students: () => Promise.reject(new Error('boom')),
      }),
    ).rejects.toThrow('boom')
  })

  test('player gate: resolves profile role', async () => {
    const session = { user: { sub: 'auth0|p1' } }
    getSession.mockResolvedValue(session)
    getUserProfile.mockResolvedValue({ user: { role: 'player' } })

    const ctx = await loadPage('player')
    expect(ctx).toEqual({ session, role: 'player' })
    expect(getOrgContext).not.toHaveBeenCalled()
  })

  test('player gate: redirects coach account to dashboard (account-field rule)', async () => {
    const session = { user: { sub: 'auth0|c1' } }
    getSession.mockResolvedValue(session)
    getUserProfile.mockResolvedValue({ user: { role: 'coach' } })

    await expect(loadPage('player')).rejects.toThrow('REDIRECT:/dashboard')
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  test('player gate: profile lookup failure falls back to null role', async () => {
    const session = { user: { sub: 'auth0|p1' } }
    getSession.mockResolvedValue(session)
    getUserProfile.mockRejectedValue(new Error('offline'))

    const ctx = await loadPage('player')
    expect(ctx).toEqual({ session, role: null })
  })

  test('public gate: noStore and null session, no auth lookup', async () => {
    const ctx = await loadPage('public')
    expect(noStore).toHaveBeenCalledTimes(1)
    expect(getSession).not.toHaveBeenCalled()
    expect(getOrgContext).not.toHaveBeenCalled()
    expect(ctx).toEqual({ session: null })
  })
})
