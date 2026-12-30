import { beforeEach, expect, test, vi } from 'vitest'

const { getSession, getUserProfile, syncUser, getMyOrgs } = vi.hoisted(() => ({
  getSession: vi.fn(),
  getUserProfile: vi.fn(),
  syncUser: vi.fn(),
  getMyOrgs: vi.fn(),
}))
vi.mock('../session', () => ({ getSession }))
vi.mock('../user', () => ({ getUserProfile, syncUser }))
vi.mock('../meApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../meApi')>()),
  getMyOrgs,
}))

import { getMyOrgsCached, getUserProfile as readProfile } from '../serverData'

const user = { sub: 'fixture|new', email: 'new@example.com', email_verified: true }
const missing = { code: 'NOT_FOUND', message: 'User not found', layer: 'server', retryable: false }

beforeEach(() => {
  vi.resetAllMocks()
  getSession.mockResolvedValue({ user })
  syncUser.mockResolvedValue({ user: { auth0_id: user.sub, role: 'coach' } })
  getUserProfile.mockRejectedValue(missing)
})

test('first dashboard profile read provisions the verified session identity', async () => {
  await expect(readProfile(user.sub)).resolves.toMatchObject({ user: { auth0_id: user.sub } })
  expect(syncUser).toHaveBeenCalledWith(expect.objectContaining(user))
})

test('membership read follows successful account bootstrap', async () => {
  getMyOrgs.mockResolvedValue({ orgs: [] })
  await getMyOrgsCached()
  expect(syncUser.mock.invocationCallOrder[0]).toBeLessThan(getMyOrgs.mock.invocationCallOrder[0])
})

test('does not synchronize a foreign identity or mask a backend failure', async () => {
  await expect(readProfile('fixture|foreign')).rejects.toEqual(missing)
  getUserProfile.mockRejectedValue(new Error('offline'))
  await expect(readProfile(user.sub)).rejects.toThrow('offline')
  expect(syncUser).not.toHaveBeenCalled()
})
